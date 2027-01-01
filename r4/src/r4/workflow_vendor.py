"""Vendor wheel-only Python packages into a workflow's source directory.

The step worker puts ``source.path`` itself on ``sys.path``.  Packages are
therefore installed directly into that directory, never into a nested
``site-packages`` directory.  Installs happen in a temporary directory and
are checked against ``vendored.json`` before any workflow file is replaced.
"""

from __future__ import annotations

import csv
import hashlib
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from dataclasses import dataclass
from email.parser import Parser
from pathlib import Path, PurePosixPath
from typing import Callable, Iterable, Sequence, cast

from packaging.requirements import InvalidRequirement, Requirement
from packaging.utils import canonicalize_name

MANIFEST_NAME = "vendored.json"
PYTHON_VERSION = "3.11"
ARCHES = ("aarch64", "x86_64")
ZIP_LIMIT_BYTES = 500 * 1024 * 1024
UNPACKED_LIMIT_BYTES = 1024 * 1024 * 1024
UNPACKED_FILE_LIMIT = 20_000
PERSONAL_HPC_LIMIT_BYTES = 200 * 1024 * 1024

# Keep in sync with umrs/docker/step-requirements.txt.  These packages are
# present in the platform step image and must not be copied into the upload.
STEP_IMAGE_PACKAGES = {
    "attrs": "26.1.0",
    "jsonschema": "4.26.0",
    "jsonschema-specifications": "2025.9.1",
    "numpy": "2.4.6",
    "opencv-python-headless": "4.14.0.94",
    "pandas": "3.0.6",
    "pillow": "12.3.0",
    "python-dateutil": "2.9.0.post0",
    "pyyaml": "6.0.3",
    "referencing": "0.37.0",
    "rpds-py": "2026.6.3",
    "six": "1.17.0",
    "typing-extensions": "4.16.0",
}

_GPU_PREFIXES = ("torch", "pytorch", "cuda", "nvidia", "cupy", "triton")
_GPU_NAMES = {"apex", "bitsandbytes", "flash-attn", "flashinfer", "xformers"}
_WHEEL_FAILURE_MARKERS = (
    "no matching distribution",
    "could not find a version",
    "no solution found",
    "no solution",
    "no wheels",
    "no matching wheel",
    "only binary",
    "source distribution",
)


class VendorError(Exception):
    """A refused vendor operation; no server request is involved."""


class InstallerFailed(Exception):
    """The wheel installer returned a failure, with its diagnostic output."""

    def __init__(self, output: str) -> None:
        super().__init__(output)
        self.output = output


Installer = Callable[[Sequence[str]], None]


@dataclass
class ManifestPackage:
    name: str
    version: str
    files: dict[str, str]

    def as_json(self) -> dict[str, object]:
        return {"name": self.name, "version": self.version, "files": self.files}


@dataclass
class Manifest:
    arch: str
    packages: dict[str, ManifestPackage]

    def as_json(self) -> dict[str, object]:
        return {
            "schema_version": 1,
            "arch": self.arch,
            "python_version": PYTHON_VERSION,
            "packages": {name: package.as_json() for name, package in self.packages.items()},
        }


@dataclass
class Distribution:
    name: str
    key: str
    version: str
    root: Path
    files: dict[str, str]


@dataclass
class IncomingFile:
    source: Path
    digest: str
    owners: set[str]


@dataclass
class VendorResult:
    action: str
    source_dir: str
    arch: str
    packages: dict[str, ManifestPackage]
    changed: list[str]
    skipped: list[str]
    kept_files: list[str]
    file_count: int
    unpacked_bytes: int
    zipped_bytes: int

    def as_json(self) -> dict[str, object]:
        return {
            "action": self.action,
            "source_dir": self.source_dir,
            "arch": self.arch,
            "packages": {name: package.as_json() for name, package in self.packages.items()},
            "changed": self.changed,
            "skipped": self.skipped,
            "kept_files": self.kept_files,
            "sizes": {
                "files": self.file_count,
                "unpacked_bytes": self.unpacked_bytes,
                "zipped_bytes": self.zipped_bytes,
            },
            "limits": {
                "zipped_bytes": ZIP_LIMIT_BYTES,
                "unpacked_bytes": UNPACKED_LIMIT_BYTES,
                "unpacked_files": UNPACKED_FILE_LIMIT,
                "personal_hpc_bytes": PERSONAL_HPC_LIMIT_BYTES,
            },
        }

    def as_dict(self) -> dict[str, object]:
        """JSON-compatible result used by the CLI and SDK callers."""
        return self.as_json()


