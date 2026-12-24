"""D-39 pins: ``r4 catalog`` CLI verbs map onto the scientific-catalog routes."""

from __future__ import annotations

import json
from argparse import ArgumentParser, Namespace
from copy import deepcopy

import pytest


def _args(**over) -> Namespace:
    base = {
        "catalog_command": None,
        "name": "mof-defects",
        "project": "proj-a",
        "version": "0.1.0",
        "loop_id": "loop-1",
        "iteration": 2,
        "runtime": None,
        "description": "",
        "ontology": "",
        "graphs": [],
        "skills": [],
        "mcps": [],
        "embeds": [],
        "contributors": [],
        "licence": "",
        "provenance": None,
        "change_note": "",
        "catalog_id": "scat-1",
        "as_json": False,
    }
    base.update(over)
    return Namespace(**base)


def _access_cli_args(*argv: str) -> Namespace:
    from argparse import ArgumentParser

    from r4._cli.catalog import CatalogCommand

    parser = ArgumentParser()
    CatalogCommand().register(parser.add_subparsers())
    return parser.parse_args(["catalog", "access", *argv])


def _from_iteration_cli_args(*argv: str) -> Namespace:
    from argparse import ArgumentParser

    from r4._cli.catalog import CatalogCommand

    parser = ArgumentParser()
    CatalogCommand().register(parser.add_subparsers())
    return parser.parse_args(["catalog", "from-iteration", "loop-1", "2", "mof-defects", *argv])


def _diff_cli_args(*argv: str) -> Namespace:
    from argparse import ArgumentParser

    from r4._cli.catalog import CatalogCommand

    parser = ArgumentParser()
    CatalogCommand().register(parser.add_subparsers())
    return parser.parse_args(["catalog", "diff", *argv])


class _FakeClient:
    def __init__(self):
        self.calls = []
        self.pin_error = None

    def create_scientific_catalog(self, **kw):
        self.calls.append(("create", kw))
        return {"catalog_id": "scat-1", "name": kw["name"], "version": kw["version"]}

    def add_catalog_pin(self, cid, *, kind, ref, note=""):
        self.calls.append(("pin", cid, kind, ref, note))
        if self.pin_error is not None:
            raise self.pin_error
        return {"catalog_id": cid, "kind": kind, "ref": ref, "note": note}

    def list_scientific_catalogs(self, *, project_id=None):
        self.calls.append(("list", project_id))
        return {"catalogs": []}

    def get_scientific_catalog(self, cid):
        self.calls.append(("show", cid))
        return {"catalog_id": cid, "status": "active"}

    def get_catalog_access(self, catalog_id):
        self.calls.append(("get_access", catalog_id))
        return {
            "catalog_id": catalog_id,
            "project_id": "proj-a",
            "access": ["project:ops"],
        }

    def set_catalog_access(self, catalog_id, access):
        self.calls.append(("set_access", catalog_id, access))
        return {"catalog_id": catalog_id, "project_id": "proj-a", "access": access}

    def patch_scientific_catalog(self, cid, *, patch):
        self.calls.append(("patch", cid, patch))
        return {"catalog_id": cid}

    def retire_scientific_catalog(self, cid):
        self.calls.append(("retire", cid))
        return {"catalog_id": cid, "status": "retired"}


class _DiffClient:
    def __init__(self, rows):
        self.rows = rows
        self.calls = []

    def get_scientific_catalog(self, catalog_id):
        self.calls.append(("show", catalog_id))
        return self.rows[catalog_id]


class _ExportClient:
    def __init__(self, record, versions, access=None):
        self.record = record
        self.versions = versions
        self.access = [] if access is None else access
        self.access_calls = []

    def get_scientific_catalog(self, catalog_id):
        if catalog_id != self.record["catalog_id"]:
            raise LookupError(f"unknown catalog: {catalog_id}")
        return self.record

    def list_catalog_versions(self, *, project_id, name):
        assert (project_id, name) == ("proj-a", "mof-defects")
        return {"versions": list(reversed(self.versions))}

    def get_catalog_access(self, catalog_id):
        self.access_calls.append(catalog_id)
        return {"project_id": "proj-a", "access": self.access}


def _assert_export_unknown_id(monkeypatch, capsys):
    from r4 import cli

    monkeypatch.setattr("r4._cli._helpers._preflight_check", lambda **_: None)
    monkeypatch.setattr("sys.argv", ["r4", "catalog", "export", "scat-missing"])
    with pytest.raises(SystemExit) as exc_info:
        cli.main()
    assert exc_info.value.code == 1
    assert "unknown catalog: scat-missing" in capsys.readouterr().err


@pytest.fixture()
def fake_client(monkeypatch):
    from r4._cli import catalog as catalog_cli

    client = _FakeClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)
    return catalog_cli, client


def test_create_passes_member_lists(fake_client, capsys):
    cli, client = fake_client
    rc = cli.cmd_catalog(_args(catalog_command="create", graphs=["kg-1"], skills=["skl-1"]))
    assert rc == 0
    verb, kw = client.calls[0]
    assert verb == "create"
    assert kw["member_graph_ids"] == ["kg-1"]
    assert kw["skill_ids"] == ["skl-1"]
    assert "scat-1" in capsys.readouterr().out


def test_catalog_create_forwards_skill_mcp_and_embedding_ids(fake_client):
    cli, client = fake_client

    rc = cli.cmd_catalog(
        _args(
            catalog_command="create",
            graphs=["kg-1", "kg-2"],
            skills=["skill-1", "skill-2"],
            mcps=["mcp-1", "mcp-2"],
            embeds=["embed-1", "embed-2"],
        )
    )

    assert rc == 0
    verb, kw = client.calls[0]
    assert verb == "create"
    assert kw["member_graph_ids"] == ["kg-1", "kg-2"]
    assert kw["skill_ids"] == ["skill-1", "skill-2"]
    assert kw["mcp_server_ids"] == ["mcp-1", "mcp-2"]
    assert kw["embedding_model_ids"] == ["embed-1", "embed-2"]


def test_create_forwards_provenance_json_object(fake_client):
    cli, client = fake_client
    provenance = {"source": "iteration", "details": {"round": 2}, "tags": ["reviewed"]}

    rc = cli.cmd_catalog(_args(catalog_command="create", provenance=json.dumps(provenance)))

    assert rc == 0
    _, kw = client.calls[0]
    assert kw["provenance"] == provenance


def test_create_without_provenance_preserves_none(fake_client):
    cli, client = fake_client

    rc = cli.cmd_catalog(_args(catalog_command="create"))

    assert rc == 0
    _, kw = client.calls[0]
    assert kw["provenance"] is None


@pytest.mark.parametrize("raw", ["{not-json}", "[]", '"text"', "null", "42"])
def test_create_rejects_invalid_provenance_before_request(fake_client, raw):
    cli, client = fake_client

    with pytest.raises(ValueError, match="--provenance"):
        cli.cmd_catalog(_args(catalog_command="create", provenance=raw))

    assert client.calls == []


def test_list_empty_is_honest(fake_client, capsys):
    cli, client = fake_client
    rc = cli.cmd_catalog(_args(catalog_command="list"))
    assert rc == 0
    assert "No scientific catalogs." in capsys.readouterr().out


def test_list_human_output_shows_catalog_status(fake_client, capsys, monkeypatch):
    cli, client = fake_client
    result = {
        "catalogs": [
            {
                "catalog_id": "scat-active",
                "project_id": "proj-a",
                "name": "active-catalog",
                "version": "1.0.0",
                "status": "active",
            },
            {
                "catalog_id": "scat-retired",
                "project_id": "proj-a",
                "name": "retired-catalog",
                "version": "0.9.0",
                "status": "retired",
            },
        ]
    }
    monkeypatch.setattr(client, "list_scientific_catalogs", lambda *, project_id=None: result)

    assert cli.cmd_catalog(_args(catalog_command="list", as_json=False)) == 0

    lines = capsys.readouterr().out.splitlines()
    assert len(lines) == 2
    assert "scat-active" in lines[0]
    assert "status=active" in lines[0]
    assert "scat-retired" in lines[1]
    assert "status=retired" in lines[1]


