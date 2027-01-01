"""Source contract for the web workspace's acknowledged session archive.

These checks deliberately need neither node_modules nor a JavaScript runtime.
They pin the UI seam while the Vitest suites exercise its behaviour.
"""

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / "packages/r4-app/src/App.tsx"
SIDEBAR = ROOT / "packages/r4-app/src/components/Sidebar.tsx"
TYPES = ROOT / "packages/r4-console-ui/src/types.ts"
ROUTES = ROOT / "packages/r4-console-ui/src/transport/routes.ts"


def _source(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def _function(source: str, name: str) -> str:
    start = source.index(f"function {name}(")
    next_function = source.find("\nfunction ", start + 1)
    return source[start:] if next_function < 0 else source[start:next_function]


def test_sidebar_has_an_accessible_non_navigation_archive_action() -> None:
    source = _source(SIDEBAR)
    item = _function(source, "Item")

    assert "onArchive: (sid: string) => void" in source
    assert 'className="r4-session-archive"' in item
    assert 'aria-label={`${pending ? "Archiving" : "Archive"} ${row.title}`}' in item
    # 2026-12-30 (UX review, web-next-rubric-15): Archive asks first, and a
    # pending button keeps the focus, so it is `aria-disabled`, with a click
    # that does nothing, instead of the `disabled` attribute.
    assert "aria-disabled={pending}" in item
    assert "if (!pending) onAsk(" in item
    assert "event.stopPropagation();" in item
    assert "onArchive(row.sid);" in item


def test_app_uses_the_existing_archive_command_and_acknowledgement_gate() -> None:
    source = _source(APP)
    archive = _function(source, "useArchive")

    assert 'store.send({ kind: "session.archive", sid })' in archive
    assert "env.fetch(" not in archive
    assert "commandFetch(" not in archive
    assert re.search(r"data\?\.archived\s*!==\s*true", archive)
    assert "active.current" in archive
    assert "return () => {" in archive


def test_archive_acknowledgement_precedes_every_visible_success_effect() -> None:
    archive = _function(_source(APP), "useArchive")

    assert archive.index("data?.archived !== true") < archive.index("setArchived(")
    assert archive.index("data?.archived !== true") < archive.index("refresh();")
    assert archive.index("data?.archived !== true") < archive.index('navigate({ page: "home" })')


def test_acknowledged_rows_are_hidden_from_followed_and_listed_groups() -> None:
    source = _source(APP)
    console = _function(source, "Console")

    assert "sidebarGroups(state.view, list.sessions" in console
    assert "archived.has(row.sid)" in console
    assert "onArchive={archive.run}" in console
    assert "archivePending={archive.pending}" in console
    # 2026-12-30 (UX review, web-next-rubric-16): a failed list has its own
    # display with Retry, so the sidebar's error line carries the archive
    # failure, then a failed "New conversation"; the list's goes to `list`.
    assert 'error={archive.error ?? failureAt(create.failure, "sidebar")?.sentence}' in console
    assert "list={listState(list, outbox.signInEnded)}" in console
    assert "onRetry={list.refresh}" in console


def test_existing_transport_owns_the_empty_scoped_archive_post() -> None:
    types = _source(TYPES)
    routes = _source(ROUTES)

    assert '| { kind: "session.archive"; sid: string }' in types
    archive_case = routes.split('case "session.archive":', 1)[1].split("case ", 1)[0]
    assert "post(`${sessionUrl(base, command.sid)}/archive`, {})" in archive_case
    sse = _source(ROUTES.parent / "sse.ts")
    assert 'credentials: "same-origin"' in sse
    assert "encodeURIComponent(sid)" in routes
