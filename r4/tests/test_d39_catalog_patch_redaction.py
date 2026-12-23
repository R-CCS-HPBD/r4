"""D-39 regression coverage for preserving catalog redaction policy on patch."""

from argparse import Namespace

from r4._cli import catalog


class _FakeClient:
    def __init__(self, redaction_rules):
        self.redaction_rules = redaction_rules
        self.reads = []
        self.patches = []

    def get_scientific_catalog(self, catalog_id):
        self.reads.append(catalog_id)
        return {"catalog_id": catalog_id, "redaction_rules": self.redaction_rules}

    def patch_scientific_catalog(self, catalog_id, *, patch):
        self.patches.append((catalog_id, patch))
        return {"catalog_id": catalog_id}


def _args(**overrides):
    values = {
        "catalog_id": "scat-1",
        "description": None,
        "ontology": None,
        "licence": None,
        "contributors": None,
        "redact": None,
        "as_json": False,
    }
    values.update(overrides)
    return Namespace(**values)


def test_patch_preserves_unmentioned_redaction_rules():
    rules = [{"field": "raw", "action": "drop"}]
    client = _FakeClient(rules)

    assert catalog._patch(client, _args(description="updated")) == 0

    assert client.reads == ["scat-1"]
    assert client.patches == [("scat-1", {"description": "updated", "redaction_rules": rules})]


def test_patch_explicit_redaction_does_not_read_current_catalog():
    client = _FakeClient([{"field": "contributors", "action": "hash"}])

    assert catalog._patch(client, _args(redact=["raw:drop"])) == 0

    assert client.reads == []
    assert client.patches == [
        ("scat-1", {"redaction_rules": [{"target": "raw", "action": "drop"}]})
    ]


def test_patch_explicit_empty_redaction_clears_without_read():
    client = _FakeClient([{"field": "contributors", "action": "hash"}])

    assert catalog._patch(client, _args(redact=[])) == 0

    assert client.reads == []
    assert client.patches == [("scat-1", {"redaction_rules": []})]
