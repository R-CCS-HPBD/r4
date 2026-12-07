"""External model profiles: staged paths stay offline and outside product code.

Real site profile membership and model selections belong to the operations
repository. These tests use a synthetic reranker profile and never download.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from unittest.mock import patch

from deploy import model_manifest as mm


def _external_profiles(tmp_path: Path) -> tuple[Path, dict[str, list[mm.ModelManifestRef]]]:
    path = tmp_path / "profiles.json"
    path.write_text(
        json.dumps(
            {
                "alpha": [
                    {
                        "name": "example-reranker",
                        "path": "${RERANKER_MODEL_PATH}",
                        "source": "filesystem_path",
                        "purpose": "Synthetic cross-encoder; reranking remains off by default",
                        "model_type": "reranker",
                    }
                ]
            }
        ),
        encoding="utf-8",
    )
    return path, mm._load_external_profiles(path)


def test_external_profile_defines_a_staged_reranker(tmp_path: Path) -> None:
    _, profiles = _external_profiles(tmp_path)
    (ref,) = [model for model in profiles["alpha"] if model.model_type == "reranker"]
    assert ref.name == "example-reranker"
    assert ref.source == "filesystem_path"
    assert ref.path == "${RERANKER_MODEL_PATH}"
    assert ref.sha256 == ""


def test_the_packaged_profiles_have_no_operator_reranker() -> None:
    for profile, models in mm._PROFILE_MODELS.items():
        assert all(model.model_type != "reranker" for model in models), profile


def test_external_list_is_offline_and_reports_unstaged(tmp_path: Path, capsys) -> None:
    path, _ = _external_profiles(tmp_path)
    env = {key: value for key, value in os.environ.items() if key != "RERANKER_MODEL_PATH"}
    with patch.dict(os.environ, env, clear=True):
        assert mm.main(["--profiles-json", str(path), "--profile", "alpha", "--list"]) == 0
    out = capsys.readouterr().out
    assert "example-reranker" in out and "[?]" in out


def test_external_list_sees_a_staged_directory(tmp_path: Path, capsys) -> None:
    _, profiles = _external_profiles(tmp_path)
    staged = tmp_path / "example-reranker"
    staged.mkdir()
    with patch.dict(os.environ, {"RERANKER_MODEL_PATH": str(staged)}):
        assert mm.cmd_list("alpha", profiles=profiles) == 0
    assert "[✓]" in capsys.readouterr().out