def _key(name: str) -> str:
    return str(canonicalize_name(name))


def _is_gpu_package(name: str) -> bool:
    key = _key(name)
    return key.startswith(_GPU_PREFIXES) or key in _GPU_NAMES or key.endswith("-gpu")


def _custom_image_error(name: str) -> VendorError:
    return VendorError(
        f"Package '{name}' needs a custom step image: PyTorch, CUDA, and other "
        "GPU packages cannot be vendored into the workflow folder."
    )


def _source_directory(workflow_dir: str | Path) -> Path:
    root = Path(workflow_dir).expanduser().resolve()
    workflow_json = root / "workflow.json"
    if not workflow_json.is_file():
        raise VendorError(f"Workflow manifest not found: {workflow_json}")
    source_value = _read_source_path(workflow_json)
    source_path = Path(source_value).expanduser()
    candidate = (source_path if source_path.is_absolute() else root / source_path).resolve()
    if candidate != root and root not in candidate.parents:
        raise VendorError(f"workflow.json source.path leaves the workflow folder: {source_value}")
    if not candidate.is_dir():
        raise VendorError(f"Workflow source directory not found: {candidate}")
    return candidate


def _read_source_path(workflow_json: Path) -> str:
    try:
        data = cast(dict[str, object], json.loads(workflow_json.read_text(encoding="utf-8")))
    except (OSError, ValueError) as exc:
        raise VendorError(f"Cannot read {workflow_json}: {exc}") from exc
    source = data.get("source")
    source_map = cast(dict[str, object], source) if isinstance(source, dict) else {}
    source_value = source_map.get("path", ".")
    if not isinstance(source_value, str) or not source_value:
        raise VendorError("workflow.json source.path must be a non-empty string")
    return source_value


def _parse_requirements(requirements: Sequence[str]) -> list[Requirement]:
    parsed: list[Requirement] = []
    for value in requirements:
        try:
            requirement = Requirement(value)
        except InvalidRequirement as exc:
            raise VendorError(f"Invalid package requirement '{value}': {exc}") from exc
        if requirement.url:
            raise VendorError(
                f"Package '{requirement.name}' must come from a wheel index, not a URL"
            )
        if _is_gpu_package(requirement.name):
            raise _custom_image_error(requirement.name)
        parsed.append(requirement)
    if not parsed:
        raise VendorError("Name at least one package, or use --remove PACKAGE")
    return parsed


def _check_image_requirements(requirements: Sequence[Requirement]) -> None:
    for requirement in requirements:
        key = _key(requirement.name)
        image_version = STEP_IMAGE_PACKAGES.get(key)
        if image_version and not requirement.specifier.contains(image_version, prereleases=True):
            wanted = requirement.specifier or "the requested version"
            raise VendorError(
                f"Package '{requirement.name}' ({wanted}) conflicts with the step image's "
                f"{key}=={image_version}; use that version or a custom step image."
            )


def _installer_command(arch: str, *, detect: bool = True) -> tuple[list[str], str]:
    if not detect:
        return [sys.executable, "-m", "pip"], "pip"
    if importlib.util.find_spec("pip") is not None:
        return [sys.executable, "-m", "pip"], "pip"
    uv = shutil.which("uv")
    if uv:
        return [uv, "pip", "install"], "uv"
    raise VendorError(
        "Neither pip nor uv is available. Install one of them in the client environment; "
        "r4 workflow vendor never installs packages into that environment itself."
    )


def _installer_argv(
    requirements: Sequence[Requirement],
    target: Path,
    constraints: Path,
    arch: str,
    *,
    detect_installer: bool,
) -> list[str]:
    command, kind = _installer_command(arch, detect=detect_installer)
    values = [str(requirement) for requirement in requirements]
    if kind == "uv":
        return [
            *command,
            "--target",
            str(target),
            "--python-platform",
            f"{arch}-manylinux_2_28",
            "--python-version",
            PYTHON_VERSION,
            "--only-binary=:all:",
            "--no-compile-bytecode",
            "--no-progress",
            "--link-mode=copy",
            "--constraints",
            str(constraints),
            *values,
        ]
    return [
        *command,
        "install",
        "--target",
        str(target),
        "--platform",
        f"manylinux_2_28_{arch}",
        "--platform",
        f"manylinux2014_{arch}",
        "--python-version",
        PYTHON_VERSION,
        "--only-binary=:all:",
        "--no-compile",
        "--no-input",
        "--constraint",
        str(constraints),
        *values,
    ]