def test_list_human_output_counts_embedding_models(fake_client, capsys, monkeypatch):
    cli, client = fake_client
    result = {
        "catalogs": [
            {
                "catalog_id": "scat-1",
                "project_id": "proj-a",
                "name": "mof-defects",
                "version": "0.1.0",
                "member_graph_ids": ["kg-1", "kg-2"],
                "skill_ids": ["skill-1"],
                "mcp_server_ids": ["mcp-1", "mcp-2", "mcp-3"],
                "embedding_model_ids": ["embed-1", "embed-2"],
                "licence": "CC-BY-4.0",
            }
        ]
    }
    monkeypatch.setattr(client, "list_scientific_catalogs", lambda *, project_id=None: result)

    assert cli.cmd_catalog(_args(catalog_command="list", as_json=False)) == 0

    assert capsys.readouterr().out == (
        "scat-1  proj-a/mof-defects v0.1.0  graphs=2 skills=1 mcp=3 "
        "embeddings=2  licence=CC-BY-4.0\n"
    )


def test_list_human_output_defaults_missing_embedding_models_to_zero(
    fake_client, capsys, monkeypatch
):
    cli, client = fake_client
    result = {"catalogs": [{"catalog_id": "scat-1", "version": "0.1.0"}]}
    monkeypatch.setattr(client, "list_scientific_catalogs", lambda *, project_id=None: result)

    assert cli.cmd_catalog(_args(catalog_command="list", as_json=False)) == 0

    assert "embeddings=0" in capsys.readouterr().out


def test_list_json_output_preserves_server_result(fake_client, capsys, monkeypatch):
    cli, client = fake_client
    result = {
        "catalogs": [
            {
                "catalog_id": "scat-1",
                "embedding_model_ids": ["embed-1", "embed-2"],
            }
        ]
    }
    monkeypatch.setattr(client, "list_scientific_catalogs", lambda *, project_id=None: result)

    assert cli.cmd_catalog(_args(catalog_command="list", as_json=True)) == 0

    assert capsys.readouterr().out == json.dumps(result, indent=2) + "\n"


def test_show_and_retire(fake_client):
    cli, client = fake_client
    assert cli.cmd_catalog(_args(catalog_command="show")) == 0
    assert cli.cmd_catalog(_args(catalog_command="retire")) == 0
    assert [c[0] for c in client.calls] == ["show", "retire"]


def test_export_writes_metadata_bundle(tmp_path, monkeypatch, capsys):
    from r4._cli import catalog as catalog_cli

    record = {
        "catalog_id": "scat-2",
        "project_id": "proj-a",
        "name": "mof-defects",
        "version": "0.2.0",
        "member_graph_ids": ["kg-2"],
        "skill_ids": ["skill-1"],
        "mcp_server_ids": ["mcp-1"],
        "embedding_model_ids": ["embed-1"],
        "provenance": {"source": "loop-1"},
        "licence": "CC-BY-4.0",
        "redaction_rules": [{"target": "raw", "action": "hash"}],
    }
    versions = [
        {"catalog_id": "scat-1", "version": "0.1.0"},
        {"catalog_id": "scat-2", "version": "0.2.0"},
    ]

    client = _ExportClient(record, versions)
    monkeypatch.setattr("r4.client.Client", lambda: client)
    output = tmp_path / "catalog.json"
    args = _args(catalog_command="export", catalog_id="scat-2", out=str(output))

    assert catalog_cli.cmd_catalog(args) == 0
    first = output.read_bytes()
    expected = {
        "format": "r4-scientific-catalog",
        "format_version": 1,
        "catalog": record,
        "versions": versions,
        "access": [],
        "pins": [],
    }
    assert json.loads(first) == expected
    assert client.access_calls == ["scat-2"]
    assert first == (json.dumps(expected, indent=2, sort_keys=True) + "\n").encode("utf-8")

    assert catalog_cli.cmd_catalog(args) == 0
    assert output.read_bytes() == first
    assert catalog_cli.cmd_catalog(_args(catalog_command="export", catalog_id="scat-2")) == 0
    assert capsys.readouterr().out.encode("utf-8") == first

    _assert_export_unknown_id(monkeypatch, capsys)


def test_export_writes_a_versioned_portable_bundle_envelope(tmp_path, monkeypatch, capsys):
    from r4._cli import catalog as catalog_cli

    record = {
        "catalog_id": "scat-2",
        "project_id": "proj-a",
        "name": "mof-defects",
        "version": "0.2.0",
        "description": "defect study",
        "provenance": {"source": "loop-1"},
    }
    monkeypatch.setattr("r4.client.Client", lambda: _ExportClient(record, [record]))
    output = tmp_path / "catalog.json"

    assert (
        catalog_cli.cmd_catalog(
            _args(catalog_command="export", catalog_id="scat-2", out=str(output))
        )
        == 0
    )

    bundle = json.loads(output.read_text(encoding="utf-8"))
    assert bundle["format"] == "r4-scientific-catalog"
    assert bundle["format_version"] == 1
    assert set(bundle) == {"format", "format_version", "catalog", "versions", "access", "pins"}

    client = _ImportClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)
    assert (
        catalog_cli.cmd_catalog(
            _args(catalog_command="import", bundle=str(output), project="proj-b", as_json=True)
        )
        == 0
    )
    result = json.loads(capsys.readouterr().out)
    assert result["imported_versions"] == {"0.2.0": "new-0.2.0"}


def test_export_includes_selected_catalog_provenance_pins(monkeypatch, capsys):
    from r4._cli import catalog as catalog_cli

    pins = [
        {"kind": "job", "ref": "run-7", "note": "training"},
        {"kind": "finding", "ref": "find-3", "note": "validated"},
    ]
    record = {
        "catalog_id": "scat-2",
        "project_id": "proj-a",
        "name": "mof-defects",
        "version": "0.2.0",
        "provenance": {"source": "loop-1", "pins": pins},
    }
    monkeypatch.setattr("r4.client.Client", lambda: _ExportClient(record, [record]))

    assert catalog_cli.cmd_catalog(_args(catalog_command="export", catalog_id="scat-2")) == 0

    bundle = json.loads(capsys.readouterr().out)
    assert bundle["pins"] == pins
    assert "pins_note" not in bundle


def test_export_includes_access_policy(monkeypatch, capsys):
    from r4._cli import catalog as catalog_cli

    record = {"catalog_id": "scat-2", "project_id": "proj-a", "name": "mof-defects"}
    client = _ExportClient(record, [], access=["project:zeta", "project:ops"])
    monkeypatch.setattr("r4.client.Client", lambda: client)

    assert catalog_cli.cmd_catalog(_args(catalog_command="export", catalog_id="scat-2")) == 0

    exported = json.loads(capsys.readouterr().out)
    assert exported["access"] == ["project:ops", "project:zeta"]
    assert client.access_calls == ["scat-2"]


@pytest.mark.parametrize("rule_key,other_key", [("field", "target"), ("target", "field")])
def test_export_applies_contributor_redaction(tmp_path, monkeypatch, rule_key, other_key):
    from r4._cli import catalog as catalog_cli

    selected_rule = {rule_key: "contributors", "action": "drop"}
    version_rule = {other_key: "contributors", "action": "drop"}
    record = {
        "catalog_id": "scat-2",
        "project_id": "proj-a",
        "name": "mof-defects",
        "version": "0.2.0",
        "contributors": ["researcher-b"],
        "redaction_rules": [selected_rule],
    }
    versions = [
        {
            "catalog_id": "scat-1",
            "version": "0.1.0",
            "contributors": ["researcher-a"],
            "redaction_rules": [],
        },
        {
            "catalog_id": "scat-2",
            "version": "0.2.0",
            "contributors": ["researcher-b"],
            "redaction_rules": [version_rule],
        },
    ]
    original = deepcopy((record, versions))
    client = _ExportClient(record, versions)
    monkeypatch.setattr("r4.client.Client", lambda: client)
    output = tmp_path / "redacted.json"

    assert (
        catalog_cli.cmd_catalog(
            _args(catalog_command="export", catalog_id="scat-2", out=str(output))
        )
        == 0
    )

    bundle = json.loads(output.read_text(encoding="utf-8"))
    assert [
        (row.get("contributors", "<omitted>"), row["redaction_rules"])
        for row in [bundle["catalog"], *bundle["versions"]]
    ] == [
        ("<omitted>", [selected_rule]),
        ("<omitted>", []),
        ("<omitted>", [version_rule]),
    ]
    assert (record, versions) == original


