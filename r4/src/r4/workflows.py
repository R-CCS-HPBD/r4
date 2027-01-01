"""
R4 Workflow Client.

UMRS workflow management and triggering for the R4 SDK.

Separation of concerns:
- DataClient: File upload/download (UMRS ZeroMQ)
- RAGClient: Embedding and semantic search (HTTP)
- WorkflowClient: UMRS workflow triggers and management (HTTP)
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import tempfile
import uuid
import zipfile
from pathlib import Path
from typing import TYPE_CHECKING, Any, BinaryIO, Dict, List, Optional, cast
from urllib.parse import quote

from r4_contracts.workflows import (
    WorkflowCatalogItem as WorkflowDefinition,
)
from r4_contracts.workflows import (
    WorkflowResult,
    WorkflowStatus,
    WorkflowUploadResult,
    parse_workflow_ref,
    resolve_workflow_ref,
    workflow_ref_label,
)

from .errors import R4ConnectionError, R4Error
from .workflow_selection import validate_selection

if TYPE_CHECKING:
    from .client import Client


__all__ = [
    "WorkflowClient",
    "parse_workflow_ref",
    "resolve_workflow_ref",
    "workflow_ref_label",
    "read_export_manifest",
    "verify_export",
    "extract_export",
]


def _workflow_ref(workflow_name: str, version: Optional[str] = None) -> tuple[str, Optional[str]]:
    """``(name, version)`` of ``name[@X]`` + an explicit version (ADR-113 D-3);
    R4Error names a malformed reference or two versions that disagree."""
    try:
        name, chosen = resolve_workflow_ref(workflow_name, version)
    except ValueError as exc:
        raise R4Error(str(exc)) from exc
    return str(name), chosen


def _version_query(version: Optional[str]) -> Optional[Dict[str, str]]:
    """``?version=X`` for describe/delete/package/export; None = default."""
    return {"version": version} if version else None


def _named(**fields: Optional[str]) -> Dict[str, str]:
    """The optional request fields that were given."""
    return {key: value for key, value in fields.items() if value}


def _str_list(value: Any) -> List[str]:
    return [str(entry) for entry in value] if isinstance(value, list) else []


def _catalog_versions(item: Dict[str, Any]) -> Dict[str, Any]:
    """ADR-113 fields of one catalog row; empty from servers before versions."""
    return {
        "version": str(item.get("version") or ""),
        "versions": _str_list(item.get("versions")),
        "source_sha256": str(item.get("source_sha256") or ""),
    }


def _run_pin(data: Dict[str, Any]) -> tuple[str, str]:
    """``(workflow_version, source_sha256)`` a run pinned (ADR-113 D-4)."""
    return str(data.get("workflow_version") or ""), str(data.get("source_sha256") or "")


def _catalog_ownership(item: Dict[str, Any]) -> Dict[str, Any]:
    """Ownership fields of one UMRS catalog row. UMRS keeps the owner's
    ``user_id``/``scope``/``access`` on a row it shares and marks it
    ``shared: true`` (workflow_registry_handler._append_shared_workflows)."""
    access = item.get("access")
    return {
        "scope": str(item.get("scope") or ""),
        "owner": str(item.get("user_id") or ""),
        "shared": item.get("shared") is True,
        "access": [str(entry) for entry in access] if isinstance(access, list) else [],
    }


def _zip_manifest(path: Path) -> Optional[bytes]:
    """workflow.json of a zip bundle (root or one level deep, as UMRS reads
    it); None when the file is no readable zip or carries none — the server
    then refuses it by name."""
    if not zipfile.is_zipfile(path):
        return None
    with zipfile.ZipFile(path) as zf:
        names = sorted(
            (
                n
                for n in zf.namelist()
                if os.path.basename(n) == "workflow.json" and n.count("/") <= 1
            ),
            key=lambda n: n.count("/"),
        )
        return zf.read(names[0]) if names else None


def _manifest_name(raw: Optional[bytes]) -> str:
    """The ``name`` workflow.json declares, or "" when unreadable or unset.

    2026-11-23 dry run: uploads registered the folder name, so a bundle in
    ``x-wf/`` declaring ``"name": "x"`` was not runnable as ``x``."""
    if not raw:
        return ""
    try:
        manifest = json.loads(raw)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return ""
    name = manifest.get("name") if isinstance(manifest, dict) else None
    return name.strip() if isinstance(name, str) else ""


def _dir_upload_archive(
    path: Path, origin: str, workflow_name: Optional[str]
) -> tuple[str, str, bool]:
    """(zip to upload, name to register, cleanup) for a bundle directory.

    The name is the caller's, else workflow.json's ``name``, else the folder
    name (the console passes none: it registered the folder name)."""
    workflow_json = path / "workflow.json"
    if not workflow_json.is_file():
        raise R4Error(f"No workflow.json found in {path}")
    raw = workflow_json.read_bytes()
    _check_upload_contract(raw, str(origin))
    name = workflow_name or _manifest_name(raw) or path.name
    return _zip_directory(path), name, True


def _zip_upload_archive(
    path: Path, origin: str, workflow_name: Optional[str]
) -> tuple[str, str, bool]:
    """(zip, name to register, cleanup) for a ready zip; the name falls back
    to its workflow.json ``name``, then the file stem."""
    manifest = _zip_manifest(path)
    if manifest is not None:
        _check_upload_contract(manifest, str(origin))
    return str(path), workflow_name or _manifest_name(manifest) or path.stem, False


def upload_provenance(workflow_path: str) -> Optional[Dict[str, Any]]:
    """Where the uploaded tree comes from in git (ADR-108 D-6): its path in
    the repository, the repository, branch, commit and whether it has
    uncommitted changes. None outside a repository or when git fails: the
    upload goes ahead without it."""
    from .git_provenance import ProvenanceReader

    try:
        return ProvenanceReader().of(str(Path(workflow_path).expanduser()))
    except (OSError, ValueError):
        return None


#: Catalog scopes an upload may ask for; UMRS refuses ``system`` to non-admins.
UPLOAD_SCOPES = ("user", "system")


def _upload_scope(scope: Optional[str]) -> str:
    """The catalog scope to send: ``user`` unless the caller named another."""
    chosen = scope or "user"
    if chosen not in UPLOAD_SCOPES:
        raise R4Error(f"Workflow upload scope must be one of {', '.join(UPLOAD_SCOPES)}: {scope}")
    return chosen


def _upload_form(
    workflow_name: str, provenance: Optional[Dict[str, Any]], scope: str = "user"
) -> Dict[str, str]:
    """The upload's form fields; ``provenance`` as JSON when there is one.
    ``scope`` is sent only when it is not UMRS's default (``user``), so a
    plain upload's form is what it was before 2026-12-04."""
    form = {"workflow_name": workflow_name}
    if scope != "user":
        form["scope"] = scope
    if provenance:
        form["provenance"] = json.dumps(provenance, sort_keys=True)
    return form


def _check_upload_contract(raw: bytes, origin: str) -> None:
    """Refuse before the round trip what UMRS would refuse (2026-10-02):
    the upload contract (r4_contracts.workflow_package) makes a description
    and every step's ``depends_on`` mandatory, and UMRS refuses a ``version``
    that is not SemVer (ADR-113, ``workflows.invalid_version``). All errors
    in one message; warnings come back in the server's upload notice."""
    from r4_contracts.workflow_package import errors_of, format_problems, workflow_package_problems

    from .workflow_lint import version_problem

    try:
        manifest = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise R4Error(f"{origin}: workflow.json is not valid JSON: {exc}") from exc
    errors = errors_of(workflow_package_problems(manifest))
    listed = [format_problems(errors)] if errors else []
    problem = version_problem(manifest.get("version") if isinstance(manifest, dict) else None)
    if problem:
        listed.append(problem)
    selection_problem = _selection_problem(manifest)
    if selection_problem:
        listed.append(selection_problem)
    if listed:
        raise R4Error(
            f"{origin}: workflow.json does not meet the upload contract — "
            f"{'; '.join(listed)}. `r4 workflow lint {origin}` lists them with line numbers."
        )


