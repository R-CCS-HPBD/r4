"""D-39/S-D39c: keep the data-catalogue rename visible in both clients."""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TUI_PANEL = ROOT / "packages/r4-tui-v3/src/components/science-catalog-panel.tsx"
VSCODE_PANEL = ROOT / "vscode-extension/webview-ui/src/components/KnowledgePanel.tsx"


def _source(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def test_tui_data_catalogue_alias_notice_and_search_contract() -> None:
    source = _source(TUI_PANEL)

    assert "<text fg={palette.accent} flexShrink={0}>data catalogue</text>" in source
    assert "former science catalog label now means the data catalogue" in source
    assert "Scientific Catalog is a separate object" in source
    assert "/ search catalogue…" in source
    assert "scienceActions.searchCatalog" in source
    assert "/umrs/catalog/search" in source
    # The sibling route retains the distinct D-39 Scientific Catalogs family.
    assert "scientificCatalogs" in source


def test_vscode_data_catalogue_alias_notice_and_search_contract() -> None:
    source = _source(VSCODE_PANEL)

    assert "<span>Data catalogue{hits.length > 0 ? ` (${hits.length})` : ''}</span>" in source
    assert 'aria-label="Data catalogue"' in source
    assert "former science catalog label now means the data catalogue" in source
    assert "Scientific Catalog is a separate object" in source
    assert 'placeholder="search objects (name, summary, tags)"' in source
    assert "searchCatalog(query.trim(), projectId)" in source
    assert "catalog/search" in source