def test_export_honours_version_only_contributor_redaction(tmp_path, monkeypatch):
    from r4._cli import catalog as catalog_cli

    version_rule = {"target": "contributors", "action": "drop"}
    plain_record = {
        "catalog_id": "scat-4",
        "project_id": "proj-a",
        "name": "mof-defects",
        "version": "0.2.0",
        "contributors": ["researcher-d"],
        "redaction_rules": [{"target": "provenance", "action": "hash"}],
    }
    plain_versions = [
        {"catalog_id": "scat-3", "version": "0.1.0", "contributors": ["researcher-c"]},
        {
            "catalog_id": "scat-4",
            "version": "0.2.0",
            "contributors": ["researcher-d"],
            "redaction_rules": [version_rule],
        },
    ]
    plain_original = deepcopy((plain_record, plain_versions))
    client = _ExportClient(plain_record, plain_versions)
    monkeypatch.setattr("r4.client.Client", lambda: client)
    output = tmp_path / "version-redacted.json"

    assert (
        catalog_cli.cmd_catalog(
            _args(catalog_command="export", catalog_id="scat-4", out=str(output))
        )
        == 0
    )

    bundle = json.loads(output.read_text(encoding="utf-8"))
    assert [
        (row.get("contributors", "<omitted>"), row.get("redaction_rules") or [])
        for row in [bundle["catalog"], *bundle["versions"]]
    ] == [
        (["researcher-d"], [{"target": "provenance", "action": "hash"}]),
        (["researcher-c"], []),
        ("<omitted>", [version_rule]),
    ]
    assert (plain_record, plain_versions) == plain_original


@pytest.mark.parametrize("read_method", ["list_catalog_versions", "get_catalog_access"])
def test_catalog_export_does_not_truncate_output_on_read_failure(
    tmp_path, monkeypatch, read_method
):
    from r4._cli import catalog as catalog_cli

    record = {"catalog_id": "scat-2", "project_id": "proj-a", "name": "mof-defects"}
    client = _ExportClient(record, [record])

    def fail_read(*args, **kwargs):
        raise RuntimeError("catalog read failed")

    monkeypatch.setattr(client, read_method, fail_read)
    monkeypatch.setattr("r4.client.Client", lambda: client)
    output = tmp_path / "catalog.json"
    original = b'{"last":"good"}\n'
    output.write_bytes(original)

    with pytest.raises(RuntimeError, match="catalog read failed"):
        catalog_cli.cmd_catalog(
            _args(catalog_command="export", catalog_id="scat-2", out=str(output))
        )

    assert output.read_bytes() == original


def test_import_recreates_exported_catalog_metadata(tmp_path, fake_client, capsys):
    cli, client = fake_client
    pins = [
        {"kind": "job", "ref": "run-7", "note": "training"},
        {"kind": "finding", "ref": "find-3", "note": "validated"},
    ]
    record = {
        "catalog_id": "scat-old",
        "project_id": "proj-a",
        "name": "mof-defects",
        "version": "0.2.0",
        "description": "defect study",
        "ontology": "onto-1",
        "member_graph_ids": ["kg-1"],
        "skill_ids": ["skill-1"],
        "mcp_server_ids": ["mcp-1"],
        "embedding_model_ids": ["embed-1"],
        "contributors": ["researcher-1"],
        "licence": "CC-BY-4.0",
        "provenance": {"source": "loop-1", "pins": pins},
        "change_note": "validated",
        "redaction_rules": [{"field": "contributors", "action": "hash"}],
    }
    bundle = {
        "catalog": record,
        "versions": [],
        "access": ["project:ops"],
        "pins": pins,
    }
    path = tmp_path / "catalog.json"
    path.write_text(json.dumps(bundle), encoding="utf-8")
    parser = ArgumentParser()
    cli.CatalogCommand().register(parser.add_subparsers())
    args = parser.parse_args(["catalog", "import", str(path), "--project", "proj-b", "--json"])

    assert cli.cmd_catalog(args) == 0

    verb, creation = client.calls[0]
    assert verb == "create"
    assert creation == {
        "project_id": "proj-b",
        "name": "mof-defects",
        "version": "0.2.0",
        "description": "defect study",
        "ontology": "onto-1",
        "member_graph_ids": ["kg-1"],
        "skill_ids": ["skill-1"],
        "mcp_server_ids": ["mcp-1"],
        "embedding_model_ids": ["embed-1"],
        "contributors": ["researcher-1"],
        "licence": "CC-BY-4.0",
        "provenance": {"source": "loop-1"},
        "change_note": "validated",
        "redaction_rules": [{"field": "contributors", "action": "hash"}],
    }
    assert client.calls[1:] == [
        ("pin", "scat-1", "job", "run-7", "training"),
        ("pin", "scat-1", "finding", "find-3", "validated"),
        ("set_access", "scat-1", ["project:ops"]),
    ]
    assert json.loads(capsys.readouterr().out) == {
        "catalog_id": "scat-1",
        "name": "mof-defects",
        "version": "0.2.0",
        "imported_versions": {"0.2.0": "scat-1"},
    }


class _ImportClient(_FakeClient):
    """Create/retire like the server: an existing project/name/version row is returned as-is."""

    def __init__(self, fail_on=None):
        super().__init__()
        self.rows = {}
        self.fail_on = fail_on

    def create_scientific_catalog(self, **kw):
        if kw["version"] == self.fail_on:
            raise RuntimeError("store unavailable")
        self.calls.append(("create", kw))
        row = {**kw, "catalog_id": f"new-{kw['version']}", "status": "active"}
        return self.rows.setdefault(row["catalog_id"], row)

    def retire_scientific_catalog(self, cid):
        super().retire_scientific_catalog(cid)
        self.rows[cid]["status"] = "retired"
        return self.rows[cid]


def _exported_version(version, **over):
    pins = [{"kind": "job", "ref": f"run-{version}", "note": ""}]
    return {
        "catalog_id": f"old-{version}",
        "project_id": "proj-a",
        "name": "mof-defects",
        "version": version,
        "status": "active",
        "description": f"study {version}",
        "ontology": "onto-1",
        "member_graph_ids": [f"kg-{version}"],
        "skill_ids": [f"skill-{version}"],
        "mcp_server_ids": [f"mcp-{version}"],
        "embedding_model_ids": [f"embed-{version}"],
        "contributors": [f"author-{version}"],
        "licence": "CC-BY-4.0",
        "provenance": {"source": f"loop-{version}", "pins": pins},
        "change_note": f"note {version}",
        "redaction_rules": [{"target": f"field-{version}", "action": "drop"}],
        **over,
    }


def _creation(version):
    creation = _exported_version(version, project_id="proj-b")
    del creation["catalog_id"], creation["status"]
    return creation


@pytest.fixture()
def import_history(tmp_path, monkeypatch):
    """Import a three-version bundle (0.9.0 selected) through the given client."""
    from r4._cli import catalog as catalog_cli

    # The export sorts versions as text, which puts 0.10.0 first.
    versions = [
        _exported_version("0.10.0"),
        _exported_version("0.8.0", status="retired"),
        _exported_version("0.9.0"),
    ]
    selected = versions[2]
    bundle = {
        "catalog": selected,
        "versions": versions,
        "access": ["project:ops"],
        "pins": selected["provenance"]["pins"],
    }
    path = tmp_path / "catalog.json"
    path.write_text(json.dumps(bundle), encoding="utf-8")
    args = _args(catalog_command="import", bundle=str(path), project="proj-b", as_json=True)

    def run(client):
        monkeypatch.setattr("r4.client.Client", lambda: client)
        return catalog_cli.cmd_catalog(args)

    return run


