"""ADR-128 D-1: client modules describe R4 as a client of UMRS."""

import ast
from pathlib import Path

_SOURCE_ROOT = Path(__file__).resolve().parents[1] / "src" / "r4"
_CLIENT_MODULES = (
    _SOURCE_ROOT / "cost.py",
    _SOURCE_ROOT / "providers" / "router.py",
    _SOURCE_ROOT / "companion" / "__init__.py",
)


def test_client_modules_do_not_call_r4_the_platform() -> None:
    """Opening docstrings must not give the client server ownership."""
    for module_path in _CLIENT_MODULES:
        source = module_path.read_text(encoding="utf-8")
        docstring = ast.get_docstring(ast.parse(source), clean=False)

        assert docstring is not None, module_path
        assert "R4 platform" not in docstring, module_path