def _run_installer(argv: Sequence[str]) -> None:
    try:
        completed = subprocess.run(list(argv), capture_output=True, text=True, check=False)  # noqa: S603 - fixed argv, never a shell
    except OSError as exc:
        raise InstallerFailed(str(exc)) from exc
    if completed.returncode:
        output = "\n".join(part for part in (completed.stdout, completed.stderr) if part)
        raise InstallerFailed(output or f"installer exited with status {completed.returncode}")


def _missing_wheel_name(output: str, requirements: Sequence[Requirement]) -> str | None:
    lowered = output.lower()
    if not any(marker in lowered for marker in _WHEEL_FAILURE_MARKERS):
        return None
    patterns = (
        r"no matching distribution found for\s+([A-Za-z0-9_.-]+)",
        r"could not find a version that satisfies the requirement\s+([A-Za-z0-9_.-]+)",
        r"no version of\s+([A-Za-z0-9_.-]+)",
    )
    for pattern in patterns:
        match = re.search(pattern, output, flags=re.IGNORECASE)
        if match:
            return match.group(1).rstrip(".,;:")
    for requirement in requirements:
        if _key(requirement.name) in _key(output):
            return str(requirement.name)
    return str(requirements[0].name)


def _installer_error(
    exc: InstallerFailed, requirements: Sequence[Requirement], arch: str
) -> VendorError:
    lowered = exc.output.lower()
    image_names = [name for name in STEP_IMAGE_PACKAGES if name in lowered]
    if image_names and any(word in lowered for word in ("conflict", "incompat", "no solution")):
        names = ", ".join(sorted(image_names))
        return VendorError(
            f"The requested dependencies conflict with step image package(s) {names}; "
            "use versions compatible with the image or a custom step image."
        )
    missing = _missing_wheel_name(exc.output, requirements)
    if missing:
        return VendorError(
            f"No matching wheel for package '{missing}' on {arch}/Python {PYTHON_VERSION}; "
            f"'{missing}' needs a custom step image."
        )
    detail = exc.output.strip().splitlines()
    suffix = f" Installer said: {detail[-1][:500]}" if detail else ""
    return VendorError(f"Package installation failed; no workflow files were changed.{suffix}")


def _safe_relative(value: str) -> PurePosixPath:
    parts = value.split("/")
    if (
        not value
        or value.startswith(("/", "\\"))
        or "\\" in value
        or "\x00" in value
        or any(part in ("", ".", "..") for part in parts)
    ):
        raise VendorError(f"Recorded package path is unsafe: {value!r}")
    return PurePosixPath(value)


def _safe_target(root: Path, relative: str) -> Path:
    parts = _safe_relative(relative).parts
    target = root.joinpath(*parts)
    canonical_root = root.resolve(strict=False)
    resolved = target.resolve(strict=False)
    if resolved != canonical_root and canonical_root not in resolved.parents:
        raise VendorError(f"Recorded package path leaves the workflow source folder: {relative}")
    current = root
    for part in parts[:-1]:
        current = current / part
        if current.is_symlink():
            raise VendorError(f"Recorded package path crosses a symlink: {relative}")
    return target


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _record_files(staging: Path, record: Path) -> dict[str, str]:
    files: dict[str, str] = {}
    with record.open(encoding="utf-8", newline="") as handle:
        for row in csv.reader(handle):
            if not row or not row[0]:
                continue
            relative = row[0]
            path = _safe_target(staging, relative)
            if path.is_symlink() or not path.is_file():
                raise VendorError(f"Installed wheel file is missing or not regular: {relative}")
            files[relative] = _sha256(path)
    if not files:
        raise VendorError(f"Installed distribution has an empty RECORD: {record}")
    return files