def test_import_recreates_all_exported_versions(import_history, capsys):
    client = _ImportClient()

    assert import_history(client) == 0

    expected = [_creation(version) for version in ("0.8.0", "0.9.0", "0.10.0")]
    # The selected version's pins go through the pin route, never twice.
    del expected[1]["provenance"]["pins"]
    assert client.calls == [
        ("create", expected[0]),
        ("retire", "new-0.8.0"),
        ("create", expected[1]),
        ("create", expected[2]),
        ("pin", "new-0.9.0", "job", "run-0.9.0", ""),
        ("set_access", "new-0.9.0", ["project:ops"]),
    ]
    result = json.loads(capsys.readouterr().out)
    assert (result["catalog_id"], result["version"]) == ("new-0.9.0", "0.9.0")
    assert result["imported_versions"] == {
        "0.8.0": "new-0.8.0",
        "0.9.0": "new-0.9.0",
        "0.10.0": "new-0.10.0",
    }


def test_import_failure_halfway_names_the_versions_already_imported(import_history, capsys):
    client = _ImportClient(fail_on="0.10.0")

    with pytest.raises(RuntimeError, match="store unavailable"):
        import_history(client)

    captured = capsys.readouterr()
    assert captured.out == ""
    assert "already imported:\n  v0.8.0 = new-0.8.0\n  v0.9.0 = new-0.9.0\n" in captured.err
    assert [call[0] for call in client.calls] == ["create", "retire", "create"]

    # The same import run again completes the history.
    client.fail_on = None
    assert import_history(client) == 0
    assert list(client.rows) == ["new-0.8.0", "new-0.9.0", "new-0.10.0"]


def test_import_does_not_repeat_pins_already_present(import_history):
    client = _ImportClient()
    client.rows["new-0.9.0"] = _exported_version("0.9.0", catalog_id="new-0.9.0")

    assert import_history(client) == 0
    assert "pin" not in [call[0] for call in client.calls]


def test_import_refuses_an_existing_version_with_other_members(import_history, capsys):
    client = _ImportClient()
    client.rows["new-0.8.0"] = _exported_version(
        "0.8.0", catalog_id="new-0.8.0", member_graph_ids=["kg-other"]
    )

    with pytest.raises(ValueError, match="already exists in proj-b as new-0.8.0"):
        import_history(client)

    assert [call[0] for call in client.calls] == ["create"]
    assert "already imported: none" in capsys.readouterr().err


def test_import_existing_version_rejects_conflicting_immutable_metadata(import_history):
    client = _ImportClient()
    client.rows["new-0.8.0"] = _exported_version("0.8.0", catalog_id="new-0.8.0", licence="MIT")

    with pytest.raises(ValueError, match="different licence"):
        import_history(client)

    assert [call[0] for call in client.calls] == ["create"]


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("description", "a different description"),
        ("ontology", "onto-other"),
        ("contributors", ["another-author"]),
        ("provenance", {"source": "another-loop"}),
        ("redaction_rules", [{"target": "other-field", "action": "hash"}]),
    ],
)
def test_import_existing_version_rejects_other_exported_metadata(import_history, field, value):
    client = _ImportClient()
    client.rows["new-0.8.0"] = _exported_version("0.8.0", catalog_id="new-0.8.0", **{field: value})

    with pytest.raises(ValueError, match=f"different {field}"):
        import_history(client)

    assert [call[0] for call in client.calls] == ["create"]


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("description", "a different description"),
        ("ontology", "onto-other"),
        ("contributors", ["another-author"]),
        ("licence", "MIT"),
        ("provenance", {"source": "another-loop"}),
        ("redaction_rules", [{"target": "other-field", "action": "hash"}]),
    ],
)
def test_import_refuses_an_existing_version_with_other_immutable_metadata(
    import_history, capsys, field, value
):
    client = _ImportClient()
    client.rows["new-0.8.0"] = _exported_version("0.8.0", catalog_id="new-0.8.0", **{field: value})

    with pytest.raises(ValueError, match=f"different {field}"):
        import_history(client)

    assert [call[0] for call in client.calls] == ["create"]
    assert capsys.readouterr().out == ""


@pytest.mark.parametrize(
    "envelope",
    [
        {"format": "other-catalog", "format_version": 1},
        {"format": "r4-scientific-catalog", "format_version": 2},
    ],
)
def test_import_rejects_an_unsupported_marked_envelope_before_creating_versions(
    tmp_path, monkeypatch, envelope
):
    from r4._cli import catalog as catalog_cli

    record = _exported_version("0.8.0")
    bundle = {
        **envelope,
        "catalog": record,
        "versions": [record],
        "access": [],
        "pins": [],
    }
    path = tmp_path / "catalog.json"
    path.write_text(json.dumps(bundle), encoding="utf-8")
    client = _ImportClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)

    with pytest.raises(ValueError, match="unsupported catalog bundle"):
        catalog_cli.cmd_catalog(
            _args(catalog_command="import", bundle=str(path), project="proj-b", as_json=True)
        )

    assert client.calls == []


@pytest.mark.parametrize("field", ["registry_resolved", "registry_unreachable"])
def test_import_existing_version_rejects_exported_registry_results(tmp_path, monkeypatch, field):
    from r4._cli import catalog as catalog_cli

    source = _exported_version("0.8.0")
    model_id = source["embedding_model_ids"][0]
    source["provenance"]["embedding_models"] = [{"id": model_id, field: True}]
    path = tmp_path / "catalog.json"
    path.write_text(
        json.dumps({"catalog": source, "versions": [source], "access": [], "pins": []}),
        encoding="utf-8",
    )
    client = _ImportClient()
    existing = _exported_version("0.8.0", catalog_id="new-0.8.0")
    existing["provenance"]["embedding_models"] = [{"id": model_id, field: False}]
    client.rows["new-0.8.0"] = existing
    monkeypatch.setattr("r4.client.Client", lambda: client)

    with pytest.raises(ValueError, match="different provenance"):
        catalog_cli.cmd_catalog(
            _args(catalog_command="import", bundle=str(path), project="proj-b", as_json=True)
        )

    assert [call[0] for call in client.calls] == ["create"]


def test_import_allows_destination_only_derived_embedding_pins(import_history):
    client = _ImportClient()
    existing = _exported_version("0.9.0", catalog_id="new-0.9.0")
    existing["provenance"]["embedding_models"] = [{"id": "embed-0.9.0", "registry_resolved": True}]
    client.rows["new-0.9.0"] = existing

    assert import_history(client) == 0
    assert "pin" not in [call[0] for call in client.calls]


def test_import_rejects_unexpected_embedding_provenance_without_members(tmp_path, monkeypatch):
    from r4._cli import catalog as catalog_cli

    source = _exported_version("0.8.0", embedding_model_ids=[], provenance={"source": "loop-0.8.0"})
    path = tmp_path / "catalog.json"
    path.write_text(
        json.dumps({"catalog": source, "versions": [source], "access": [], "pins": []}),
        encoding="utf-8",
    )
    client = _ImportClient()
    existing = _exported_version(
        "0.8.0", catalog_id="new-0.8.0", embedding_model_ids=[], provenance={"source": "loop-0.8.0"}
    )
    existing["provenance"]["embedding_models"] = []
    client.rows["new-0.8.0"] = existing
    monkeypatch.setattr("r4.client.Client", lambda: client)

    with pytest.raises(ValueError, match="different provenance"):
        catalog_cli.cmd_catalog(
            _args(catalog_command="import", bundle=str(path), project="proj-b", as_json=True)
        )

    assert [call[0] for call in client.calls] == ["create"]


