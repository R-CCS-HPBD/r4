"""ADR-128 D-37: SDK entry points name UMRS workflows."""

from __future__ import annotations

from pathlib import Path

_SDK_ROOT = Path(__file__).resolve().parents[1] / "src" / "r4"
_SDK_MODULES = tuple(
    _SDK_ROOT / module_name for module_name in ("__init__.py", "client.py", "rag.py", "data.py")
)


def test_sdk_entry_points_name_umrs_workflows() -> None:
    """Public SDK documentation uses platform names, not implementation names."""
    for module_path in _SDK_MODULES:
        source = module_path.read_text(encoding="utf-8")

        assert "UMRS workflow" in source, module_path.name
        assert "n8n" not in source.lower(), module_path.name