def _read_distributions(staging: Path) -> dict[str, Distribution]:
    distributions: dict[str, Distribution] = {}
    for info in sorted(staging.glob("*.dist-info")):
        metadata_path = info / "METADATA"
        record_path = info / "RECORD"
        if not metadata_path.is_file() or not record_path.is_file():
            raise VendorError(f"Incomplete installed distribution metadata: {info.name}")
        metadata = Parser().parsestr(metadata_path.read_text(encoding="utf-8"))
        name, version = str(metadata["Name"] or ""), str(metadata["Version"] or "")
        if not name or not version:
            raise VendorError(f"Distribution metadata lacks Name or Version: {info.name}")
        key = _key(name)
        if key in distributions:
            raise VendorError(f"The installer provided package '{name}' more than once")
        distributions[key] = Distribution(
            name=name,
            key=key,
            version=version,
            root=staging,
            files=_record_files(staging, record_path),
        )
    return distributions


def _verify_requested(
    requirements: Sequence[Requirement], distributions: dict[str, Distribution]
) -> None:
    for requirement in requirements:
        if _key(requirement.name) in STEP_IMAGE_PACKAGES:
            continue
        key = _key(requirement.name)
        installed = distributions.get(key)
        if installed is None:
            raise VendorError(
                f"The installer did not provide requested package '{requirement.name}'"
            )
        if not requirement.specifier.contains(installed.version, prereleases=True):
            raise VendorError(
                f"The installer selected {key}=={installed.version}, which does not satisfy "
                f"'{requirement}'"
            )


def _refuse_gpu_distributions(distributions: dict[str, Distribution]) -> None:
    for distribution in distributions.values():
        if _is_gpu_package(distribution.key):
            raise _custom_image_error(distribution.key)


def _as_dict(value: object, label: str) -> dict[str, object]:
    if not isinstance(value, dict):
        raise VendorError(f"{MANIFEST_NAME} has an invalid {label}")
    return cast(dict[str, object], value)


def _read_manifest_package(key: str, value: object) -> ManifestPackage:
    data = _as_dict(value, f"package entry '{key}'")
    name, version = data.get("name"), data.get("version")
    files = _as_dict(data.get("files"), f"files for '{key}'")
    if not isinstance(name, str) or not isinstance(version, str) or key != _key(name):
        raise VendorError(f"{MANIFEST_NAME} has an invalid package entry '{key}'")
    checked: dict[str, str] = {}
    for relative, digest in files.items():
        _safe_relative(relative)
        if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise VendorError(f"{MANIFEST_NAME} has an invalid content hash for '{relative}'")
        checked[relative] = digest
    return ManifestPackage(name=name, version=version, files=checked)


def _load_manifest(source: Path, arch: str) -> Manifest:
    path = source / MANIFEST_NAME
    if not path.exists():
        return Manifest(arch=arch, packages={})
    try:
        raw = _as_dict(json.loads(path.read_text(encoding="utf-8")), "document")
    except (OSError, ValueError) as exc:
        raise VendorError(f"Cannot read {path}: {exc}") from exc
    manifest_arch = raw.get("arch", arch)
    packages_raw = _as_dict(raw.get("packages"), "packages mapping")
    if not isinstance(manifest_arch, str):
        raise VendorError(f"{MANIFEST_NAME} has an invalid architecture")
    packages = {key: _read_manifest_package(key, value) for key, value in packages_raw.items()}
    return Manifest(arch=manifest_arch, packages=packages)


def _check_arch(manifest: Manifest, arch: str) -> None:
    if manifest.packages and manifest.arch != arch:
        raise VendorError(
            f"{MANIFEST_NAME} records {manifest.arch} packages, not {arch}; remove them before "
            "vendoring for another architecture"
        )


def _retained_paths(packages: dict[str, ManifestPackage]) -> set[str]:
    return {path for package in packages.values() for path in package.files}


def _incoming_files(distributions: dict[str, Distribution]) -> dict[str, IncomingFile]:
    incoming: dict[str, IncomingFile] = {}
    for distribution in distributions.values():
        for relative, digest in distribution.files.items():
            if relative == MANIFEST_NAME:
                raise VendorError(f"A wheel may not replace the workflow's {MANIFEST_NAME}")
            source = _safe_target(distribution.root, relative)
            entry = incoming.get(relative)
            if entry is None:
                incoming[relative] = IncomingFile(source, digest, {distribution.key})
            elif entry.digest != digest:
                raise VendorError(f"Two installed packages disagree about '{relative}'")
            else:
                entry.owners.add(distribution.key)
    return incoming


def _owners_at(packages: dict[str, ManifestPackage], relative: str) -> list[tuple[str, str]]:
    return [
        (key, package.files[relative])
        for key, package in packages.items()
        if relative in package.files
    ]