def _selection_problem(manifest: Any) -> str:
    """Translate the shared optional-selection validator into a diagnostic."""
    if not isinstance(manifest, dict) or "selection" not in manifest:
        return ""
    if not isinstance(manifest["selection"], dict):
        return "selection: must be an object"
    try:
        validate_selection(manifest["selection"])
    except ValueError as exc:
        return str(exc)
    return ""


#: Never packed: interpreter caches and Finder litter would change the
#: version's digest (ADR-113 D-4) with no source edit.
_ZIP_SKIP_DIRS = frozenset({"__pycache__"})
_ZIP_SKIP_FILES = frozenset({".DS_Store"})
_ZIP_SKIP_SUFFIXES = (".pyc", ".pyo")


def _zip_skips(file_name: str) -> bool:
    return file_name in _ZIP_SKIP_FILES or file_name.endswith(_ZIP_SKIP_SUFFIXES)


def _zip_directory(path: Path) -> str:
    """Pack a workflow directory into a temp ZIP; return the archive path.
    ``__pycache__/``, ``*.pyc`` and ``.DS_Store`` stay out."""
    with tempfile.NamedTemporaryFile(suffix=".zip", delete=False) as tmp_zip:
        archive_path = tmp_zip.name
    with zipfile.ZipFile(archive_path, "w", zipfile.ZIP_DEFLATED) as zf:
        for root, dirs, files in os.walk(path):
            dirs[:] = sorted(d for d in dirs if d not in _ZIP_SKIP_DIRS)
            for file_name in sorted(files):
                if _zip_skips(file_name):
                    continue
                abs_path = os.path.join(root, file_name)
                arc_name = os.path.relpath(abs_path, path)
                zf.write(abs_path, arc_name)
    return archive_path


# ── Workflow export (2026-11-07) ──────────────────────────────────────────
#: The manifest UMRS writes into every ``GET /workflows/{name}/export`` zip.
EXPORT_MANIFEST = "EXPORT.json"
#: Archive members EXPORT.json may leave out of its own ``files`` list.
_EXPORT_UNLISTED = frozenset({EXPORT_MANIFEST, "workflow.json"})
_EXPORT_TIMEOUT_S = 600.0


class _CappedSink:
    """An in-memory write target that refuses more than ``cap`` bytes."""

    def __init__(self, cap: int) -> None:
        self._cap = cap
        self._chunks: list[bytes] = []
        self._size = 0

    def write(self, chunk: bytes) -> int:
        self._size += len(chunk)
        if self._size > self._cap:
            raise R4Error(f"the workflow export is larger than {self._cap} bytes")
        self._chunks.append(bytes(chunk))
        return len(chunk)

    def getvalue(self) -> bytes:
        return b"".join(self._chunks)


def _names_directory(dest: str | Path) -> bool:
    """*dest* ends with a separator (``exports/``): a directory is meant even
    when none exists yet. Checked on ``str(dest)`` because ``Path`` drops the
    trailing separator (2026-11-07)."""
    seps = tuple(sep for sep in ("/", os.sep, os.altsep) if sep)
    return str(dest).endswith(seps)


def _export_target(
    workflow_name: str, dest: str | Path | None, version: Optional[str] = None
) -> Path:
    """Where an export lands: ``./<name>.zip`` (``./<name>@<version>.zip`` for
    a chosen version) by default, ``<dir>/<that>`` for an existing directory
    or a *dest* ending in a separator (the caller creates it, parents
    included), else *dest* itself."""
    filename = f"{workflow_ref_label(workflow_name, version).replace('/', '_')}.zip"
    if dest is None:
        return Path.cwd() / filename
    target = Path(dest).expanduser()
    if _names_directory(dest) or target.is_dir():
        return target / filename
    return target


def read_export_manifest(path: str | Path) -> Dict[str, Any]:
    """EXPORT.json of a workflow export archive (unverified); R4Error when
    the file is no export archive."""
    try:
        with zipfile.ZipFile(path) as zf:
            raw = zf.read(EXPORT_MANIFEST)
        manifest = json.loads(raw)
    except (zipfile.BadZipFile, KeyError, OSError, ValueError) as exc:
        raise R4Error(f"{path}: not a readable workflow export archive ({exc})") from exc
    if not isinstance(manifest, dict) or not isinstance(manifest.get("files"), list):
        raise R4Error(f"{path}: {EXPORT_MANIFEST} carries no file list")
    return manifest


def _member_digest(zf: zipfile.ZipFile, name: str) -> tuple[str, int]:
    """sha256 hex and byte size of one archive member, read in chunks."""
    digest = hashlib.sha256()
    size = 0
    with zf.open(name) as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
            size += len(chunk)
    return digest.hexdigest(), size


def _entry_problems(zf: zipfile.ZipFile, members: set[str], entry: Any) -> List[str]:
    """What is wrong with one EXPORT.json ``files`` entry (empty: it matches)."""
    if not isinstance(entry, dict) or not isinstance(entry.get("path"), str):
        return [f"malformed {EXPORT_MANIFEST} entry {entry!r}"]
    rel = entry["path"]
    if rel not in members:
        return [f"{rel}: listed but missing from the archive"]
    sha, size = _member_digest(zf, rel)
    if sha != entry.get("sha256"):
        return [f"{rel}: sha256 mismatch"]
    if entry.get("size") is not None and entry.get("size") != size:
        return [f"{rel}: size mismatch ({size} bytes, listed {entry.get('size')})"]
    return []


def _export_problems(path: Path, files: List[Any]) -> List[str]:
    """Every mismatch between an archive and its EXPORT.json file list."""
    problems: List[str] = []
    with zipfile.ZipFile(path) as zf:
        members = {info.filename for info in zf.infolist() if not info.is_dir()}
        for entry in files:
            problems.extend(_entry_problems(zf, members, entry))
    listed = {str(e.get("path")) for e in files if isinstance(e, dict)}
    unlisted = sorted(members - listed - _EXPORT_UNLISTED)
    problems.extend(f"{name}: in the archive but not listed" for name in unlisted)
    return problems


def verify_export(path: str | Path, *, label: str | None = None) -> Dict[str, Any]:
    """Check an export archive against its EXPORT.json (sha256 + size of
    every listed file, no unlisted extras); return the manifest or raise
    R4Error naming the first problems. *label* names the file in errors."""
    shown = label or str(path)
    try:
        manifest = read_export_manifest(path)
    except R4Error as exc:
        raise R4Error(str(exc).replace(str(path), shown)) from exc
    problems = _export_problems(Path(path), manifest["files"])
    if problems:
        more = f" (+{len(problems) - 5} more)" if len(problems) > 5 else ""
        raise R4Error(f"{shown}: export verification failed: " + "; ".join(problems[:5]) + more)
    return manifest


def _safe_member_target(root: Path, name: str) -> Path:
    """Destination of archive member *name* under *root*; R4Error when the
    name is absolute or climbs out of *root* (zip-slip)."""
    pure = Path(name)
    target = (root / pure).resolve()
    if pure.is_absolute() or ".." in pure.parts or not target.is_relative_to(root):
        raise R4Error(f"refusing archive member {name!r}: it escapes {root}")
    return target