def test_show_human_lists_member_counts(fake_client, capsys):
    cli, client = fake_client
    client.get_scientific_catalog = lambda cid: {
        "catalog_id": cid,
        "project_id": "proj-a",
        "name": "mof-defects",
        "version": "0.1.0",
        "status": "active",
        "members": {
            "graphs": ["kg-1", "kg-2"],
            "skills": ["skill-1"],
            "mcps": [],
            "embeds": ["embed-1", "embed-2", "embed-3"],
        },
    }

    assert cli.cmd_catalog(_args(catalog_command="show")) == 0

    out = capsys.readouterr().out
    assert "graphs=2 skills=1 mcp=0 embeddings=3" in out


def test_show_human_output_lists_member_identifiers(fake_client, capsys):
    cli, client = fake_client
    member_ids = ("graph-exact", "skill-exact", "mcp-exact", "embedding-exact")
    client.get_scientific_catalog = lambda cid: {
        "catalog_id": cid,
        "project_id": "proj-a",
        "name": "mof-defects",
        "version": "0.1.0",
        "status": "active",
        "members": {
            "graphs": [member_ids[0]],
            "skills": [member_ids[1]],
            "mcps": [member_ids[2]],
            "embeds": [member_ids[3]],
        },
    }

    assert cli.cmd_catalog(_args(catalog_command="show", as_json=False)) == 0

    out = capsys.readouterr().out
    for member_id in member_ids:
        assert member_id in out


def test_diff_reports_membership_and_metadata_changes(monkeypatch, capsys):
    from r4._cli import catalog as catalog_cli

    before = {
        "catalog_id": "scat-1",
        "project_id": "proj-a",
        "name": "mof-defects",
        "version": "0.1.0",
        "description": "Defect candidates",
        "ontology": "mof-defect-ontology",
        "members": {
            "graphs": ["kg-1", "kg-2"],
            "skills": ["skill-1"],
            "mcps": [],
            "embeds": [],
        },
        "contributors": ["researcher-a"],
        "licence": "CC-BY-4.0",
        "provenance": {"research_loop": "loop-1"},
        "change_note": "initial",
        "redaction_rules": [],
    }
    after = deepcopy(before)
    after.update(
        {
            "catalog_id": "scat-2",
            "version": "0.2.0",
            "licence": "Apache-2.0",
            "members": {
                "graphs": ["kg-2", "kg-3"],
                "skills": ["skill-1"],
                "mcps": [],
                "embeds": [],
            },
        }
    )
    originals = deepcopy((before, after))
    client = _DiffClient({"scat-1": before, "scat-2": after})
    monkeypatch.setattr("r4.client.Client", lambda: client)

    rc = catalog_cli.cmd_catalog(_diff_cli_args("scat-1", "scat-2", "--json"))

    assert rc == 0
    assert json.loads(capsys.readouterr().out) == {
        "from": {"catalog_id": "scat-1", "version": "0.1.0"},
        "to": {"catalog_id": "scat-2", "version": "0.2.0"},
        "members": {"graphs": {"added": ["kg-3"], "removed": ["kg-1"]}},
        "metadata": {
            "licence": {"from": "CC-BY-4.0", "to": "Apache-2.0"},
        },
    }
    assert (before, after) == originals


def test_diff_human_reports_equivalent_versions(monkeypatch, capsys):
    from r4._cli import catalog as catalog_cli

    before = {
        "catalog_id": "scat-1",
        "project_id": "proj-a",
        "name": "mof-defects",
        "version": "0.1.0",
        "members": {"graphs": ["kg-1"]},
        "licence": "CC-BY-4.0",
    }
    after = {**before, "catalog_id": "scat-2", "version": "0.2.0"}
    client = _DiffClient({"scat-1": before, "scat-2": after})
    monkeypatch.setattr("r4.client.Client", lambda: client)

    rc = catalog_cli.cmd_catalog(_diff_cli_args("scat-1", "scat-2"))

    assert rc == 0
    out = capsys.readouterr().out
    assert "scat-1" in out and "v0.1.0" in out
    assert "scat-2" in out and "v0.2.0" in out
    assert "No differences found." in out


@pytest.mark.parametrize("error", [LookupError("catalog missing"), RuntimeError("read failed")])
def test_diff_read_failure_returns_an_error_status(monkeypatch, capsys, error):
    from r4._cli import catalog as catalog_cli

    client = _FakeClient()

    def fail_read(catalog_id):
        raise error

    client.get_scientific_catalog = fail_read
    monkeypatch.setattr("r4.client.Client", lambda: client)

    rc = catalog_cli.cmd_catalog(_diff_cli_args("scat-1", "scat-2", "--json"))

    assert rc == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert str(error) in captured.err


_PATCH_NIL = {"description": None, "ontology": None, "licence": None, "contributors": None}


def test_patch_requires_a_field(fake_client, capsys):
    cli, _ = fake_client
    rc = cli.cmd_catalog(_args(catalog_command="patch", **_PATCH_NIL))
    assert rc == 1
    assert "Nothing to patch" in capsys.readouterr().out


def test_patch_sends_only_set_fields(fake_client):
    cli, client = fake_client
    rc = cli.cmd_catalog(_args(catalog_command="patch", **{**_PATCH_NIL, "licence": "MIT"}))
    assert rc == 0
    _, _, patch = client.calls[0]
    assert patch == {"licence": "MIT"}


def test_catalog_group_registered_in_dispatch() -> None:
    from r4.cli import _DISPATCH_MODULES, _PRE_REGISTER_COMMANDS, _PRE_REGISTER_MODULES

    assert "catalog" in _DISPATCH_MODULES
    assert "catalog" in _PRE_REGISTER_COMMANDS
    assert "catalog" in _PRE_REGISTER_MODULES


class _FakeClientV2(_FakeClient):
    def __init__(self):
        super().__init__()
        self.pinned = []

    def list_catalog_versions(self, *, project_id, name):
        self.calls.append(("versions", project_id, name))
        return {
            "versions": [
                {
                    "catalog_id": "scat-1",
                    "version": "0.1.0",
                    "status": "active",
                    "change_note": "first",
                    "provenance": {"pins": [{"ref": "1"}]},
                }
            ]
        }

    def add_catalog_pin(self, cid, *, kind, ref, note=""):
        self.calls.append(("pin", cid, kind, ref, note))
        return {"provenance": {"pins": [{"ref": ref}]}}

    def catalog_pins_by_ref(self, ref, *, project_id=None):
        self.calls.append(("pinned-by", ref, project_id))
        if ref == "pub-1":
            return {
                "ref": ref,
                "pins": [
                    {
                        "catalog_id": "scat-1",
                        "project_id": "proj-a",
                        "kind": "paper",
                        "note": "draft",
                    }
                ],
            }
        return {"ref": ref, "pins": []}


def test_versions_command(fake_client, monkeypatch, capsys):
    from r4._cli import catalog as cli_mod

    monkeypatch.setattr("r4.client.Client", lambda: _FakeClientV2())
    rc = cli_mod.cmd_catalog(_args(catalog_command="versions", name="mof-defects"))
    assert rc == 0
    out = capsys.readouterr().out
    assert "v0.1.0" in out and "pins=1" in out and "first" in out


def test_pin_command(monkeypatch):
    from r4._cli import catalog as cli_mod

    client = _FakeClientV2()
    monkeypatch.setattr("r4.client.Client", lambda: client)
    rc = cli_mod.cmd_catalog(_args(catalog_command="pin", kind="job", ref="5434", note="run"))
    assert rc == 0
    assert client.calls[0] == ("pin", "scat-1", "job", "5434", "run")


def test_pinned_by_command_resolves_join(monkeypatch, capsys):
    """D-45 join verb: prints the catalogs that pinned the ref, honest when empty."""
    from r4._cli import catalog as cli_mod

    client = _FakeClientV2()
    monkeypatch.setattr("r4.client.Client", lambda: client)
    rc = cli_mod.cmd_catalog(_args(catalog_command="pinned-by", ref="pub-1", project_id=None))
    assert rc == 0
    out = capsys.readouterr().out
    assert "scat-1" in out and "paper" in out
    assert client.calls[0] == ("pinned-by", "pub-1", None)

    rc = cli_mod.cmd_catalog(_args(catalog_command="pinned-by", ref="pub-x", project_id=None))
    assert rc == 0
    assert "No catalog pins" in capsys.readouterr().out