def _check_existing_file(target: Path, relative: str, expected: Sequence[str]) -> None:
    if target.is_symlink() or (target.exists() and not target.is_file()):
        raise VendorError(f"Refusing to replace non-regular workflow file '{relative}'")
    if target.exists() and any(_sha256(target) != digest for digest in expected):
        raise VendorError(
            f"Refusing to replace '{relative}': its content changed after it was vendored"
        )


def _check_incoming_targets(
    source: Path,
    old: Manifest,
    retained: dict[str, ManifestPackage],
    incoming: dict[str, IncomingFile],
) -> None:
    for relative, item in incoming.items():
        _check_incoming_target(source, old, retained, relative, item)


def _check_incoming_target(
    source: Path,
    old: Manifest,
    retained: dict[str, ManifestPackage],
    relative: str,
    item: IncomingFile,
) -> None:
    target = _safe_target(source, relative)
    _check_incoming_owners(source, old, retained, relative, item)
    expected = [digest for _, digest in _owners_at(old.packages, relative)]
    if expected:
        _check_existing_file(target, relative, expected)
    elif target.is_symlink() or (target.exists() and not target.is_file()):
        raise VendorError(f"Refusing to replace non-regular workflow file '{relative}'")


def _check_incoming_owners(
    source: Path,
    old: Manifest,
    retained: dict[str, ManifestPackage],
    relative: str,
    item: IncomingFile,
) -> None:
    target = _safe_target(source, relative)
    old_owners = _owners_at(old.packages, relative)
    if target.exists() and not old_owners:
        raise VendorError(
            f"Refusing to overwrite unrecorded workflow file '{relative}'; move it away first"
        )
    retained_owners = _owners_at(retained, relative)
    if retained_owners and any(digest != item.digest for _, digest in retained_owners):
        raise VendorError(
            f"Package file '{relative}' is shared with a retained package with other content"
        )


def _check_replaced_files(
    source: Path, replaced: dict[str, ManifestPackage], retained_files: set[str]
) -> None:
    for package in replaced.values():
        for relative, digest in package.files.items():
            if relative not in retained_files:
                _check_existing_file(_safe_target(source, relative), relative, [digest])


def _plan_install(
    source: Path, old: Manifest, distributions: dict[str, Distribution]
) -> tuple[Manifest, dict[str, IncomingFile], set[str]]:
    retained = {key: package for key, package in old.packages.items() if key not in distributions}
    retained_files = _retained_paths(retained)
    incoming = _incoming_files(distributions)
    _check_incoming_targets(source, old, retained, incoming)
    replaced = {key: package for key, package in old.packages.items() if key in distributions}
    _check_replaced_files(source, replaced, retained_files)
    stale = _stale_paths(replaced, retained_files, set(incoming))
    packages = dict(retained)
    packages.update(
        {
            key: ManifestPackage(distribution.name, distribution.version, distribution.files)
            for key, distribution in distributions.items()
        }
    )
    return Manifest(old.arch, packages), incoming, stale


def _stale_paths(
    replaced: dict[str, ManifestPackage], retained_files: set[str], incoming: set[str]
) -> set[str]:
    return {
        path
        for package in replaced.values()
        for path in package.files
        if path not in retained_files and path not in incoming
    }


def _write_manifest(source: Path, manifest: Manifest) -> None:
    path = source / MANIFEST_NAME
    descriptor, temporary = tempfile.mkstemp(prefix=".vendored-", dir=source)
    temporary_path = Path(temporary)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(manifest.as_json(), handle, indent=2, sort_keys=True)
            handle.write("\n")
        os.replace(temporary_path, path)
    finally:
        if temporary_path.exists():
            temporary_path.unlink()


def _backup_files(source: Path, backup: Path, paths: set[str]) -> tuple[set[str], set[str]]:
    existed: set[str] = set()
    for relative in sorted(paths):
        target = _safe_target(source, relative)
        if target.exists():
            existed.add(relative)
            saved = backup.joinpath(*_safe_relative(relative).parts)
            saved.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(target, saved)
    return existed, set(paths) - existed


def _restore_files(source: Path, backup: Path, existed: set[str], created: set[str]) -> None:
    for relative in sorted(created):
        target = _safe_target(source, relative)
        if target.is_file() or target.is_symlink():
            target.unlink()
    for relative in sorted(existed):
        target = _safe_target(source, relative)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(backup.joinpath(*_safe_relative(relative).parts), target)