def extract_export(path: str | Path, dest_dir: str | Path, *, overwrite: bool = False) -> Path:
    """Unpack a (verified) export archive into *dest_dir*.

    Every member path is checked before anything is written, so an archive
    with one escaping path writes nothing. Existing files are kept unless
    *overwrite*. Returns the resolved directory.
    """
    root = Path(dest_dir).expanduser().resolve()
    with zipfile.ZipFile(path) as zf:
        infos = [info for info in zf.infolist() if not info.is_dir()]
        planned = [(_safe_member_target(root, info.filename), info) for info in infos]
        clashes = [str(t) for t, _ in planned if t.exists()]
        if clashes and not overwrite:
            raise R4Error(f"{clashes[0]} already exists; pass overwrite (CLI: --force)")
        for target, info in planned:
            target.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info) as src, target.open("wb") as dst:
                shutil.copyfileobj(src, dst)
    return root


def _file_digest(path: Path, algorithm: str = "sha256") -> tuple[str, int]:
    """Return the requested algorithm's hex digest and byte size of a downloaded file."""
    digest = hashlib.new(algorithm)
    size = 0
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
            size += len(chunk)
    return digest.hexdigest(), size


def _verify_result_output(path: Path, output: Dict[str, Any]) -> None:
    """Verify the downloaded bytes against any integrity metadata in *output*."""
    expected_size = output.get("size", output.get("size_bytes"))
    expected_digest = output.get("sha256")
    algorithm = "sha256"
    checksum = output.get("checksum")
    if expected_digest is None and isinstance(checksum, dict):
        algorithm = checksum.get("algorithm", "sha256")
        expected_digest = checksum.get("value")
    if expected_size is None and expected_digest is None:
        return

    actual_digest, actual_size = _file_digest(path, algorithm)
    if expected_size is not None and actual_size != expected_size:
        raise R4Error(
            f"Workflow output size mismatch for {output['key']}: "
            f"expected {expected_size} bytes, got {actual_size}"
        )
    if expected_digest is not None and actual_digest != expected_digest:
        raise R4Error(
            f"Workflow output {algorithm} mismatch for {output['key']}: "
            f"expected {expected_digest}, got {actual_digest}"
        )


def _existing_result_output_is_verified(path: Path, output: Dict[str, Any]) -> bool:
    """Return whether an existing file matches declared integrity metadata."""
    if not path.is_file():
        return False
    try:
        _verify_result_output(path, output)
    except (R4Error, OSError):
        return False
    checksum = output.get("checksum")
    return output.get("sha256") is not None or (
        isinstance(checksum, dict) and checksum.get("value") is not None
    )


def _download_result_output(files: Any, output: Dict[str, Any], target: Path) -> None:
    """Reuse a verified local output or stage, verify, and install a download."""
    if _existing_result_output_is_verified(target, output):
        return
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary_name = tempfile.mkstemp(
        dir=target.parent, prefix=f".{target.name}.", suffix=".part"
    )
    os.close(fd)
    temporary = Path(temporary_name)
    download_options: Dict[str, Any] = {
        "dest": temporary,
        "bucket": output["bucket"],
        "transfer": "relay",
    }
    expected_sha256 = output.get("sha256")
    checksum = output.get("checksum")
    if expected_sha256 is None and isinstance(checksum, dict):
        if checksum.get("algorithm", "sha256") == "sha256":
            expected_sha256 = checksum.get("value")
    if expected_sha256 is not None:
        download_options["expected_sha256"] = expected_sha256
    try:
        files.download_file(output["key"], **download_options)
        _verify_result_output(temporary, output)
        temporary.replace(target)
    finally:
        temporary.unlink(missing_ok=True)
        temporary.with_name(f"{temporary.name}.part").unlink(missing_ok=True)


def _validate_result_output_targets(targets: List[tuple[Dict[str, Any], Path]]) -> None:
    """Reject duplicate and file/directory collisions before writing any output."""
    first_at: Dict[Path, int] = {}
    for index, (_output, target) in enumerate(targets):
        _refuse_collision(targets, first_at.setdefault(target, index), index)
    for index, (_output, target) in enumerate(targets):
        for parent in target.parents:
            _refuse_collision(targets, first_at.get(parent, index), index)


def _refuse_collision(targets: List[tuple[Dict[str, Any], Path]], one: int, other: int) -> None:
    """Raise when two different outputs were found at one place."""
    if one != other:
        first, second = sorted((one, other))
        raise R4Error(
            "Workflow output destination paths collide: "
            f"{targets[first][0]['key']} and {targets[second][0]['key']}"
        )


def with_downloads(manifest: Dict[str, Any], downloaded: List[Path]) -> Dict[str, Any]:
    """*manifest*, one page, with the paths of its outputs. A download fetches
    every page: ``downloaded_total`` counts the files when there are more."""
    shown = len(manifest.get("outputs", []))
    answer = {**manifest, "downloaded_files": [str(path) for path in downloaded[:shown]]}
    if len(downloaded) > shown:
        answer["downloaded_total"] = len(downloaded)
    return answer


def _validate_result_manifest_version(manifest: Any) -> None:
    """Accept only the result-manifest schema understood by this client."""
    version = manifest.get("schema_version") if isinstance(manifest, dict) else None
    if version != "1.0" and (type(version) is not int or version != 1):
        raise R4Error(
            f"Unsupported workflow result manifest version "
            f"(schema_version={version!r}); expected '1.0'"
        )


def _validate_result_manifest_execution_id(manifest: Dict[str, Any], execution_id: str) -> None:
    """Bind a result manifest to the execution whose outputs are requested."""
    if manifest.get("execution_id") != execution_id:
        raise R4Error(
            "Workflow result manifest execution_id mismatch: "
            f"requested {execution_id!r}, got {manifest.get('execution_id')!r}"
        )


def _validate_result_output_location(output: Dict[str, Any]) -> str:
    """Validate a native output location and return its object key."""
    bucket = output.get("bucket")
    if not isinstance(bucket, str) or not bucket:
        raise R4Error(
            "Malformed workflow result manifest: output location bucket must be a non-empty string"
        )
    key = output.get("key")
    if not isinstance(key, str) or not key:
        raise R4Error(
            "Malformed workflow result manifest: output location key must be a non-empty string"
        )
    return key