def test_pinned_by_human_output_identifies_owning_project(monkeypatch, capsys):
    from r4._cli import catalog as cli_mod

    client = _FakeClientV2()
    monkeypatch.setattr("r4.client.Client", lambda: client)
    rc = cli_mod.cmd_catalog(_args(catalog_command="pinned-by", ref="pub-1", project_id=None))

    assert rc == 0
    out = capsys.readouterr().out
    assert "scat-1" in out
    assert "project=proj-a" in out
    assert "kind=paper" in out
    assert "note=draft" in out


def test_redact_spelling_parsed(fake_client):
    cli_mod, client = fake_client
    from r4._cli.catalog import _redact_rules

    rules = _redact_rules(["contributors:drop", "provenance:hash"])
    assert rules == [
        {"target": "contributors", "action": "drop"},
        {"target": "provenance", "action": "hash"},
    ]


def test_redact_field_is_trimmed():
    from r4._cli.catalog import _redact_rules

    assert _redact_rules(["  contributors  :drop"]) == [
        {"target": "contributors", "action": "drop"}
    ]


@pytest.mark.parametrize("spelling", [":drop", "   :drop"])
def test_redact_blank_field_rejected(spelling):
    from r4._cli.catalog import _redact_rules

    with pytest.raises(ValueError, match="bad --redact spelling"):
        _redact_rules([spelling])


def test_redact_bad_spelling_named():
    from r4._cli.catalog import _redact_rules

    with pytest.raises(ValueError, match="bad --redact spelling"):
        _redact_rules(["contributors:vaporize"])


def test_create_passes_redaction_rules(monkeypatch):
    from r4._cli import catalog as cli_mod

    client = _FakeClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)
    rc = cli_mod.cmd_catalog(_args(catalog_command="create", redact=["raw:drop"]))
    assert rc == 0
    _, kw = client.calls[0]
    assert kw["redaction_rules"] == [{"field": "raw", "action": "drop"}]


def test_create_without_redaction_omits_rules(monkeypatch):
    from r4._cli import catalog as cli_mod

    client = _FakeClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)

    rc = cli_mod.cmd_catalog(_args(catalog_command="create", redact=[]))

    assert rc == 0
    _, kw = client.calls[0]
    assert kw["redaction_rules"] is None


# ── from-iteration: promote a staged loop candidate (D-39) ──────────────────


class _FakeRuntime:
    """Hermetic ResearchRuntime: only the loops and iterations staged here."""

    def __init__(self, loops, iterations):
        self.loops = loops
        self.iterations = iterations
        self.calls = []

    def get_loop(self, loop_id):
        from r4.errors import APIError

        self.calls.append(("get_loop", loop_id))
        loop = self.loops.get(loop_id)
        if loop is None:
            raise APIError(f"Loop {loop_id} not found", status_code=404)
        return loop

    def list_iterations(self, loop_id, limit=50):
        self.calls.append(("iterations", loop_id))
        return list(self.iterations.get(loop_id, []))


def _wire_runtime(monkeypatch, runtime):
    monkeypatch.setattr("r4.runtime.get_runtime", lambda **_kw: runtime)
    return runtime


def _iteration_state(number=2, candidate=None):
    from r4.runtime import IterationState

    summary = {} if candidate is None else {"catalog_candidate": candidate}
    return IterationState(
        iteration_id=f"it-{number}",
        loop_id="loop-1",
        iteration_number=number,
        phase="plan_iteration",
        summary=summary,
    )


def _candidate(graph_id="kg-77"):
    return {
        "status": "candidate",
        "written": False,
        "loop_id": "loop-1",
        "iteration": 2,
        "run_id": "run-9",
        "graph_id": graph_id,
        "finding_id": "find-1",
        "evidence_refs": ["team_run:run-9"],
    }


def _loop_state():
    from r4.runtime import LoopState

    return LoopState(
        loop_id="loop-1", project_id="proj-a", research_goal="goal", status="completed"
    )


def test_from_iteration_promotes_the_staged_candidate(monkeypatch, capsys):
    from r4._cli import catalog as catalog_cli

    runtime = _wire_runtime(
        monkeypatch,
        _FakeRuntime(
            {"loop-1": _loop_state()},
            {"loop-1": [_iteration_state(candidate=_candidate())]},
        ),
    )
    client = _FakeClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)

    rc = catalog_cli.cmd_catalog(
        _args(catalog_command="from-iteration", loop_id="loop-1", iteration=2)
    )

    assert rc == 0
    verb, kw = client.calls[0]
    assert verb == "create"
    assert kw == {
        "project_id": "proj-a",  # the loop's project, not a CLI flag
        "name": "mof-defects",
        "version": "0.1.0",
        "member_graph_ids": ["kg-77"],  # exactly the candidate's graph
        "provenance": {"research_loop": _candidate()},
        "change_note": "",
        "redaction_rules": None,
    }
    assert runtime.calls == [("get_loop", "loop-1"), ("iterations", "loop-1")]
    assert client.calls[1:] == [
        (
            "pin",
            "scat-1",
            "finding",
            "find-1",
            "Promoted from research loop loop-1, iteration 2",
        ),
        (
            "pin",
            "scat-1",
            "job",
            "run-9",
            "Promoted from research loop loop-1, iteration 2",
        ),
    ]
    assert "scat-1" in capsys.readouterr().out


def test_from_iteration_accepts_additional_graph_members(monkeypatch):
    from r4._cli import catalog as catalog_cli

    candidate = _candidate(graph_id="kg-77")
    _wire_runtime(
        monkeypatch,
        _FakeRuntime(
            {"loop-1": _loop_state()},
            {"loop-1": [_iteration_state(candidate=candidate)]},
        ),
    )
    client = _FakeClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)
    args = _from_iteration_cli_args(
        "--graph",
        "kg-78",
        "--graph",
        "kg-79",
    )

    assert args.graphs == ["kg-78", "kg-79"]
    rc = catalog_cli.cmd_catalog(args)

    assert rc == 0
    assert client.calls[0][0] == "create"
    assert client.calls[0][1]["member_graph_ids"] == ["kg-77", "kg-78", "kg-79"]


def test_from_iteration_forwards_registry_member_options(monkeypatch):
    from r4._cli import catalog as catalog_cli

    candidate = _candidate()
    _wire_runtime(
        monkeypatch,
        _FakeRuntime(
            {"loop-1": _loop_state()},
            {"loop-1": [_iteration_state(candidate=candidate)]},
        ),
    )
    client = _FakeClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)
    args = _from_iteration_cli_args(
        "--skill",
        "skill-1",
        "--skill",
        "skill-2",
        "--mcp",
        "mcp-1",
        "--mcp",
        "mcp-2",
        "--embed",
        "embed-1",
        "--embed",
        "embed-2",
    )

    rc = catalog_cli.cmd_catalog(args)

    assert rc == 0
    assert client.calls == [
        (
            "create",
            {
                "project_id": "proj-a",
                "name": "mof-defects",
                "version": "0.1.0",
                "member_graph_ids": ["kg-77"],
                "skill_ids": ["skill-1", "skill-2"],
                "mcp_server_ids": ["mcp-1", "mcp-2"],
                "embedding_model_ids": ["embed-1", "embed-2"],
                "provenance": {"research_loop": candidate},
                "change_note": "",
                "redaction_rules": None,
            },
        ),
        (
            "pin",
            "scat-1",
            "finding",
            "find-1",
            "Promoted from research loop loop-1, iteration 2",
        ),
        (
            "pin",
            "scat-1",
            "job",
            "run-9",
            "Promoted from research loop loop-1, iteration 2",
        ),
    ]


