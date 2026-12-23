"""Docs read by r4 tests must keep the r4 suite in a docs-only change."""

from __future__ import annotations

from scripts import ci_change_scope


def _load_scope():
    return ci_change_scope


def _classify(module, monkeypatch, tmp_path, files, source):
    test_dir = tmp_path / "r4" / "tests"
    test_dir.mkdir(parents=True)
    (test_dir / "test_docs.py").write_text(source, encoding="utf-8")
    monkeypatch.chdir(tmp_path)
    suites, _ = module.classify(files)
    return suites


def test_design_doc_read_by_an_r4_test_runs_r4(tmp_path, monkeypatch):
    module = _load_scope()
    suites = _classify(
        module,
        monkeypatch,
        tmp_path,
        ["docs/R4-UMRS-DESIGN.md"],
        '_DESIGN = Path(__file__).resolve().parents[2] / "docs/R4-UMRS-DESIGN.md"\n',
    )
    assert suites == frozenset({"r4"})


def test_unrelated_doc_still_skips_r4(tmp_path, monkeypatch):
    module = _load_scope()
    suites = _classify(
        module,
        monkeypatch,
        tmp_path,
        ["docs/user-manual/unrelated.md"],
        '_DESIGN = Path(__file__).resolve().parents[2] / "docs/R4-UMRS-DESIGN.md"\n',
    )
    assert suites == frozenset()


def test_docs_path_join_is_discovered(tmp_path, monkeypatch):
    module = _load_scope()
    suites = _classify(
        module,
        monkeypatch,
        tmp_path,
        ["docs/user-manual/appendix-d-security.md"],
        '_MANUAL = Path(__file__).resolve().parents[2] / "docs" / "user-manual" / "appendix-d-security.md"\n',
    )
    assert suites == frozenset({"r4"})


def test_nested_doc_join_does_not_match_sibling_doc(tmp_path, monkeypatch):
    module = _load_scope()
    suites = _classify(
        module,
        monkeypatch,
        tmp_path,
        ["docs/user-manual/02-installation.md"],
        '_MANUAL = Path(__file__).resolve().parents[2] / "docs" / "user-manual" / "appendix-d-security.md"\n',
    )
    assert suites == frozenset()


def test_standalone_docs_command_does_not_read_every_doc(tmp_path, monkeypatch):
    module = _load_scope()
    suites = _classify(
        module,
        monkeypatch,
        tmp_path,
        ["docs/unrelated.md"],
        'args = parser.parse_args(["knowledge", "docs", "list"])\n',
    )
    assert suites == frozenset()


def test_doc_reader_scan_failure_runs_every_suite(tmp_path, monkeypatch):
    module = _load_scope()
    monkeypatch.chdir(tmp_path)

    def fail_scan():
        raise RuntimeError("cannot scan checkout")

    monkeypatch.setattr(module, "r4_doc_readers", fail_scan, raising=False)
    suites, _ = module.classify(["docs/R4-UMRS-DESIGN.md"])
    assert suites == module.ALL_SUITES


def test_malformed_r4_test_runs_every_suite(tmp_path, monkeypatch):
    module = _load_scope()
    suites = _classify(
        module,
        monkeypatch,
        tmp_path,
        ["docs/R4-UMRS-DESIGN.md"],
        "this is not valid Python (\n",
    )
    assert suites == module.ALL_SUITES
