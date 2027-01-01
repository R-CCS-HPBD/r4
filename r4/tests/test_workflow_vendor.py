"""Offline tests for ``r4 workflow vendor`` (all installers are fakes)."""

from __future__ import annotations

import csv
import json
from argparse import ArgumentParser
from collections.abc import Callable, Sequence
from pathlib import Path

import pytest

from r4._cli.workflow import WorkflowCommand
from r4.workflow_vendor import (
    InstallerFailed,
    VendorError,
    VendorResult,
    format_result,
    remove_packages,
    vendor_packages,
)

Installer = Callable[[Sequence[str]], None]


def _workflow(tmp_path: Path, source: str = ".") -> Path:
    root = tmp_path / "workflow"
    (root / source).mkdir(parents=True)
    (root / "workflow.json").write_text(
        json.dumps({"name": "vendor-test", "source": {"path": source}}), encoding="utf-8"
    )
    return root


def _write_dist(
    target: Path, name: str, version: str, files: dict[str, bytes] | None = None
) -> None:
    stem = name.replace("-", "_")
    dist_info = target / f"{stem}-{version}.dist-info"
    dist_info.mkdir(parents=True)
    contents = dict(files or {})
    contents.setdefault(f"{stem}.py", f'VERSION = "{version}"\n'.encode())
    contents[f"{dist_info.name}/METADATA"] = (
        f"Metadata-Version: 2.1\nName: {name}\nVersion: {version}\n".encode()
    )
    record = dist_info / "RECORD"
    contents[f"{dist_info.name}/RECORD"] = b""
    for relative, data in contents.items():
        path = target / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    with record.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle)
        for relative in contents:
            if not relative.endswith("/RECORD"):
                writer.writerow([relative, "", ""])


def _fake_installer(
    distributions: dict[str, str], files: dict[str, dict[str, bytes]] | None = None
) -> Installer:
    def install(argv: Sequence[str]) -> None:
        target = Path(argv[argv.index("--target") + 1])
        for name, version in distributions.items():
            _write_dist(target, name, version, (files or {}).get(name))

    return install


def _manifest(root: Path) -> dict:
    return json.loads((root / "vendored.json").read_text(encoding="utf-8"))


def test_vendor_installs_for_the_node_and_never_overwrites(tmp_path: Path) -> None:
    root = _workflow(tmp_path, "src")
    source = root / "src"
    calls: list[list[str]] = []

    def install(argv: Sequence[str]) -> None:
        calls.append(list(argv))
        _fake_installer({"demo": "1.2.3", "demo-dependency": "4.5.6"})(argv)

    result = vendor_packages(root, ["demo==1.2.3", "numpy"], installer=install)
    _assert_first_install(source, result, calls)

    before = _manifest(source)
    (source / "user_file.py").write_text("mine\n", encoding="utf-8")

    def colliding_install(argv: Sequence[str]) -> None:
        target = Path(argv[argv.index("--target") + 1])
        _write_dist(target, "other", "1.0", {"user_file.py": b"not mine\n"})

    with pytest.raises(VendorError, match="(?i)refusing to overwrite.*user_file.py"):
        vendor_packages(root, ["other"], installer=colliding_install)
    assert (source / "user_file.py").read_text(encoding="utf-8") == "mine\n"
    assert _manifest(source) == before
    assert (source / "demo.py").is_file()


def _assert_first_install(source: Path, result: VendorResult, calls: list[list[str]]) -> None:
    assert result.source_dir == str(source)
    assert (source / "demo.py").is_file()
    assert (source / "demo_dependency.py").is_file()
    assert not (source / "site-packages").exists()
    assert set(_manifest(source)["packages"]) == {"demo", "demo-dependency"}
    assert result.skipped == ["numpy"]
    _assert_node_arguments(calls[0])