def _commit_install(
    source: Path,
    manifest: Manifest,
    incoming: dict[str, IncomingFile],
    stale: set[str],
    backup: Path,
) -> None:
    affected = set(incoming) | stale
    existed, created = _backup_files(source, backup, affected)
    manifest_path = source / MANIFEST_NAME
    old_manifest = manifest_path.read_bytes() if manifest_path.exists() else None
    try:
        for relative in sorted(stale):
            target = _safe_target(source, relative)
            if target.exists():
                target.unlink()
        for relative, item in sorted(incoming.items()):
            target = _safe_target(source, relative)
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(item.source, target)
        _write_manifest(source, manifest)
    except Exception as exc:
        _restore_files(source, backup, existed, created)
        if old_manifest is None:
            manifest_path.unlink(missing_ok=True)
        else:
            manifest_path.write_bytes(old_manifest)
        raise VendorError(
            f"Could not commit vendored files; the install was rolled back: {exc}"
        ) from exc


def _source_sizes(source: Path, archive: Path) -> tuple[int, int, int]:
    files = sorted(path for path in source.rglob("*") if path.is_file() and not path.is_symlink())
    unpacked = sum(path.stat().st_size for path in files)
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as zipped:
        for path in files:
            zipped.write(path, path.relative_to(source).as_posix())
    return len(files), unpacked, archive.stat().st_size


def _result(
    action: str,
    source: Path,
    manifest: Manifest,
    changed: Iterable[str],
    skipped: Iterable[str],
    kept_files: Sequence[str],
    temporary: Path,
) -> VendorResult:
    count, unpacked, zipped = _source_sizes(source, temporary / "source.zip")
    return VendorResult(
        action=action,
        source_dir=str(source),
        arch=manifest.arch,
        packages=manifest.packages,
        changed=sorted(changed),
        skipped=sorted(skipped),
        kept_files=sorted(kept_files),
        file_count=count,
        unpacked_bytes=unpacked,
        zipped_bytes=zipped,
    )


def vendor_packages(
    workflow_dir: str | Path,
    requirements: Sequence[str],
    *,
    arch: str = "aarch64",
    installer: Installer | None = None,
) -> VendorResult:
    """Resolve and vendor *requirements*, including their non-image dependencies."""
    if arch not in ARCHES:
        raise VendorError(f"Unsupported architecture '{arch}'; choose aarch64 or x86_64")
    source = _source_directory(workflow_dir)
    parsed = _parse_requirements(requirements)
    _check_image_requirements(parsed)
    old = _load_manifest(source, arch)
    _check_arch(old, arch)
    with tempfile.TemporaryDirectory(prefix="r4-workflow-vendor-") as temporary_name:
        temporary = Path(temporary_name)
        vendored, skipped = _install_distributions(temporary, parsed, arch, installer)
        manifest, incoming, stale = _plan_install(source, old, vendored)
        _commit_install(source, manifest, incoming, stale, temporary / "backup")
        return _result("vendor", source, manifest, vendored, skipped, (), temporary)


def _install_distributions(
    temporary: Path,
    parsed: Sequence[Requirement],
    arch: str,
    installer: Installer | None,
) -> tuple[dict[str, Distribution], set[str]]:
    staging = temporary / "packages"
    staging.mkdir()
    constraints = temporary / "constraints.txt"
    constraints.write_text(
        "".join(f"{name}=={version}\n" for name, version in STEP_IMAGE_PACKAGES.items()),
        encoding="utf-8",
    )
    argv = _installer_argv(parsed, staging, constraints, arch, detect_installer=installer is None)
    try:
        (installer or _run_installer)(argv)
    except InstallerFailed as exc:
        raise _installer_error(exc, parsed, arch) from exc
    installed = _read_distributions(staging)
    _verify_requested(parsed, installed)
    _refuse_gpu_distributions(installed)
    return _separate_image_distributions(parsed, installed)


def _separate_image_distributions(
    parsed: Sequence[Requirement], installed: dict[str, Distribution]
) -> tuple[dict[str, Distribution], set[str]]:
    vendored = {
        key: distribution
        for key, distribution in installed.items()
        if key not in STEP_IMAGE_PACKAGES
    }
    skipped = {_key(item.name) for item in parsed if _key(item.name) in STEP_IMAGE_PACKAGES}
    skipped.update(key for key in installed if key in STEP_IMAGE_PACKAGES)
    return vendored, skipped