def test_from_iteration_forwards_catalog_metadata(monkeypatch):
    from r4._cli import catalog as catalog_cli

    candidate = _candidate()
    _wire_runtime(
        monkeypatch,
        _FakeRuntime(
            {"loop-1": _loop_state()},
            {"loop-1": [_iteration_state(candidate=candidate)]},
        ),
    )
    client = _FakeClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)
    args = _from_iteration_cli_args(
        "--description",
        "Defect candidates from round 2",
        "--ontology",
        "mof-defect-ontology",
        "--contributor",
        "researcher-a",
        "--contributor",
        "researcher-b",
        "--licence",
        "CC-BY-4.0",
    )

    rc = catalog_cli.cmd_catalog(args)

    assert rc == 0
    assert client.calls == [
        (
            "create",
            {
                "project_id": "proj-a",
                "name": "mof-defects",
                "version": "0.1.0",
                "description": "Defect candidates from round 2",
                "ontology": "mof-defect-ontology",
                "member_graph_ids": ["kg-77"],
                "contributors": ["researcher-a", "researcher-b"],
                "licence": "CC-BY-4.0",
                "provenance": {"research_loop": candidate},
                "change_note": "",
                "redaction_rules": None,
            },
        ),
        (
            "pin",
            "scat-1",
            "finding",
            "find-1",
            "Promoted from research loop loop-1, iteration 2",
        ),
        (
            "pin",
            "scat-1",
            "job",
            "run-9",
            "Promoted from research loop loop-1, iteration 2",
        ),
    ]


def test_from_iteration_preserves_the_candidate_run_id(monkeypatch):
    from r4._cli import catalog as catalog_cli

    candidate = {**_candidate(), "run_id": "run-1"}
    _wire_runtime(
        monkeypatch,
        _FakeRuntime(
            {"loop-1": _loop_state()},
            {"loop-1": [_iteration_state(candidate=candidate)]},
        ),
    )
    client = _FakeClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)

    rc = catalog_cli.cmd_catalog(
        _args(catalog_command="from-iteration", loop_id="loop-1", iteration=2)
    )

    assert rc == 0
    provenance = client.calls[0][1]["provenance"]["research_loop"]
    assert provenance["run_id"] == "run-1"
    assert provenance["loop_id"] == "loop-1"
    assert provenance["iteration"] == 2


def test_from_iteration_records_loop_coordinates_in_provenance(monkeypatch):
    from r4._cli import catalog as catalog_cli

    candidate = _candidate()
    candidate.pop("loop_id")
    candidate.pop("iteration")
    _wire_runtime(
        monkeypatch,
        _FakeRuntime(
            {"loop-1": _loop_state()},
            {"loop-1": [_iteration_state(candidate=candidate)]},
        ),
    )
    client = _FakeClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)

    rc = catalog_cli.cmd_catalog(
        _args(catalog_command="from-iteration", loop_id="loop-1", iteration=2)
    )

    assert rc == 0
    assert client.calls[0][1]["provenance"] == {
        "research_loop": {
            **candidate,
            "loop_id": "loop-1",
            "iteration": 2,
        }
    }


def test_from_iteration_pins_the_staged_run(monkeypatch):
    from r4._cli import catalog as catalog_cli

    candidate = {**_candidate(), "run_id": "run-9"}
    _wire_runtime(
        monkeypatch,
        _FakeRuntime(
            {"loop-1": _loop_state()},
            {"loop-1": [_iteration_state(candidate=candidate)]},
        ),
    )
    client = _FakeClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)

    rc = catalog_cli.cmd_catalog(
        _args(catalog_command="from-iteration", loop_id="loop-1", iteration=2)
    )

    assert rc == 0
    assert client.calls[0][1]["provenance"]["research_loop"]["run_id"] == "run-9"
    assert [{"kind": call[2], "ref": call[3]} for call in client.calls if call[0] == "pin"] == [
        {"kind": "finding", "ref": "find-1"},
        {"kind": "job", "ref": "run-9"},
    ]


def test_from_iteration_without_run_id_does_not_add_a_job_pin(monkeypatch):
    from r4._cli import catalog as catalog_cli

    candidate = _candidate()
    candidate.pop("run_id")
    _wire_runtime(
        monkeypatch,
        _FakeRuntime(
            {"loop-1": _loop_state()},
            {"loop-1": [_iteration_state(candidate=candidate)]},
        ),
    )
    client = _FakeClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)

    rc = catalog_cli.cmd_catalog(
        _args(catalog_command="from-iteration", loop_id="loop-1", iteration=2)
    )

    assert rc == 0
    assert [call[2] for call in client.calls if call[0] == "pin"] == ["finding"]


def test_from_iteration_promotes_real_candidate_with_staged_graph(monkeypatch):
    from r4_contracts.loop_plan import catalog_candidate

    from r4._cli import catalog as catalog_cli

    candidate = catalog_candidate(
        loop_id="loop-1",
        iteration=2,
        goal="g",
        run_id="run-1",
        winner={"hypothesis": "h"},
        finding={"graph_id": "kg-staged", "proposal_id": "prop-1"},
    )
    _wire_runtime(
        monkeypatch,
        _FakeRuntime(
            {"loop-1": _loop_state()},
            {"loop-1": [_iteration_state(candidate=candidate)]},
        ),
    )
    client = _FakeClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)

    rc = catalog_cli.cmd_catalog(
        _args(catalog_command="from-iteration", loop_id="loop-1", iteration=2)
    )

    assert rc == 0
    assert client.calls[0][0] == "create"
    assert client.calls[0][1]["member_graph_ids"] == ["kg-staged"]
    assert client.calls[0][1]["provenance"] == {"research_loop": candidate}


def test_from_iteration_refuses_real_candidate_without_staged_graph(monkeypatch, capsys):
    from r4_contracts.loop_plan import catalog_candidate

    from r4._cli import catalog as catalog_cli

    candidate = catalog_candidate(
        loop_id="loop-1",
        iteration=2,
        goal="g",
        run_id="run-1",
        winner={"hypothesis": "h"},
        finding={"proposal_id": "prop-1"},
    )
    _wire_runtime(
        monkeypatch,
        _FakeRuntime(
            {"loop-1": _loop_state()},
            {"loop-1": [_iteration_state(candidate=candidate)]},
        ),
    )
    client = _FakeClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)

    rc = catalog_cli.cmd_catalog(
        _args(catalog_command="from-iteration", loop_id="loop-1", iteration=2)
    )

    assert rc == 1
    assert client.calls == []
    assert "staged no catalog candidate" in capsys.readouterr().out


def test_from_iteration_without_a_finding_creates_without_pinning(monkeypatch, capsys):
    from r4._cli import catalog as catalog_cli

    candidate = _candidate()
    candidate.pop("finding_id")
    _wire_runtime(
        monkeypatch,
        _FakeRuntime(
            {"loop-1": _loop_state()},
            {"loop-1": [_iteration_state(candidate=candidate)]},
        ),
    )
    client = _FakeClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)

    rc = catalog_cli.cmd_catalog(
        _args(catalog_command="from-iteration", loop_id="loop-1", iteration=2)
    )

    assert rc == 0
    assert [call[0] for call in client.calls] == ["create", "pin"]
    assert client.calls[1][2:4] == ("job", "run-9")
    assert "scat-1" in capsys.readouterr().out


@pytest.mark.parametrize(
    ("argv", "expected"),
    [
        ([], None),
        (
            ["--redact", "contributors:drop", "--redact", "provenance:hash"],
            [
                {"target": "contributors", "action": "drop"},
                {"target": "provenance", "action": "hash"},
            ],
        ),
    ],
    ids=["no-option", "repeated-options"],
)
def test_from_iteration_forwards_parsed_redaction_rules(monkeypatch, argv, expected):
    from r4._cli import catalog as catalog_cli

    runtime = _wire_runtime(
        monkeypatch,
        _FakeRuntime(
            {"loop-1": _loop_state()},
            {"loop-1": [_iteration_state(candidate=_candidate())]},
        ),
    )
    client = _FakeClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)

    args = _from_iteration_cli_args(*argv)
    assert catalog_cli.cmd_catalog(args) == 0

    assert client.calls[0] == (
        "create",
        {
            "project_id": "proj-a",
            "name": "mof-defects",
            "version": "0.1.0",
            "member_graph_ids": ["kg-77"],
            "provenance": {"research_loop": _candidate()},
            "change_note": "",
            "redaction_rules": expected,
        },
    )
    assert runtime.calls == [("get_loop", "loop-1"), ("iterations", "loop-1")]