def _assert_node_arguments(argv: Sequence[str]) -> None:
    assert argv[argv.index("--target") + 1] != str(argv[0])
    assert "--no-deps" not in argv
    assert argv[argv.index("--python-version") + 1] == "3.11"
    assert "--only-binary=:all:" in argv
    assert "--no-build" not in argv
    platforms = [argv[index + 1] for index, value in enumerate(argv) if value == "--platform"]
    assert platforms == ["manylinux_2_28_aarch64", "manylinux2014_aarch64"]


def test_image_versions_are_constraints_and_conflicts_name_the_package(tmp_path: Path) -> None:
    root = _workflow(tmp_path)
    with pytest.raises(VendorError, match="numpy.*2.4.6"):
        vendor_packages(root, ["numpy==1.26.4"], installer=_fake_installer({}))

    def install(argv: Sequence[str]) -> None:
        constraint = Path(argv[argv.index("--constraint") + 1]).read_text(encoding="utf-8")
        assert "numpy==2.4.6" in constraint
        assert "pandas==3.0.6" in constraint
        _write_dist(Path(argv[argv.index("--target") + 1]), "demo", "1.0")

    vendor_packages(root, ["demo"], installer=install)


def test_missing_wheels_and_gpu_packages_require_a_custom_image(tmp_path: Path) -> None:
    root = _workflow(tmp_path)

    def no_wheel(_argv: Sequence[str]) -> None:
        raise InstallerFailed("ERROR: No matching distribution found for source-only")

    with pytest.raises(VendorError, match="source-only.*custom step image"):
        vendor_packages(root, ["source-only"], installer=no_wheel)
    assert not (root / "vendored.json").exists()

    for name in ("torch", "nvidia-cublas-cu12", "cuda-python"):
        with pytest.raises(VendorError, match=f"{name}.*custom step image"):
            vendor_packages(root, [name], installer=_fake_installer({name: "1.0"}))


def test_a_transitive_gpu_dependency_is_also_refused(tmp_path: Path) -> None:
    root = _workflow(tmp_path)
    installer = _fake_installer({"gpu-wrapper": "1.0", "nvidia-runtime-cu12": "12.8"})
    with pytest.raises(VendorError, match="nvidia-runtime-cu12.*custom step image"):
        vendor_packages(root, ["gpu-wrapper"], installer=installer)
    assert not (root / "gpu_wrapper.py").exists()
    assert not (root / "vendored.json").exists()


def test_a_second_vendor_merges_and_replaces_only_recorded_packages(tmp_path: Path) -> None:
    root = _workflow(tmp_path)
    vendor_packages(root, ["alpha"], installer=_fake_installer({"alpha": "1.0"}))
    vendor_packages(root, ["beta"], installer=_fake_installer({"beta": "1.0"}))
    assert set(_manifest(root)["packages"]) == {"alpha", "beta"}

    (root / "user_file.py").write_text("keep me\n", encoding="utf-8")
    colliding = _fake_installer({"alpha": "2.0"}, {"alpha": {"user_file.py": b"new\n"}})
    with pytest.raises(VendorError, match="user_file.py"):
        vendor_packages(root, ["alpha==2.0"], installer=colliding)
    assert _manifest(root)["packages"]["alpha"]["version"] == "1.0"

    vendor_packages(root, ["alpha==2.0"], installer=_fake_installer({"alpha": "2.0"}))
    manifest = _manifest(root)
    assert set(manifest["packages"]) == {"alpha", "beta"}
    assert manifest["packages"]["alpha"]["version"] == "2.0"
    assert manifest["packages"]["beta"]["version"] == "1.0"
    assert (root / "beta.py").is_file()
    assert (root / "user_file.py").read_text(encoding="utf-8") == "keep me\n"