class WorkflowClient:
    """
    Workflow client for UMRS workflow management and triggering.

    Access via Client.workflows:
        client = Client()
        result = client.workflows.trigger("ct-analysis", input_files=["scan.tif"])
        status = client.workflows.status(result.execution_id)

    Features:
    - Upload user-defined workflows
    - Trigger UMRS workflows
    - Monitor execution status
    - Retrieve results and artifacts
    - Cancel running workflows
    - List available workflows

    Common workflows:
    - ct-analysis: CT scan segmentation
    - video-analysis: video processing
    - embedding: Document embedding workflow
    """

    def __init__(self, parent: "Client"):
        """Initialize Workflow client."""
        self._parent = parent

    @property
    def _config(self):
        """Get config from parent."""
        return self._parent.config

    @property
    def _router(self):
        router = getattr(self._parent, "router", None)
        if router is not None:
            return router
        from ._transport_router import TransportRouter

        return TransportRouter(self._config)

    @property
    def _api_prefix(self) -> str:
        """/gw (gateway) or /umrs (direct-UMRS) — same probe as the parent.

        Duck-typed parents (test stubs without the probe) default to /gw.
        """
        return getattr(self._parent, "_api_prefix", "/gw")

    def _wf_url(self, suffix: str = "") -> str:
        """Workflows route root (WP-08: no /gw hardcode in direct-UMRS mode)."""
        return f"{self._config.gateway_url}{self._api_prefix}/workflows{suffix}"

    def upload(
        self,
        workflow_path: str,
        *,
        workflow_name: Optional[str] = None,
        force_http: bool = False,
        timeout: Optional[int] = None,
        scope: Optional[str] = None,
    ) -> WorkflowUploadResult:
        """Upload a workflow directory or zip archive.

        Args:
            workflow_path: Local workflow directory or zip archive.
            workflow_name: Optional workflow name override (default: the
                ``name`` in workflow.json).
            force_http: Retained for compatibility; workflow uploads always
                use the authenticated HTTP multipart route.
            timeout: Request timeout in seconds.
            scope: Catalog scope, ``user`` (default) or ``system`` (every
                user sees and may run it; UMRS accepts it from admins only).
                A ``system`` upload always goes over HTTP: the ZMQ upload
                has no scope field.

        Returns:
            WorkflowUploadResult describing the accepted upload.
        """
        scope = _upload_scope(scope)
        archive_path, resolved_workflow_name, should_cleanup = self._prepare_upload_archive(
            workflow_path,
            workflow_name,
        )
        # ADR-108 D-6: the source commit of the uploaded tree (HTTP only; the
        # ZMQ upload has no field for it and uploads without).
        provenance = upload_provenance(workflow_path)

        try:
            if force_http or scope != "user":
                return self._upload_via_http(
                    resolved_workflow_name, archive_path, timeout, provenance, scope
                )

            # Uploads are HTTPS-only.  Keeping the router call preserves the
            # common control-client path; zmq_fn=None makes its direct mode
            # select the HTTP callable without connecting ZeroMQ.
            return self._router.execute(
                "workflow_upload",
                http_fn=lambda: self._upload_via_http(
                    resolved_workflow_name,
                    archive_path,
                    timeout,
                    provenance,
                    scope,
                ),
                zmq_fn=None,
            )
        finally:
            if should_cleanup:
                try:
                    os.remove(archive_path)
                except OSError:
                    pass

    def trigger(
        self,
        workflow_id: str,
        *,
        input_files: Optional[List[str]] = None,
        parameters: Optional[Dict[str, Any]] = None,
        project_id: Optional[str] = None,
        wait: bool = False,
        timeout: Optional[int] = None,
        version: Optional[str] = None,
        graph_id: Optional[str] = None,
    ) -> WorkflowResult:
        """
        Trigger a workflow execution.

        Uses the gateway HTTP run endpoint for every transport configuration.

        Args:
            workflow_id: Workflow to trigger (alias: workflow_name); ``name@X``
                selects version X (ADR-113 D-3).
            version: Exact version to run; None runs the default (highest
                SemVer). Must agree with a ``name@X`` reference.
            input_files: List of S3 keys or file IDs to process.
            parameters: Workflow-specific parameters.
            project_id: Project context for the workflow.
            wait: Wait for completion before returning.
            timeout: Timeout in seconds when waiting (default: config timeout).
            graph_id: Knowledge graph (id or name) the results are added to;
                None uses the project's default graph. You must be able to
                write it. A server that does not know the field is refused
                before the run starts.

        Returns:
            WorkflowResult with execution ID and status.
        """
        workflow_id, version = _workflow_ref(workflow_id, version)
        run_params = dict(parameters or {})
        if input_files:
            run_params["input_files"] = input_files
        effective_project_id = project_id or self._config.project_id
        if effective_project_id:
            run_params.setdefault("project_id", effective_project_id)

        run_spec: Dict[str, Any] = {
            "workflow_name": workflow_id,
            "params": run_params,
            **_named(version=version, graph_id=graph_id),
        }

        result = self._trigger_via_http(workflow_id, run_spec, timeout)

        if wait and result.execution_id:
            return self.wait_for_completion(
                result.execution_id,
                timeout=timeout,
            )
        return result

    def plan(
        self,
        workflow_name: str,
        *,
        parameters: Optional[Dict[str, Any]] = None,
        input_files: Optional[List[str]] = None,
        version: Optional[str] = None,
        graph_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Ask UMRS for a signed plan of a run (ADR-105 D-4); nothing runs.

        The answer carries what the run would use (lane, partition, account,
        GPU steps, an upper-bound wall time, quota), ``signed`` + ``digest``
        to commit it, and whether the project allows an auto commit.
        ``version`` (or ``name@X``) plans that exact version (ADR-113 D-3).
        ``graph_id``: as for :meth:`trigger`; the plan signs it, so the commit
        uses the same graph.
        """
        workflow_name, version = _workflow_ref(workflow_name, version)
        payload: Dict[str, Any] = {
            "parameters": dict(parameters or {}),
            **_named(version=version, graph_id=graph_id),
        }
        if input_files:
            payload["input_files"] = list(input_files)
        # The plan signs the asking session; the commit sends the same one.
        return self._parent.http.post(
            self._wf_url(f"/{workflow_name}/plan"),
            json_body=payload,
            timeout=self._config.timeout,
            headers=self._session_headers(),
        )

    def _session_headers(self) -> Optional[Dict[str, str]]:
        """``x-r4-session-id`` of the bound companion session, if any."""
        companion_headers = getattr(self._parent, "_companion_headers", None)
        return companion_headers() if callable(companion_headers) else None

    def commit(
        self,
        workflow_name: str,
        *,
        signed: Dict[str, Any],
        digest: str,
        auto: bool = False,
        approval: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Run a plan UMRS signed (ADR-105 D-4). ``auto`` = no human approved
        this call; UMRS then applies the project's auto-commit threshold.
        ``approval``: a person's approval of an agent's plan
        (:func:`r4.plan_approval.person_approval`, ADR-139 D-4)."""
        body: Dict[str, Any] = {"signed": signed, "digest": digest, "auto": bool(auto)}
        if approval:
            body["approval"] = approval
        return self._parent.http.post(
            self._wf_url(f"/{workflow_name}/commit"),
            json_body=body,
            timeout=self._config.timeout,
            headers=self._session_headers(),
        )

    def describe(self, workflow_name: str, version: Optional[str] = None) -> Dict[str, Any]:
        """Return workflow metadata and parameter schema.

        ``version`` (or ``name@X``) describes that version; without one UMRS
        describes the default. The answer carries ``version``, ``versions``
        and ``source_sha256`` (ADR-113 D-3).
        """
        workflow_name, version = _workflow_ref(workflow_name, version)
        url = self._wf_url(f"/{workflow_name}")
        try:
            return self._parent.http.get(
                url, params=_version_query(version), timeout=self._config.timeout
            )
        except R4Error:
            raise
        except Exception as e:
            raise R4Error(f"Failed to describe workflow: {e}")

    def definition_package(
        self, workflow_name: str, version: Optional[str] = None
    ) -> Dict[str, Any]:
        """Definition + registered code rows (2026-10-01).

        Work-pane definition card payload: describe fields, resources, the
        step graph and capped code files. A server without the route answers
        404 — callers surface that honestly, never fabricate a package.
        """
        workflow_name, version = _workflow_ref(workflow_name, version)
        url = self._wf_url(f"/{workflow_name}/package")
        try:
            return self._parent.http.get(
                url, params=_version_query(version), timeout=self._config.timeout
            )
        except R4Error:
            raise
        except Exception as e:
            raise R4Error(f"Failed to fetch workflow package: {e}")

    def export(
        self,
        workflow_name: str,
        dest: str | Path | None = None,
        *,
        overwrite: bool = False,
        version: Optional[str] = None,
    ) -> Path:
        """Download a workflow you can see as a zip (2026-11-07).

        ``GET {workflows}/{name}/export`` answers for every workflow the
        caller may describe — own, ``system`` and shared ones (a project
        share follows the active project, sent as ``X-Project-ID``). The zip
        holds the registered source tree, ``workflow.json`` and
        ``EXPORT.json`` (checksums, excluded paths); container images are not
        included.

        *dest* defaults to ``./<name>.zip``; an existing directory, or a
        *dest* ending in a separator (created, parents included), receives
        ``<dir>/<name>.zip``. An existing file is refused unless *overwrite*.
        The body streams to a temp file beside the target, is verified
        against EXPORT.json and only then renamed into place — a failed
        download or checksum mismatch leaves no file behind (R4Error).
        ``version`` (or ``name@X``) exports that version (ADR-113 D-3).
        """
        workflow_name, version = _workflow_ref(workflow_name, version)
        target = _export_target(workflow_name, dest, version)
        if target.exists() and not overwrite:
            raise R4Error(f"{target} already exists; pass overwrite=True (CLI: --force)")
        target.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(
            prefix=f".{target.name}.", suffix=".part", dir=target.parent
        )
        partial = Path(tmp_name)
        try:
            with os.fdopen(fd, "wb") as handle:
                self._stream_export(workflow_name, handle, version)
            verify_export(partial, label=str(target))
            os.replace(partial, target)
        except BaseException:
            partial.unlink(missing_ok=True)
            raise
        return target

    def export_bytes(self, workflow_name: str, *, version: str, max_bytes: int) -> bytes:
        """One version's export zip, in memory (ADR-112 B2: r4 hashes the
        code it signs itself and never extracts it to disk). More than
        *max_bytes* is refused (R4Error)."""
        sink = _CappedSink(max_bytes)
        self._stream_export(workflow_name, cast(BinaryIO, sink), version=version)
        return sink.getvalue()

    def _stream_export(
        self, workflow_name: str, handle: BinaryIO, version: Optional[str] = None
    ) -> None:
        """Stream the export zip into *handle* (gateway auth + project headers);
        ``version`` selects one registered version (ADR-113)."""
        import httpx

        from ._http import map_httpx_error, raise_for_status, raise_if_web_login

        core = getattr(self._parent, "platform_http", None) or self._parent.http
        headers = core.build_headers()
        headers.pop("Content-Type", None)
        # JSON listed too: an expired credential then gets a JSON 401, not a
        # 302 to the HTML login page saved as the zip.
        headers["Accept"] = "application/zip, application/json"
        url = self._wf_url(f"/{quote(workflow_name, safe='')}/export")
        try:
            with core._client(_EXPORT_TIMEOUT_S) as client:  # noqa: SLF001 - shared HTTP config
                with client.stream(
                    "GET", url, headers=headers, params=_version_query(version)
                ) as response:
                    if response.is_error:
                        response.read()
                    raise_for_status(response)
                    raise_if_web_login(response)
                    for chunk in response.iter_bytes(chunk_size=8 * 1024 * 1024):
                        handle.write(chunk)
        except httpx.RequestError as exc:
            raise map_httpx_error(exc, gateway_url=self._config.gateway_url) from exc

    def delete(self, workflow_name: str, version: Optional[str] = None) -> Dict[str, Any]:
        """Delete a registered workflow (owner or admin only).

        ``version`` (or ``name@X``) deletes that one version; without one
        every version of the name goes (ADR-113 D-6).

        Never raises on missing workflows beyond surfacing the server 404 —
        callers that want idempotent deletes should catch R4Error and check
        for 404.
        """
        workflow_name, version = _workflow_ref(workflow_name, version)
        url = self._wf_url(f"/{workflow_name}")
        try:
            return self._parent.http.delete(
                url, params=_version_query(version), timeout=self._config.timeout
            )
        except R4Error:
            raise
        except Exception as e:
            raise R4Error(f"Failed to delete workflow: {e}")

    def adopt(self, from_name: str, name: str, version: str) -> Dict[str, Any]:
        """Re-register a name-versioned workflow as (``name``, ``version``)
        (ADR-113 D-8; owner or admin). UMRS copies the old name's files,
        access and triggers and disables the old name's triggers; it answers
        ``{name, version, source_sha256, from_name}``."""
        if not from_name or not name or not version:
            raise R4Error("adopt needs the old name, the new name and a version")
        url = self._wf_url("/adopt")
        body = {"from_name": from_name, "name": name, "version": version}
        try:
            return self._parent.http.post(url, json_body=body, timeout=self._config.timeout)
        except R4Error:
            raise
        except Exception as e:
            raise R4Error(f"Failed to adopt workflow: {e}")

    def set_trigger_version(
        self, workflow_name: str, version: Optional[str], *, owner: Optional[str] = None
    ) -> Dict[str, Any]:
        """Pin the version ingest triggers fire (ADR-113 D-7); None unpins
        (triggers then run the default version). ``owner``: an admin pins
        another owner's workflow (``?owner=``)."""
        url = self._wf_url(f"/{workflow_name}/triggers")
        try:
            return self._parent.http.put(
                url,
                json_body={"version": version or None},
                params={"owner": owner} if owner else None,
                timeout=self._config.timeout,
            )
        except R4Error:
            raise
        except Exception as e:
            raise R4Error(f"Failed to set the trigger version: {e}")

    # ── Run definitions (persisted invocation templates) ──────────────────

    def save_run_definition(
        self,
        name: str,
        workflow_name: str,
        params: Optional[Dict[str, Any]] = None,
        description: str = "",
        version: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Create/update a named run definition (workflow + params template).

        ``version`` (or ``workflow_name@X``) pins the version a replay runs;
        without one UMRS records the version it resolves (ADR-113 D-4).
        """
        workflow_name, version = _workflow_ref(workflow_name, version)
        url = self._wf_url("/run-definitions")
        body: Dict[str, Any] = {
            "name": name,
            "workflow_name": workflow_name,
            "params": dict(params or {}),
            "description": description,
        }
        if version:
            body["version"] = version
        try:
            return self._parent.http.request(
                "PUT", url, json_body=body, timeout=self._config.timeout
            )
        except R4Error:
            raise
        except Exception as e:
            raise R4Error(f"Failed to save run definition: {e}")

    def list_run_definitions(self) -> Dict[str, Any]:
        """List run definitions visible to the caller (owner, or all if admin)."""
        url = self._wf_url("/run-definitions")
        try:
            return self._parent.http.get(url, timeout=self._config.timeout)
        except R4Error:
            raise
        except Exception as e:
            raise R4Error(f"Failed to list run definitions: {e}")

    def get_run_definition(self, name: str) -> Dict[str, Any]:
        """Fetch one run definition by name."""
        url = self._wf_url(f"/run-definitions/{name}")
        try:
            return self._parent.http.get(url, timeout=self._config.timeout)
        except R4Error:
            raise
        except Exception as e:
            raise R4Error(f"Failed to get run definition: {e}")

    def delete_run_definition(self, name: str) -> Dict[str, Any]:
        """Delete one run definition (owner or admin)."""
        url = self._wf_url(f"/run-definitions/{name}")
        try:
            return self._parent.http.delete(url, timeout=self._config.timeout)
        except R4Error:
            raise
        except Exception as e:
            raise R4Error(f"Failed to delete run definition: {e}")

    def trigger_run_definition(
        self,
        name: str,
        *,
        wait: bool = False,
        timeout: Optional[int] = None,
    ) -> WorkflowResult:
        """Replay a persisted run definition — exact (workflow, params).

        No parameter overrides: the definition is the reproducibility record;
        UMRS replays the version it recorded (ADR-113 D-4).
        """
        definition = self.get_run_definition(name).get("definition", {})
        data = self._post_definition_trigger(name)
        workflow_name = str(definition.get("workflow_name") or "") or name
        result = self._workflow_result_from_response(data, workflow_name)
        # The response may omit the pin; the definition recorded it (ADR-113 D-4).
        result.workflow_version = result.workflow_version or str(
            definition.get("workflow_version") or ""
        )
        if wait and result.execution_id:
            return self.wait_for_completion(result.execution_id, timeout=timeout)
        return result

    def _post_definition_trigger(self, name: str) -> Dict[str, Any]:
        """POST ``/run-definitions/{name}/trigger``; R4Error on an error status."""
        url = self._wf_url(f"/run-definitions/{name}/trigger")
        try:
            # The replay starts a run, so it names the session as a trigger does.
            data = self._parent.http.post(
                url,
                json_body={},
                timeout=self._config.timeout,
                headers=self._session_headers(),
            )
        except R4Error:
            raise
        except Exception as e:
            raise R4Error(f"Failed to trigger run definition: {e}")
        if isinstance(data, dict) and data.get("status") == "error":
            raise R4Error(str(data.get("message", "run definition trigger failed")))
        return data

    def _trigger_via_zmq(
        self,
        workflow_id: str,
        run_spec: Dict[str, Any],
    ) -> WorkflowResult:
        """Trigger a workflow via ZMQ transport."""
        if not self._parent._ensure_transport_connected():
            raise R4ConnectionError("UMRS transport not available")

        transport = self._parent.transport
        username = self._parent._get_username()
        data = transport.request_workflow_run(username, run_spec)

        if data.get("status") == "error":
            raise R4Error(data.get("message", "Workflow trigger failed via ZMQ"))

        return self._workflow_result_from_response(data, workflow_id)

    def _trigger_via_http(
        self,
        workflow_id: str,
        run_spec: Dict[str, Any],
        timeout: Optional[int],
    ) -> WorkflowResult:
        """Trigger a workflow via HTTP Gateway."""
        url = self._wf_url(f"/{workflow_id}/trigger")
        params = dict(run_spec["params"])
        input_files = params.pop("input_files", None)
        project_id = params.pop("project_id", None)
        payload: Dict[str, Any] = {"parameters": params}
        if input_files:
            payload["input_files"] = input_files
        if project_id:
            payload["project_id"] = project_id
        payload.update(_named(version=run_spec.get("version"), graph_id=run_spec.get("graph_id")))
        try:
            if payload.get("graph_id"):
                self.require_run_graphs(workflow_id, payload)
            # ADR-105 D-5: UMRS stamps the run's job with this session
            # (spec.origin.session_id), so its terminal event finds the
            # session even after a restart.
            companion_headers = getattr(self._parent, "_companion_headers", None)
            data = self._parent.http.post(
                url,
                json_body=payload,
                timeout=timeout or self._config.timeout,
                headers=companion_headers() if callable(companion_headers) else None,
            )
        except R4Error:
            raise
        except Exception as e:
            raise R4Error(f"Workflow trigger failed: {e}")
        return self._workflow_result_from_response(data, workflow_id)

    def require_run_graphs(self, workflow_id: str, body: Dict[str, Any]) -> None:
        """Refuse a server that would drop ``graph_id`` and use another graph.

        It is asked to plan the run (nothing is written) for a graph that
        cannot exist. One that knows the field refuses that graph before it
        looks at the selected files, so files still unchecked do not matter.
        """
        try:
            self._parent.http.post(
                self._wf_url(f"/{workflow_id}/plan"),
                json_body={**body, "graph_id": f"r4-check-{uuid.uuid4().hex}"},
                timeout=self._config.timeout,
            )
        except R4Error as exc:
            code = str(exc.details.get("code") or "")
            if code == "workflows.unknown_graph":
                return
            if not code.startswith("selection."):
                raise
        raise R4Error(
            "This server does not support a named graph for a run's results; nothing was "
            "started. Without the graph option the project's own graph is used."
        )

    def _prepare_upload_archive(
        self,
        workflow_path: str,
        workflow_name: Optional[str],
    ) -> tuple[str, str, bool]:
        path = Path(workflow_path).expanduser().resolve()
        if not path.exists():
            raise R4Error(f"Workflow path not found: {workflow_path}")

        if path.is_dir():
            return _dir_upload_archive(path, workflow_path, workflow_name)
        if path.is_file() and path.suffix.lower() == ".zip":
            return _zip_upload_archive(path, workflow_path, workflow_name)
        raise R4Error(f"Workflow path must be a directory or .zip archive: {workflow_path}")

    def _upload_via_http(
        self,
        workflow_name: str,
        archive_path: str,
        timeout: Optional[int],
        provenance: Optional[Dict[str, Any]] = None,
        scope: str = "user",
    ) -> WorkflowUploadResult:
        import httpx

        url = self._wf_url("/upload")
        headers = self._parent._build_headers()
        headers.pop("Content-Type", None)

        try:
            req_timeout = timeout or self._config.timeout
            verify = self._config.verify_ssl
            with open(archive_path, "rb") as archive:
                with httpx.Client(timeout=req_timeout, verify=verify) as client:
                    response = client.post(
                        url,
                        data=_upload_form(workflow_name, provenance, scope),
                        files={"file": (f"{workflow_name}.zip", archive, "application/zip")},
                        headers=headers,
                    )
                    self._parent._handle_response_errors(response)
                    data = response.json()
                    return self._workflow_upload_result_from_response(data, workflow_name)
        except httpx.RequestError as e:
            raise R4Error(f"Workflow upload failed: {e}")

    def _workflow_definition_from_item(self, item: Dict[str, Any]) -> WorkflowDefinition:
        workflow_name = (
            item.get("name") or item.get("workflow_name") or item.get("workflow_id") or ""
        )
        entry = WorkflowDefinition(
            workflow_name=workflow_name,
            name=workflow_name,
            description=item.get("description", ""),
            parameters=item.get("parameters", []),
            **_catalog_ownership(item),
            **_catalog_versions(item),
        )
        # The display tag is the ownership label: a row another user shared
        # with the caller reads "shared · <owner>", never the owner's "user".
        entry.tags = [entry.scope_label] if entry.scope_label else []
        return entry

    def _workflow_result_from_response(
        self,
        data: Dict[str, Any],
        workflow_id: str,
    ) -> WorkflowResult:
        workflow_name = data.get("workflow_name") or data.get("workflow_id") or workflow_id
        outputs = {}
        for key in ("source_path", "steps", "params", "message", "chunks"):
            if key in data:
                outputs[key] = data[key]

        return WorkflowResult(
            execution_id=data.get("execution_id", ""),
            workflow_name=workflow_name,
            status=data.get("status", "accepted"),
            outputs=outputs,
            artifacts=data.get("artifacts", []),
            metrics=data.get("metrics"),
            duration_seconds=data.get("duration_seconds"),
            error=data.get("error"),
            durable_job_id=data.get("durable_job_id"),
            workflow_version=_run_pin(data)[0],
            source_sha256=_run_pin(data)[1],
        )

    def _workflow_upload_result_from_response(
        self,
        data: Dict[str, Any],
        workflow_name: str,
    ) -> WorkflowUploadResult:
        resolved_name = data.get("workflow_name") or data.get("workflow_id") or workflow_name
        return WorkflowUploadResult(
            workflow_name=resolved_name,
            status=data.get("status", "accepted"),
            accepted=bool(data.get("accepted", data.get("status") in ("ok", "unchanged"))),
            source_path=data.get("source_path"),
            message=data.get("message"),
            error=data.get("error"),
            version=str(data.get("version") or ""),
            source_sha256=str(data.get("source_sha256") or ""),
            warnings=_str_list(data.get("warnings")),
        )

    def _execution_url(self, execution_id: str, suffix: str = "") -> str:
        return self._wf_url(f"/executions/{execution_id}") + (f"/{suffix}" if suffix else "")

    def trigger_ct_analysis(
        self,
        input_files: List[str],
        *,
        model: str,
        project_id: Optional[str] = None,
        wait: bool = False,
    ) -> WorkflowResult:
        """
        Trigger the CT analysis workflow.

        Args:
            input_files: List of CT scan file IDs or S3 keys.
            model: Analysis model to use (required; e.g. an hmae or sam3 adapter).
            project_id: Project context.
            wait: Wait for completion.

        Returns:
            WorkflowResult with execution details.
        """
        return self.trigger(
            "ct-analysis",
            input_files=input_files,
            parameters={"model": model},
            project_id=project_id,
            wait=wait,
        )

    def trigger_video_analysis(
        self,
        input_files: List[str],
        *,
        analysis_type: str,
        project_id: Optional[str] = None,
        wait: bool = False,
    ) -> WorkflowResult:
        """
        Trigger the video analysis workflow.

        Args:
            input_files: List of video file IDs or S3 keys.
            analysis_type: Type of analysis (required; e.g. event-detection,
                behavior-tracking).
            project_id: Project context.
            wait: Wait for completion.

        Returns:
            WorkflowResult with execution details.
        """
        return self.trigger(
            "video-analysis",
            input_files=input_files,
            parameters={"analysis_type": analysis_type},
            project_id=project_id,
            wait=wait,
        )

    def status(
        self,
        execution_id: str,
    ) -> WorkflowStatus:
        """Get the current status of a workflow execution."""
        data = self._get_execution(execution_id, "status")
        return self._workflow_status_from_response(data, execution_id)

    def status_with_detail(self, execution_id: str) -> tuple[WorkflowStatus, Dict[str, Any]]:
        """The mapped status and the raw execution record, from ONE GET.

        ``r4 workflow status`` (slice 5c) prints both: the status lines, and
        the step records plus ``serving`` (UMRS ``execution.serving`` v1,
        absent on older servers) that the mapped status does not carry.
        """
        data = self._get_execution(execution_id, "status")
        return (
            self._workflow_status_from_response(data, execution_id),
            data.get("execution", data) or {},
        )

    def get_execution_detail(self, execution_id: str) -> Dict[str, Any]:
        """Raw execution record (unmangled dict).

        Exposes ``results.steps`` step-level statuses for live rendering
        (``r4 workflow watch``) without changing the mapped
        :class:`WorkflowStatus` contract.
        """
        data = self._get_execution(execution_id, "detail")
        return data.get("execution", data) or {}

    def _get_execution(self, execution_id: str, what: str) -> Dict[str, Any]:
        """``GET …/executions/<id>``; a transport failure names *what* failed."""
        url = self._execution_url(execution_id)
        try:
            return self._parent.http.get(url, timeout=self._config.timeout)
        except R4Error:
            raise
        except Exception as e:
            raise R4Error(f"Failed to fetch execution {what}: {e}") from e

    def list_executions(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """``GET .../workflows/executions`` (ADR-105 D-6, S6a), raw.

        The caller's executions since the UMRS started, newest first;
        ``params`` may carry ``status``, ``limit``, ``cursor``, ``fields``
        and ``summary``. Answers ``executions``, ``next_cursor`` and
        ``summary``.
        """
        try:
            return self._parent.http.get(
                self._wf_url("/executions"), params=params, timeout=self._config.timeout
            )
        except R4Error:
            raise
        except Exception as e:
            raise R4Error(f"Failed to list executions: {e}")

    def get_results(
        self,
        execution_id: str,
    ) -> WorkflowResult:
        """Get the structured results of an execution (partial or final)."""
        url = self._execution_url(execution_id, "results")
        try:
            data = self._parent.http.get(url, timeout=self._config.timeout)
        except R4Error:
            raise
        except Exception as e:
            raise R4Error(f"Failed to fetch execution results: {e}")
        return self._workflow_result_from_results_response(
            self._with_chunks(data, execution_id), execution_id
        )

    def _with_chunks(self, data: Dict[str, Any], execution_id: str) -> Dict[str, Any]:
        """The results of a chunked selection's parent with its ``chunks`` and
        error (under ``results``), which only the status route sends (ADR-115
        S8); any other answer unchanged."""
        if not (data.get("durable_job") or {}).get("fan_out_child_job_ids"):
            return data
        execution = self.get_execution_detail(execution_id)
        results = {**(data.get("results") or {}), "chunks": execution.get("chunks") or []}
        error = data.get("error") or execution.get("error")
        return {**data, "results": results, "error": error}

    def get_errors(self, execution_id: str, *, tail: int = 50) -> Dict[str, Any]:
        """Get the execution and its bounded native workflow error records."""
        url = self._execution_url(execution_id, "errors")
        try:
            return self._parent.http.get(url, params={"tail": tail}, timeout=self._config.timeout)
        except R4Error:
            raise
        except Exception as e:
            raise R4Error(f"Failed to fetch execution errors: {e}")

    def get_result_manifest(self, execution_id: str) -> Dict[str, Any]:
        """The versioned native-file result manifest (ADR-128 D-3): its first
        page, 200 outputs; a ``next_cursor`` says that there are more."""
        return self._result_manifest_page(execution_id, None)

    def complete_result_manifest(
        self, execution_id: str, manifest: Dict[str, Any]
    ) -> Dict[str, Any]:
        """*manifest* with the outputs of the pages after it."""
        cursor = manifest.get("next_cursor")
        if not cursor:
            return manifest
        outputs = list(manifest.get("outputs", []))
        while cursor:
            page = self._result_manifest_page(execution_id, cursor)
            outputs += page.get("outputs", [])
            if page.get("next_cursor") == cursor:
                raise R4Error("Malformed workflow result manifest: next_cursor does not advance")
            cursor = page.get("next_cursor")
        return {**manifest, "outputs": outputs, "next_cursor": None}

    def _result_manifest_page(self, execution_id: str, cursor: Optional[str]) -> Dict[str, Any]:
        """One page of the result manifest, checked."""
        url = self._execution_url(quote(execution_id, safe=""), "manifest")
        query: Dict[str, Any] = {"params": {"cursor": cursor}} if cursor else {}
        try:
            manifest = self._parent.http.get(url, timeout=self._config.timeout, **query)
        except R4Error:
            raise
        except Exception as e:
            raise R4Error(f"Failed to fetch execution result manifest: {e}")
        _validate_result_manifest_version(manifest)
        _validate_result_manifest_execution_id(manifest, execution_id)
        outputs = manifest.get("outputs", [])
        if not isinstance(outputs, list):
            raise R4Error("Malformed workflow result manifest: outputs must be a list")
        if not all(isinstance(output, dict) for output in outputs):
            raise R4Error("Malformed workflow result manifest: output entries must be objects")
        return manifest

    def download_result_outputs(
        self,
        execution_id: str,
        destination: str | Path,
        manifest: Optional[Dict[str, Any]] = None,
    ) -> List[Path]:
        """Download or reuse verified native outputs below *destination* in manifest
        order: those of every page, also when *manifest* is only the first."""
        if manifest is None:
            manifest = self.get_result_manifest(execution_id)
        _validate_result_manifest_version(manifest)
        _validate_result_manifest_execution_id(manifest, execution_id)
        outputs = manifest.get("outputs", [])
        if not isinstance(outputs, list):
            raise R4Error("Malformed workflow result manifest: outputs must be a list")
        outputs = self.complete_result_manifest(execution_id, manifest).get("outputs", [])
        root = Path(destination).expanduser().resolve()
        files = getattr(self._parent, "files", None)
        if files is None:
            from .files import FilesClient

            files = FilesClient(self._config)

        targets: List[tuple[Dict[str, Any], Path]] = []
        for output in outputs:
            key = _validate_result_output_location(output)
            target = (root / key).resolve()
            if not target.is_relative_to(root):
                raise R4Error(f"Workflow output key escapes the download destination: {key}")
            targets.append((output, target))

        _validate_result_output_targets(targets)
        downloaded: List[Path] = []
        for output, target in targets:
            _download_result_output(files, output, target)
            downloaded.append(target)
        return downloaded

    def get_outputs(self, execution_id: str) -> Dict[str, Any]:
        """Return the server-built per-source outputs manifest (ADR-115 D-4)."""
        url = self._execution_url(execution_id, "outputs")
        try:
            return self._parent.http.get(url, timeout=self._config.timeout)
        except R4Error:
            raise
        except Exception as e:
            raise R4Error(f"Failed to fetch execution outputs: {e}")

    def cancel(
        self,
        execution_id: str,
    ) -> WorkflowStatus:
        """Request cancellation of a running execution.

        The answer means the cancel was requested (ADR-139 D-5). The returned
        status carries a ``cancel_state`` attribute, how far the cancel got;
        None when the server sent none (an older server, a run that had
        ended). Read it with ``r4.cancel_state.cancel_state_of``.
        """
        from .cancel_state import cancel_state_of

        url = self._execution_url(execution_id, "cancel")
        try:
            data = self._parent.http.post(url, timeout=self._config.timeout)
        except R4Error:
            raise
        except Exception as e:
            raise R4Error(f"Failed to cancel execution: {e}")
        status = self._workflow_status_from_response(data, execution_id)
        # WorkflowStatus is the shared contract's type and has no such field,
        # so the state rides on this one returned object as an attribute.
        setattr(status, "cancel_state", cancel_state_of(data.get("execution", data) or {}))
        return status

    def approve_gate(
        self,
        execution_id: str,
        step_name: str,
        *,
        approved: bool = True,
        approver: Optional[str] = None,
        comment: Optional[str] = None,
    ) -> WorkflowStatus:
        """Approve or reject a waiting manual-gate step (W5)."""
        url = self._execution_url(execution_id, f"steps/{step_name}/approve")
        payload: Dict[str, Any] = {"approved": approved}
        if approver:
            payload["approver"] = approver
        if comment:
            payload["comment"] = comment
        try:
            data = self._parent.http.post(url, json_body=payload, timeout=self._config.timeout)
        except R4Error:
            raise
        except Exception as e:
            raise R4Error(f"Failed to submit gate decision: {e}")
        return self._workflow_status_from_response(data, execution_id)

    def list_workflow_triggers(
        self, workflow_name: str, version: Optional[str] = None
    ) -> Dict[str, Any]:
        """W4: declared event trigger subscriptions for a workflow.

        ADR-113: the answer also carries ``version`` (whose declarations
        these are), ``trigger_version`` (the pin), ``triggers_disabled`` and
        ``adopted_as``; ``version`` (or ``name@X``) shows that version's.
        """
        workflow_name, version = _workflow_ref(workflow_name, version)
        url = self._wf_url(f"/{workflow_name}/triggers")
        try:
            data = self._parent.http.get(
                url, params=_version_query(version), timeout=self._config.timeout
            )
        except R4Error:
            raise
        except Exception as e:
            raise R4Error(f"Failed to fetch workflow triggers: {e}")
        return data

    def list_workflows(
        self,
        *,
        tags: Optional[List[str]] = None,
        all_users: bool = False,
        all_versions: bool = False,
    ) -> List[WorkflowDefinition]:
        """
        List available workflows.

        Uses the gateway/UMRS HTTP catalog endpoint for every transport
        configuration.

        Args:
            tags: Optional filter by tags.
            all_users: Admin-only: list the full catalog across owners
                (the server strips the claim for non-admins). Default lists
                own + shared + system.
            all_versions: One row per registered version instead of one
                row per (owner, name) carrying the default ``version`` and
                every ``versions`` entry (ADR-113 D-3).

        Returns:
            List of WorkflowDefinition objects.
        """
        return self._list_workflows_via_http(tags, all_users, all_versions)

    def _list_workflows_via_http(
        self, tags: Optional[List[str]], all_users: bool = False, all_versions: bool = False
    ) -> List[WorkflowDefinition]:
        """List workflows via HTTP Gateway."""
        url = self._wf_url()
        params = {}
        if tags:
            params["tags"] = ",".join(tags)
        if all_users:
            params["all_users"] = "true"
        if all_versions:
            params["all_versions"] = "true"
        try:
            data = self._parent.http.get(url, params=params, timeout=self._config.timeout)
        except R4Error:
            raise
        except Exception as e:
            raise R4Error(f"Failed to list workflows: {e}")
        workflows = []
        for item in data.get("workflows", []):
            workflows.append(self._workflow_definition_from_item(item))
        return workflows

    def wait_for_completion(
        self,
        execution_id: str,
        *,
        poll_interval: float = 1.0,
        timeout: Optional[int] = None,
        progress_cb: Optional[Any] = None,
    ) -> WorkflowResult:
        """Poll execution status until terminal, then return final results."""
        import time

        deadline = None if timeout is None else time.time() + timeout
        terminal = {"succeeded", "failed", "cancelled", "completed"}
        last_status: Optional[str] = None
        while True:
            current = self.status(execution_id)
            if progress_cb is not None and current.status != last_status:
                try:
                    progress_cb(current)
                except Exception:
                    pass
                last_status = current.status
            if current.status in terminal:
                return self.get_results(execution_id)
            if deadline is not None and time.time() >= deadline:
                raise R4Error(
                    f"Timed out waiting for execution {execution_id} (last status={current.status})"
                )
            time.sleep(poll_interval)

    def _workflow_status_from_response(
        self,
        data: Dict[str, Any],
        execution_id: str,
    ) -> WorkflowStatus:
        execution = data.get("execution", data) or {}
        return WorkflowStatus(
            execution_id=execution.get("execution_id", execution_id),
            workflow_name=execution.get("workflow_name", ""),
            status=execution.get("status", "unknown"),
            started_at=str(execution.get("started_at")) if execution.get("started_at") else None,
            finished_at=str(execution.get("finished_at")) if execution.get("finished_at") else None,
            error=execution.get("error"),
            progress=float(execution.get("progress", 0.0) or 0.0),
            workflow_version=_run_pin(execution)[0],
            source_sha256=_run_pin(execution)[1],
        )

    def lint_file(
        self,
        filepath: str,
    ) -> list[dict]:
        """Server-side lint of a workflow draft JSON file — retired.

        The route was never mounted server-side (no UMRS router serves it;
        verified 2026-10-20, plan H-10.2 — UMRS's only lint surface is the
        K2 knowledge-bundle linter ``/umrs/k2/lint``). The method remains to
        fail with a clear error instead of a 404 trail; ``r4 workflow lint``
        keeps its client-side diagnostics and prints its server-unavailable
        warning as before.

        Raises:
            R4Error: Always — the server lint endpoint does not exist.
        """
        raise self._raise_retired_http(f"{self._wf_url('/lint')}")

    _RETIRED_LINT_HTTP = (
        "server-side workflow lint is not available: the lint route was "
        "never mounted in UMRS (retired 2026-10-20, plan H-10.2). "
        "Client-side lint runs with `r4 workflow lint <file>` (no --server)."
    )

    def _raise_retired_http(self, url: str) -> "R4Error":
        return R4Error(f"{self._RETIRED_LINT_HTTP} (off: {url})")

    def _workflow_result_from_results_response(
        self,
        data: Dict[str, Any],
        execution_id: str,
    ) -> WorkflowResult:
        results = data.get("results") or {}
        artifacts = [a.get("key", "") for a in (data.get("artifacts") or []) if a.get("key")]
        return WorkflowResult(
            execution_id=data.get("execution_id", execution_id),
            workflow_name=str(data.get("workflow_name") or ""),
            status=data.get("execution_status") or "unknown",
            outputs=results,
            artifacts=artifacts,
            error=data.get("error"),
            durable_job_id=data.get("durable_job_id"),
            workflow_version=_run_pin(data)[0],
            source_sha256=_run_pin(data)[1],
        )