def test_from_iteration_forwards_redaction_rules(monkeypatch):
    from r4._cli import catalog as catalog_cli

    candidate = _candidate()
    _wire_runtime(
        monkeypatch,
        _FakeRuntime(
            {"loop-1": _loop_state()},
            {"loop-1": [_iteration_state(candidate=candidate)]},
        ),
    )
    client = _FakeClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)

    rc = catalog_cli.cmd_catalog(_from_iteration_cli_args("--redact", "raw:drop"))

    assert rc == 0
    payload = client.calls[0][1]
    assert payload["redaction_rules"] == [{"target": "raw", "action": "drop"}]
    assert payload["member_graph_ids"] == ["kg-77"]
    assert payload["provenance"] == {
        "research_loop": {
            **candidate,
            "loop_id": "loop-1",
            "iteration": 2,
        }
    }
    assert client.calls[1:] == [
        (
            "pin",
            "scat-1",
            "finding",
            "find-1",
            "Promoted from research loop loop-1, iteration 2",
        ),
        (
            "pin",
            "scat-1",
            "job",
            "run-9",
            "Promoted from research loop loop-1, iteration 2",
        ),
    ]


def test_from_iteration_rejects_invalid_redaction_before_creation(monkeypatch, capsys):
    from r4._cli import catalog as catalog_cli

    client = _FakeClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)
    monkeypatch.setattr(
        "r4.runtime.get_runtime",
        lambda **_kw: pytest.fail("invalid redaction must fail before runtime lookup"),
    )

    args = _from_iteration_cli_args("--redact", "contributors:vaporize")
    with pytest.raises(ValueError, match="bad --redact spelling"):
        catalog_cli.cmd_catalog(args)

    assert client.calls == []
    assert capsys.readouterr().out == ""


def test_from_iteration_reports_a_created_catalog_when_pinning_fails(monkeypatch, capsys):
    from r4._cli import catalog as catalog_cli

    _wire_runtime(
        monkeypatch,
        _FakeRuntime(
            {"loop-1": _loop_state()},
            {"loop-1": [_iteration_state(candidate=_candidate())]},
        ),
    )
    client = _FakeClient()
    client.pin_error = RuntimeError("pin service unavailable")
    monkeypatch.setattr("r4.client.Client", lambda: client)

    rc = catalog_cli.cmd_catalog(
        _args(catalog_command="from-iteration", loop_id="loop-1", iteration=2)
    )

    assert rc == 1
    assert [call[0] for call in client.calls] == ["create", "pin", "pin"]
    message = capsys.readouterr().out
    assert "catalog scat-1 was created" in message
    assert "finding pin failed" in message
    assert "job pin failed" in message
    assert "pin service unavailable" in message


def test_from_iteration_attempts_job_pin_after_finding_pin_failure(monkeypatch, capsys):
    from r4._cli import catalog as catalog_cli

    _wire_runtime(
        monkeypatch,
        _FakeRuntime(
            {"loop-1": _loop_state()},
            {"loop-1": [_iteration_state(candidate=_candidate())]},
        ),
    )
    client = _FakeClient()

    def fail_finding_pin(cid, *, kind, ref, note=""):
        client.calls.append(("pin", cid, kind, ref, note))
        if kind == "finding":
            raise RuntimeError("finding pin unavailable")

    monkeypatch.setattr(client, "add_catalog_pin", fail_finding_pin)
    monkeypatch.setattr("r4.client.Client", lambda: client)

    rc = catalog_cli.cmd_catalog(
        _args(catalog_command="from-iteration", loop_id="loop-1", iteration=2)
    )

    assert rc == 1
    assert [call[0] for call in client.calls] == ["create", "pin", "pin"]
    assert client.calls[1][1:4] == ("scat-1", "finding", "find-1")
    assert client.calls[2][1:4] == ("scat-1", "job", "run-9")
    message = capsys.readouterr().out
    assert "catalog scat-1 was created" in message
    assert "finding pin failed" in message
    assert "finding pin unavailable" in message


def test_from_iteration_names_a_missing_loop(monkeypatch, capsys):
    from r4._cli import catalog as catalog_cli

    _wire_runtime(monkeypatch, _FakeRuntime({}, {}))
    client = _FakeClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)

    rc = catalog_cli.cmd_catalog(
        _args(catalog_command="from-iteration", loop_id="loop-x", iteration=2)
    )

    assert rc == 1
    assert client.calls == []
    assert "no research loop 'loop-x'" in capsys.readouterr().out.lower()


def test_from_iteration_names_a_missing_iteration(monkeypatch, capsys):
    from r4._cli import catalog as catalog_cli

    _wire_runtime(
        monkeypatch, _FakeRuntime({"loop-1": _loop_state()}, {"loop-1": [_iteration_state()]})
    )
    client = _FakeClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)

    rc = catalog_cli.cmd_catalog(
        _args(catalog_command="from-iteration", loop_id="loop-1", iteration=5)
    )

    assert rc == 1
    assert client.calls == []
    assert "no iteration 5" in capsys.readouterr().out.lower()


def test_from_iteration_refuses_an_iteration_without_a_candidate(monkeypatch, capsys):
    from r4._cli import catalog as catalog_cli

    _wire_runtime(
        monkeypatch,
        _FakeRuntime(
            {"loop-1": _loop_state()},
            {"loop-1": [_iteration_state(candidate=None)]},
        ),
    )
    client = _FakeClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)

    rc = catalog_cli.cmd_catalog(
        _args(catalog_command="from-iteration", loop_id="loop-1", iteration=2)
    )

    assert rc == 1
    assert client.calls == []
    assert "staged no catalog candidate" in capsys.readouterr().out.lower()


def test_from_iteration_parser_accepts_the_documented_options():
    """The argparse path binds loop/iteration/name plus the optional flags."""
    from argparse import ArgumentParser

    from r4._cli.catalog import CatalogCommand

    parser = ArgumentParser()
    CatalogCommand().register(parser.add_subparsers())
    args = parser.parse_args(
        [
            "catalog",
            "from-iteration",
            "loop-1",
            "2",
            "mof-defects",
            "--version",
            "0.2.0",
            "--runtime",
            "local",
            "--change-note",
            "from round 2",
            "--json",
        ]
    )
    assert (args.catalog_command, args.loop_id, args.iteration, args.name) == (
        "from-iteration",
        "loop-1",
        2,
        "mof-defects",
    )
    assert (args.version, args.runtime, args.change_note, args.as_json) == (
        "0.2.0",
        "local",
        "from round 2",
        True,
    )


def test_access_json_read_emits_access_and_preserves_client_arguments(capsys):
    from r4._cli.catalog import _access

    client = _FakeClient()
    args = _access_cli_args("scat-1", "--json")

    assert _access(client, args) == 0
    assert json.loads(capsys.readouterr().out) == {
        "catalog_id": "scat-1",
        "project_id": "proj-a",
        "access": ["project:ops"],
    }
    assert client.calls == [("get_access", "scat-1")]


def test_access_json_update_emits_access_and_preserves_client_arguments(capsys):
    from r4._cli.catalog import _access

    client = _FakeClient()
    args = _access_cli_args("scat-1", "--set", "project:ops", "--json")

    assert _access(client, args) == 0
    assert json.loads(capsys.readouterr().out) == {
        "catalog_id": "scat-1",
        "project_id": "proj-a",
        "access": ["project:ops"],
    }
    assert client.calls == [("set_access", "scat-1", ["project:ops"])]