def test_remove_checks_content_sharing_and_path_containment(tmp_path: Path) -> None:
    root = _workflow(tmp_path)
    shared = {"shared.py": b"shared\n"}
    installer = _fake_installer({"alpha": "1.0", "beta": "1.0"}, {"alpha": shared, "beta": shared})
    vendor_packages(root, ["alpha", "beta"], installer=installer)
    (root / "alpha.py").write_text("edited by the user\n", encoding="utf-8")
    manifest_path = root / "vendored.json"
    unsafe = _manifest(root)
    unsafe["packages"]["alpha"]["files"]["../outside.py"] = "0" * 64
    manifest_path.write_text(json.dumps(unsafe), encoding="utf-8")
    with pytest.raises(VendorError, match="unsafe|leaves"):
        remove_packages(root, ["alpha"])
    assert _manifest(root) == unsafe

    safe = _manifest(root)
    del safe["packages"]["alpha"]["files"]["../outside.py"]
    manifest_path.write_text(json.dumps(safe), encoding="utf-8")
    result = remove_packages(root, ["alpha"])
    assert (root / "shared.py").read_bytes() == b"shared\n"
    assert (root / "alpha.py").read_text(encoding="utf-8") == "edited by the user\n"
    assert "alpha.py" in result.kept_files
    assert set(_manifest(root)["packages"]) == {"beta"}

    remove_packages(root, ["beta"])
    assert not (root / "shared.py").exists()
    assert (root / "alpha.py").is_file()


def test_x86_64_uv_and_cli_json_are_offline(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = _workflow(tmp_path)
    calls: list[list[str]] = []

    def install(argv: Sequence[str]) -> None:
        calls.append(list(argv))
        _fake_installer({"demo": "1.0"})(argv)

    monkeypatch.setattr("r4.workflow_vendor.importlib.util.find_spec", lambda _name: None)
    monkeypatch.setattr(
        "r4.workflow_vendor.shutil.which", lambda name: "/usr/bin/uv" if name == "uv" else None
    )
    monkeypatch.setattr("r4.workflow_vendor._run_installer", install)
    monkeypatch.setattr(
        "r4._cli._helpers._preflight_check",
        lambda **_kwargs: pytest.fail("local vendoring must not preflight a site"),
    )
    parser = ArgumentParser()
    WorkflowCommand().register(parser.add_subparsers(dest="command"))
    args = parser.parse_args(
        ["workflow", "vendor", str(root), "demo", "--arch", "x86_64", "--json"]
    )
    assert WorkflowCommand().handle(args) == 0
    argv = calls[0]
    assert argv[:3] == ["/usr/bin/uv", "pip", "install"]
    assert argv[argv.index("--python-platform") + 1] == "x86_64-manylinux_2_28"
    # uv rejects --no-build together with --only-binary; the latter already
    # guarantees that no source distribution can be built.
    assert "--no-build" not in argv
    assert "--only-binary=:all:" in argv
    assert "--no-deps" not in argv
    assert "500 MB" in format_result(
        vendor_packages(root, ["demo"], arch="x86_64", installer=_fake_installer({"demo": "1.0"}))
    )


def test_installer_failure_rolls_back_the_whole_install(tmp_path: Path) -> None:
    root = _workflow(tmp_path)
    (root / "keep.py").write_text("original\n", encoding="utf-8")

    def fail_after_writing(argv: Sequence[str]) -> None:
        target = Path(argv[argv.index("--target") + 1])
        _write_dist(target, "broken", "1.0", {"keep.py": b"changed\n"})
        raise InstallerFailed("simulated installer failure")

    with pytest.raises(VendorError, match="simulated installer failure"):
        vendor_packages(root, ["broken"], installer=fail_after_writing)
    assert (root / "keep.py").read_text(encoding="utf-8") == "original\n"
    assert not (root / "vendored.json").exists()


def test_neither_installer_is_a_clear_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = _workflow(tmp_path)
    monkeypatch.setattr("r4.workflow_vendor.importlib.util.find_spec", lambda _name: None)
    monkeypatch.setattr("r4.workflow_vendor.shutil.which", lambda _name: None)
    with pytest.raises(VendorError, match="Neither pip nor uv"):
        vendor_packages(root, ["demo"])
