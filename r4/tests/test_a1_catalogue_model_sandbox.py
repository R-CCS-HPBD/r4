"""D-12/A1: catalogue entries scope mini-RiVault to model serving."""

import json
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_CATALOGUE = _REPO_ROOT / "website" / "catalogue.json"
_JAPANESE_COMPUTE = _REPO_ROOT / "website" / "locales" / "ja" / "functions" / "compute.json"
_PROFILE_NAMES = ("gpu-job", "cpu-agent", "model-server", "embedding-job", "mcp-trusted")


def _english_function(function_id: str) -> dict:
    catalogue = json.loads(_CATALOGUE.read_text(encoding="utf-8"))
    return next(
        function
        for section in catalogue["sections"]
        for function in section["functions"]
        if function["id"] == function_id
    )


def _japanese_function(function_id: str) -> dict:
    compute = json.loads(_JAPANESE_COMPUTE.read_text(encoding="utf-8"))
    return compute["functions"][function_id]


def _assert_english_scope(english: dict) -> None:
    assert "model-serving sandbox" in english["summary"]
    assert "workflow jobs and agent sessions" in english["summary"]
    assert "own declared sandbox profiles" in english["summary"]
    assert "every server-side job" not in english["summary"]
    assert "Universal" not in english["title"]
    assert english["flow"] == ["Model server", "mini-RiVault", "Allowed data + endpoints"]


def _assert_japanese_scope(japanese: dict) -> None:
    assert "モデルサービングサンドボックス" in japanese["summary"]
    assert "ワークフロージョブ" in japanese["summary"]
    assert "エージェントセッション" in japanese["summary"]
    assert "宣言済みサンドボックスプロファイル" in japanese["summary"]
    assert "すべてのサーバーサイドジョブ" not in japanese["summary"]
    assert "全域" not in japanese["title"]
    assert japanese["flow"] == [
        "モデルサーバー",
        "mini-RiVault",
        "許可されたデータ + エンドポイント",
    ]


def _assert_profile_names() -> None:
    english_profiles = _english_function("D-13")
    japanese_profiles = _japanese_function("D-13")
    assert all(profile in english_profiles["surface"] for profile in _PROFILE_NAMES)
    assert all(profile in japanese_profiles["now"][0] for profile in _PROFILE_NAMES)


def test_catalogue_scopes_mini_rivault_to_model_serving() -> None:
    _assert_english_scope(_english_function("D-12"))
    _assert_japanese_scope(_japanese_function("D-12"))
    _assert_profile_names()
