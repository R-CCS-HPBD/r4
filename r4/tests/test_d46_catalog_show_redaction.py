"""D-46 regression coverage for human catalog redaction policy output."""

from argparse import Namespace

from r4._cli import catalog


class _FakeClient:
    def __init__(self, row):
        self.row = row

    def get_scientific_catalog(self, catalog_id):
        assert catalog_id == "scat-1"
        return self.row


def test_human_show_displays_redaction_rules(capsys):
    row = {
        "catalog_id": "scat-1",
        "project_id": "proj-a",
        "name": "mof-defects",
        "version": "1.0.0",
        "status": "active",
        "redaction_rules": [
            {"target": "contributors", "action": "hash"},
            {"field": "raw", "action": "drop"},
        ],
    }
    args = Namespace(catalog_id="scat-1", as_json=False)

    assert catalog._show(_FakeClient(row), args) == 0

    assert capsys.readouterr().out.splitlines() == [
        "scat-1  proj-a/mof-defects v1.0.0  status=active",
        "  redaction rules:",
        "    contributors: hash",
        "    raw: drop",
        "Provenance pins:",
        "  No provenance pins.",
    ]
