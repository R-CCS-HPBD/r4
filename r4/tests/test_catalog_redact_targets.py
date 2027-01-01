"""D-46 regression coverage for catalog redaction target validation."""

from argparse import ArgumentParser

import pytest

from r4._cli import catalog

_ACCEPTED_TARGETS = ("contributors", "licence", "provenance", "description", "ontology", "raw")


@pytest.mark.parametrize("target", _ACCEPTED_TARGETS)
def test_redact_rules_accepts_each_designed_target(target):
    assert catalog._redact_rules([f"{target}:drop"]) == [{"target": target, "action": "drop"}]


def test_redact_rules_keeps_provenance_hash():
    assert catalog._redact_rules(["provenance:hash"]) == [
        {"target": "provenance", "action": "hash"}
    ]


def test_redact_rules_rejects_unknown_target_and_names_accepted_fields():
    with pytest.raises(ValueError, match="bad --redact spelling") as exc_info:
        catalog._redact_rules(["contributers:drop"])

    message = str(exc_info.value)
    assert "contributers:drop" in message
    for target in _ACCEPTED_TARGETS:
        assert target in message


class _FakeClient:
    def __init__(self):
        self.create_calls = []

    def create_scientific_catalog(self, **kwargs):
        self.create_calls.append(kwargs)
        return {
            "catalog_id": "scat-1",
            "name": kwargs["name"],
            "version": kwargs["version"],
        }


def test_create_rejects_unknown_target_before_sending_request(monkeypatch):
    client = _FakeClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)
    parser = ArgumentParser()
    catalog.CatalogCommand().register(parser.add_subparsers())
    args = parser.parse_args(
        [
            "catalog",
            "create",
            "mof-defects",
            "--project",
            "proj-a",
            "--redact",
            "nosuchfield:drop",
        ]
    )

    with pytest.raises(ValueError, match="nosuchfield:drop"):
        catalog.cmd_catalog(args)

    assert client.create_calls == []