def _remove_name(value: str) -> str:
    try:
        requirement = Requirement(value)
    except InvalidRequirement as exc:
        raise VendorError(f"Invalid package name '{value}': {exc}") from exc
    if requirement.specifier or requirement.extras or requirement.url:
        raise VendorError(f"--remove takes a package name, not a requirement: '{value}'")
    return _key(requirement.name)


def _removal_candidates(
    manifest: Manifest, removing: set[str]
) -> tuple[dict[str, ManifestPackage], dict[str, list[str]]]:
    retained = {key: package for key, package in manifest.packages.items() if key not in removing}
    retained_files = _retained_paths(retained)
    candidates: dict[str, list[str]] = {}
    for key in removing:
        for relative, digest in manifest.packages[key].files.items():
            if relative not in retained_files:
                candidates.setdefault(relative, []).append(digest)
    return retained, candidates


def _check_removals(source: Path, candidates: dict[str, list[str]]) -> tuple[set[str], list[str]]:
    delete: set[str] = set()
    kept: list[str] = []
    for relative, expected in sorted(candidates.items()):
        target = _safe_target(source, relative)
        if target.is_symlink() or not target.exists():
            if target.is_symlink():
                kept.append(relative)
            continue
        if not target.is_file():
            kept.append(relative)
            continue
        digest = _sha256(target)
        if len(set(expected)) == 1 and digest == expected[0]:
            delete.add(relative)
        else:
            kept.append(relative)
    return delete, kept


def _remove_empty_parents(source: Path, relative: str) -> None:
    parent = _safe_target(source, relative).parent
    while parent != source:
        try:
            parent.rmdir()
        except OSError:
            break
        parent = parent.parent


def remove_packages(workflow_dir: str | Path, package_names: Sequence[str]) -> VendorResult:
    """Remove only unchanged, unshared files recorded for *package_names*."""
    if not package_names:
        raise VendorError("--remove needs at least one package name")
    source = _source_directory(workflow_dir)
    manifest = _load_manifest(source, "aarch64")
    removing = {_remove_name(value) for value in package_names}
    missing = sorted(removing - set(manifest.packages))
    if missing:
        raise VendorError(f"Package(s) not recorded in {MANIFEST_NAME}: {', '.join(missing)}")
    retained, candidates = _removal_candidates(manifest, removing)
    delete, kept = _check_removals(source, candidates)
    for relative in sorted(delete):
        _safe_target(source, relative).unlink()
    for relative in sorted(delete):
        _remove_empty_parents(source, relative)
    updated = Manifest(manifest.arch, retained)
    _write_manifest(source, updated)
    with tempfile.TemporaryDirectory(prefix="r4-workflow-vendor-") as temporary:
        return _result("remove", source, updated, removing, (), kept, Path(temporary))


def _human_bytes(value: int) -> str:
    amount = float(value)
    for unit in ("B", "KiB", "MiB", "GiB"):
        if amount < 1024 or unit == "GiB":
            return f"{amount:.1f} {unit}"
        amount /= 1024
    return f"{amount:.1f} GiB"


def format_result(result: VendorResult) -> str:
    """Human-readable package changes and all four upload size budgets."""
    verb = "Vendored" if result.action == "vendor" else "Removed"
    names = ", ".join(result.changed) or "no new packages"
    lines = [f"{verb} {names} in {result.source_dir}"]
    if result.skipped:
        lines.append(f"Already in the step image: {', '.join(result.skipped)}")
    if result.kept_files:
        lines.append(f"Kept changed or non-regular files: {', '.join(result.kept_files)}")
    lines.extend(
        [
            f"Zipped: {_human_bytes(result.zipped_bytes)} / "
            f"{_human_bytes(ZIP_LIMIT_BYTES)} (500 MB limit)",
            f"Unpacked: {_human_bytes(result.unpacked_bytes)} / "
            f"{_human_bytes(UNPACKED_LIMIT_BYTES)}; {result.file_count} / "
            f"{UNPACKED_FILE_LIMIT:,} files",
            f"Personal HPC account: {_human_bytes(result.unpacked_bytes)} / "
            f"{_human_bytes(PERSONAL_HPC_LIMIT_BYTES)}",
        ]
    )
    return "\n".join(lines)
