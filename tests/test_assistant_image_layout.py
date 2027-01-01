"""The assistant image copies single files, not the umrs package.

`Dockerfile.assistant-frontend` copies `assistant_service.py` and the few
modules it imports. This test lays the files out exactly as the Dockerfile's
COPY lines do and imports the service there, so an import the image does not
carry fails here and not when the container starts (found 2026-12-25: UMRS
#363 added imports and the image kept copying one file).
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
DOCKERFILE = REPO / "deploy/ansible/roles/front_end/files/Dockerfile.assistant-frontend"
COPY = re.compile(r"^COPY (umrs/src/\S+) /app/(\S+)$", re.M)

PROBE = """
import sys
import assistant_service
import umrs
from umrs.shared.endpoint_locality import url_locality
assert umrs.__file__.startswith(sys.argv[1]), umrs.__file__
assert url_locality("http://litellm:4000/v1") == "local"
assistant_service.check_upstream_at_start(assistant_service._resolve_config())
"""


def _image_layout(root: Path) -> None:
    for source, target in COPY.findall(DOCKERFILE.read_text()):
        destination = root / target
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(REPO / source, destination)


def test_the_assistant_service_imports_from_the_files_the_image_copies(tmp_path: Path) -> None:
    pytest.importorskip("fastapi")
    pytest.importorskip("httpx")
    if not (REPO / "umrs/src/umrs/api/assistant_service.py").exists():
        pytest.skip("the umrs submodule is not checked out")
    _image_layout(tmp_path)
    assert (tmp_path / "assistant_service.py").exists()
    env = dict(os.environ, PYTHONPATH=str(tmp_path))
    env["ASSISTANT_UPSTREAM_BASE_URL"] = "http://litellm:4000/v1"
    result = subprocess.run(
        [sys.executable, "-c", PROBE, str(tmp_path)],
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    assert result.returncode == 0, result.stderr[-2000:]
