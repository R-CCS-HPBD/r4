"""D2 wave — sweep template rendering tests (no cluster submission)."""

from __future__ import annotations

import hashlib
import json
import os
from dataclasses import replace
from pathlib import Path

import pytest

from r4.sweep_templates import (
    RenderedJob,
    SweepTemplate,
    expand_grid,
    list_templates,
    load_template,
    render_plan,
    write_bundle,
)


class TestTemplateLoading:
    def test_builtin_pack_has_both_templates(self):
        names = {t.name for t in list_templates()}
        assert {"llm-bench", "generic-mpi"} <= names

    def test_llm_bench_fields(self):
        t = load_template("llm-bench")
        # no site partition baked in: the cluster default applies unless set
        assert t.defaults["partition"] == ""
        assert "model" in t.required_params()
        assert set(["model", "suite", "max_tokens", "gateway"]) == set(t.all_param_names())

    def test_generic_mpi_required_params(self):
        t = load_template("generic-mpi")
        assert set(t.required_params()) == {"ntasks", "cmd"}

    def test_templates_json_lists_template_metadata(self, capsys):
        from argparse import Namespace

        from r4._cli.sweep import _templates

        assert _templates(Namespace(as_json=True)) == 0
        rows = json.loads(capsys.readouterr().out)
        templates = sorted(list_templates(), key=lambda template: template.name)
        expected = [
            {
                "name": template.name,
                "description": template.description,
                "params": template.all_param_names(),
                "defaults": template.defaults,
                "required_params": sorted(template.required_params()),
            }
            for template in templates
        ]
        assert rows == expected

        assert _templates(Namespace(as_json=False)) == 0
        human = capsys.readouterr().out
        assert all(f"  {template.name}" in human for template in templates)
        assert "params:" in human
        assert not human.lstrip().startswith("[")

    def test_show_json_includes_script_and_parameter_specs(self, tmp_path, capsys):
        from argparse import ArgumentParser

        from r4._cli.sweep import SweepCommand

        parser = ArgumentParser()
        command = SweepCommand()
        command.register(parser.add_subparsers())
        args = parser.parse_args(["sweep", "show", "llm-bench", "--json"])

        assert command.handle(args) == 0

        payload = json.loads(capsys.readouterr().out)
        expected = load_template("llm-bench")
        assert payload["name"] == expected.name
        assert payload["description"] == expected.description
        assert payload["defaults"] == expected.defaults
        assert payload["params"] == expected.params
        assert payload["script"] == expected.script
        assert payload["script"].strip()
        assert list(tmp_path.iterdir()) == []

    def test_show_human_includes_parameter_declarations_and_script(self, capsys):
        from argparse import Namespace

        from r4._cli.sweep import _show

        assert _show(Namespace(template="llm-bench", json=False)) == 0

        output = capsys.readouterr().out
        template = load_template("llm-bench")
        assert template.name in output
        for name, declaration in template.params.items():
            assert name in output
            assert json.dumps(declaration, sort_keys=True) in output
        assert template.script in output

    def test_show_unknown_template_uses_clean_cli_error(self, capsys):
        from argparse import Namespace

        from r4._cli.sweep import _show

        with pytest.raises(SystemExit) as exc_info:
            _show(Namespace(template="not-installed", json=True))

        assert exc_info.value.code == 1
        captured = capsys.readouterr()
        assert captured.out == ""
        assert "sweep.template_not_found" in captured.err
        assert "template not found: not-installed" in captured.err
        assert "Traceback" not in captured.err

    def test_missing_template_raises(self):
        with pytest.raises(FileNotFoundError):
            load_template("does-not-exist")

    @pytest.mark.parametrize(
        "name",
        [
            "/absolute/llm-bench",
            r"C:\absolute\llm-bench",
            "C:llm-bench",
            "nested/llm-bench",
            r"nested\llm-bench",
            ".",
            "..",
            "./llm-bench",
            "../llm-bench",
            r".\llm-bench",
            r"..\llm-bench",
        ],
    )
    def test_rejects_path_shaped_names_before_opening(self, name, monkeypatch):
        def fail_read_text(*args, **kwargs):
            raise AssertionError("path-shaped template name reached file loading")

        monkeypatch.setattr(Path, "exists", lambda self: True)
        monkeypatch.setattr(Path, "read_text", fail_read_text)

        with pytest.raises(ValueError, match="template name"):
            load_template(name)

    def test_from_dict_rejects_no_script(self):
        with pytest.raises(ValueError, match="script"):
            SweepTemplate.from_dict({"name": "x", "script": "  "})


def test_expand_grid_rejects_oversized_product_before_materializing(monkeypatch):
    from r4 import sweep_templates

    def unexpected_materialization(_grid):
        raise AssertionError("oversized grid reached the Cartesian materializer")

    monkeypatch.setattr(sweep_templates, "_cartesian_combos", unexpected_materialization)

    with pytest.raises(ValueError) as exc_info:
        expand_grid(grid={"a": list(range(20)), "b": list(range(20))}, max_jobs=16)

    assert str(exc_info.value) == "sweep too large: 400 combos > max_jobs=16"


def test_expand_grid_deduplicates_repeated_axis_values():
    combos = expand_grid(
        grid={"x": [2, 1, 2, 1], "y": ["b", "a", "b"]},
        max_jobs=4,
    )

    assert combos == [
        {"x": 2, "y": "b"},
        {"x": 2, "y": "a"},
        {"x": 1, "y": "b"},
        {"x": 1, "y": "a"},
    ]

    repeated = expand_grid(grid={"x": [1, 1, 2], "y": ["a", "a"]}, max_jobs=2)
    assert repeated == [{"x": 1, "y": "a"}, {"x": 2, "y": "a"}]
    with pytest.raises(ValueError, match="sweep too large: 2 combos > max_jobs=1"):
        expand_grid(grid={"x": [1, 1, 2], "y": ["a", "a"]}, max_jobs=1)

    template = SweepTemplate(
        name="dedup",
        params={"x": {"required": True}, "y": {"required": True}},
        script="echo {{x}} {{y}}",
    )
    plan = render_plan(template, repeated)
    assert [job.job_name for job in plan] == ["r4sweep-dedup-001", "r4sweep-dedup-002"]
    assert [job.script for job in plan] == ["echo 1 a", "echo 2 a"]


class TestExpandGrid:
    def test_cartesian_grid_expansion(self):
        combos = expand_grid(grid={"a": [1, 2], "b": ["x", "y"]})
        assert combos == [
            {"a": 1, "b": "x"},
            {"a": 1, "b": "y"},
            {"a": 2, "b": "x"},
            {"a": 2, "b": "y"},
        ]

    def test_explicit_combos_passed_through(self):
        combos = expand_grid(combos=[{"a": 1}])
        assert combos == [{"a": 1}]

    @pytest.mark.parametrize(
        "values, type_name",
        [
            ("ab", "str"),
            ({"x": 1}, "dict"),
            (("a", "b"), "tuple"),
            ({"a", "b"}, "set"),
            (1, "int"),
            (None, "NoneType"),
        ],
        ids=["string", "mapping", "tuple", "set", "integer", "none"],
    )
    def test_rejects_non_list_grid_axes(self, values, type_name):
        with pytest.raises(ValueError) as exc_info:
            expand_grid(grid={"model": values})

        assert str(exc_info.value) == (f"grid parameter 'model' must be a list, got {type_name}")

    @pytest.mark.parametrize(
        "combo, type_name",
        [
            (None, "NoneType"),
            ("model=m1", "str"),
            (["model", "m1"], "list"),
            (1, "int"),
        ],
        ids=["none", "string", "list", "integer"],
    )
    def test_rejects_non_mapping_explicit_combos(self, combo, type_name):
        with pytest.raises(ValueError) as exc_info:
            expand_grid(combos=[{"model": "m1"}, combo])

        assert str(exc_info.value) == f"combos entry 1 must be a mapping, got {type_name}"

    def test_max_jobs_enforced(self):
        with pytest.raises(ValueError, match="max_jobs"):
            expand_grid(grid={"a": list(range(300))}, max_jobs=16)

    def test_empty_grid_rejected(self):
        with pytest.raises(ValueError):
            expand_grid(grid=None, combos=None)


class TestComboArgument:
    @pytest.mark.parametrize(
        ("entry", "rendered"),
        [
            (None, "null"),
            (1, "1"),
            ("model=m1", '"model=m1"'),
            ([{"model": "m1"}], '[{"model": "m1"}]'),
        ],
    )
    def test_rejects_non_object_entries(self, entry, rendered):
        from r4._cli.sweep import _parse_combo_arg

        raw = json.dumps({"combos": [{"model": "m1"}, entry]})
        with pytest.raises(ValueError) as exc_info:
            _parse_combo_arg(raw)

        assert str(exc_info.value) == f"--combos entry 1 must be a JSON object, got {rendered}"

    def test_preserves_valid_explicit_combinations(self):
        from r4._cli.sweep import _parse_combo_arg

        combos = [{"model": "m1"}, {"model": "m2", "suite": "unit_test"}]
        assert _parse_combo_arg(json.dumps({"combos": combos})) == combos


class TestRenderPlan:
    def test_render_substitutes_params_and_records_job_names(self, tmp_path):
        t = load_template("llm-bench")
        combos = [{"model": "m1", "suite": "unit_test"}, {"model": "m2", "suite": "japanese"}]
        plan = render_plan(t, combos)

        assert [j.job_name for j in plan] == [
            "r4sweep-llm-bench-001",
            "r4sweep-llm-bench-002",
        ]
        assert '--models "m1"' in plan[0].script
        assert '--categories "unit_test"' in plan[0].script
        assert '--categories "japanese"' in plan[1].script
        # defaults from template merged into script
        assert "--time=02:00:00" in plan[0].script

    def test_unset_partition_drops_the_sbatch_line(self):
        t = load_template("llm-bench")
        plan = render_plan(t, [{"model": "m1"}])
        assert "--partition" not in plan[0].script
        assert "#SBATCH --time=02:00:00" in plan[0].script

    def test_combo_overrides_defaults(self):
        t = load_template("llm-bench")
        plan = render_plan(t, [{"model": "m1", "suite": "s", "partition": "gpu-a"}])
        assert "#SBATCH --partition=gpu-a\n" in plan[0].script

    def test_only_empty_sbatch_options_are_dropped(self):
        t = SweepTemplate(
            name="opts",
            params={"a": {"default": ""}, "b": {"default": "x"}},
            script="#SBATCH --account={{a}}\n#SBATCH --qos={{b}}\necho {{a}}done\n",
        )
        script = render_plan(t, [{}])[0].script
        assert script == "#SBATCH --qos=x\necho done\n"

    def test_placeholder_values_are_not_recursively_expanded(self):
        t = SweepTemplate(
            name="literal-values",
            params={"first": {"required": True}, "second": {"required": True}},
            script="first={{first}}\nsecond={{second}}\n",
        )
        job = render_plan(t, [{"first": "{{second}}", "second": "{{first}}"}])[0]
        assert job.script == "first={{second}}\nsecond={{first}}\n"

    def test_bench_requires_r4_src_instead_of_a_home_default(self):
        script = load_template("llm-bench").script
        assert "${R4_SRC:?" in script
        assert "ai4s-platform" not in script

    def test_missing_required_param_rejected(self):
        t = load_template("llm-bench")
        with pytest.raises(ValueError, match="model"):
            render_plan(t, [{"suite": "unit_test"}])

    def test_unresolved_placeholder_rejected(self):
        t = SweepTemplate(
            name="bad",
            params={"known": {"default": "ok"}},
            script="echo {{known}} {{unknown}}",
        )
        with pytest.raises(ValueError, match="unresolved"):
            render_plan(t, [{"known": "k"}])

    @pytest.mark.parametrize(
        "prefix",
        ["/absolute", "../escape", "nested/escape", r"nested\escape", r"C:\escape"],
        ids=["absolute", "parent", "slash", "backslash", "windows-absolute"],
    )
    def test_path_shaped_job_name_prefix_rejected(self, prefix):
        t = load_template("llm-bench")

        with pytest.raises(ValueError, match="job_name_prefix"):
            render_plan(t, [{"model": "m1"}], job_name_prefix=prefix)

    def test_write_bundle_creates_scripts_and_manifest(self, tmp_path):
        t = load_template("llm-bench")
        plan = render_plan(t, [{"model": "m1", "suite": "s"}])
        out = write_bundle(plan, tmp_path / "bundle")

        script = (out["jobs_dir"] / "r4sweep-llm-bench-001.sbatch").read_text()
        assert '--models "m1"' in script

        manifest = json.loads((out["manifest"]).read_text())
        assert set(manifest) == {"jobs"}
        assert manifest["jobs"][0]["job_name"] == "r4sweep-llm-bench-001"
        assert manifest["jobs"][0]["params"]["model"] == "m1"

    def test_write_bundle_records_optional_render_metadata(self, tmp_path):
        plan = render_plan(load_template("llm-bench"), [{"model": "m1"}])
        metadata = {
            "mode": "sample",
            "seed": 23,
            "sample": 1,
            "max_jobs": 8,
            "grid": {"model": ["m1", "m2"]},
        }

        out = write_bundle(plan, tmp_path / "bundle", metadata=metadata)

        manifest = json.loads(out["manifest"].read_text(encoding="utf-8"))
        assert manifest["render"] == metadata
        assert manifest["jobs"][0]["params"] == plan[0].combo

    def test_write_bundle_removes_only_stale_scripts_from_previous_manifest(self, tmp_path):
        template = load_template("llm-bench")
        bundle = tmp_path / "bundle"
        larger_plan = render_plan(template, [{"model": "m1"}, {"model": "m2"}, {"model": "m3"}])
        write_bundle(larger_plan, bundle)

        unrelated_script = bundle / "jobs" / "unrelated.sbatch"
        unrelated_script.write_text("echo keep", encoding="utf-8")
        unrelated_text = bundle / "jobs" / "notes.txt"
        unrelated_text.write_text("keep", encoding="utf-8")

        smaller_plan = render_plan(template, [{"model": "replacement"}])
        write_bundle(smaller_plan, bundle)

        assert json.loads((bundle / "manifest.json").read_text(encoding="utf-8")) == {
            "jobs": [
                {
                    "index": 0,
                    "job_name": "r4sweep-llm-bench-001",
                    "params": smaller_plan[0].combo,
                    "script": "r4sweep-llm-bench-001.sbatch",
                    "sha256": hashlib.sha256(smaller_plan[0].script.encode("utf-8")).hexdigest(),
                }
            ]
        }
        assert {path.name for path in (bundle / "jobs").iterdir()} == {
            "r4sweep-llm-bench-001.sbatch",
            "unrelated.sbatch",
            "notes.txt",
        }
        current_script = bundle / "jobs" / "r4sweep-llm-bench-001.sbatch"
        assert '--models "replacement"' in current_script.read_text(encoding="utf-8")
        assert unrelated_script.read_text(encoding="utf-8") == "echo keep"
        assert unrelated_text.read_text(encoding="utf-8") == "keep"

    @pytest.mark.parametrize(
        "job_name",
        ["../escape", "nested/escape", r"nested\escape", r"C:\escape"],
        ids=["parent", "slash", "backslash", "windows-absolute"],
    )
    def test_write_bundle_rejects_path_shaped_job_names(self, tmp_path, job_name):
        job = RenderedJob(index=0, combo={}, script="echo safe", job_name=job_name)

        with pytest.raises(ValueError, match="job_name"):
            write_bundle([job], tmp_path / "bundle")

        assert not (tmp_path / "bundle").exists()

    def test_write_bundle_rejects_absolute_job_name(self, tmp_path):
        job = RenderedJob(
            index=0,
            combo={},
            script="echo safe",
            job_name=str(tmp_path / "absolute"),
        )

        with pytest.raises(ValueError, match="job_name"):
            write_bundle([job], tmp_path / "bundle")

        assert not (tmp_path / "bundle").exists()
        assert not (tmp_path / "absolute.sbatch").exists()

    def test_write_bundle_rejects_escape_before_writing_any_scripts(self, tmp_path):
        plan = [
            RenderedJob(index=0, combo={}, script="echo safe", job_name="safe-job"),
            RenderedJob(
                index=1,
                combo={},
                script="echo escape",
                job_name="../../escape-llm-bench-001",
            ),
        ]

        with pytest.raises(ValueError, match="job_name"):
            write_bundle(plan, tmp_path / "bundle")

        assert not (tmp_path / "bundle").exists()
        assert not (tmp_path / "escape-llm-bench-001.sbatch").exists()

    def test_write_bundle_rejects_symlinked_jobs_directory(self, tmp_path):
        bundle = tmp_path / "bundle"
        outside = tmp_path / "outside"
        bundle.mkdir()
        outside.mkdir()
        (outside / "keep.txt").write_text("unchanged", encoding="utf-8")
        (bundle / "jobs").symlink_to(outside, target_is_directory=True)
        job = RenderedJob(index=0, combo={}, script="new script", job_name="job-one")

        with pytest.raises(ValueError, match="jobs destination.*symbolic link"):
            write_bundle([job], bundle)

        assert (outside / "keep.txt").read_text(encoding="utf-8") == "unchanged"
        assert not (outside / "job-one.sbatch").exists()
        assert not (bundle / "manifest.json").exists()

    def test_write_bundle_rejects_script_symlink_before_writing_any_content(self, tmp_path):
        bundle = tmp_path / "bundle"
        jobs_dir = bundle / "jobs"
        outside = tmp_path / "outside.sbatch"
        jobs_dir.mkdir(parents=True)
        outside.write_text("outside original", encoding="utf-8")
        first_script = jobs_dir / "job-one.sbatch"
        first_script.write_text("first original", encoding="utf-8")
        (jobs_dir / "job-two.sbatch").symlink_to(outside)
        plan = [
            RenderedJob(index=0, combo={}, script="first replacement", job_name="job-one"),
            RenderedJob(index=1, combo={}, script="second replacement", job_name="job-two"),
        ]

        with pytest.raises(ValueError, match="script destination.*symbolic link"):
            write_bundle(plan, bundle)

        assert outside.read_text(encoding="utf-8") == "outside original"
        assert first_script.read_text(encoding="utf-8") == "first original"
        assert not (bundle / "manifest.json").exists()

    def test_write_bundle_rejects_manifest_symlink_before_writing_any_content(self, tmp_path):
        bundle = tmp_path / "bundle"
        jobs_dir = bundle / "jobs"
        outside = tmp_path / "outside.json"
        jobs_dir.mkdir(parents=True)
        outside.write_text("outside original", encoding="utf-8")
        script = jobs_dir / "job-one.sbatch"
        script.write_text("script original", encoding="utf-8")
        (bundle / "manifest.json").symlink_to(outside)
        job = RenderedJob(index=0, combo={}, script="script replacement", job_name="job-one")

        with pytest.raises(ValueError, match="manifest destination.*symbolic link"):
            write_bundle([job], bundle)

        assert outside.read_text(encoding="utf-8") == "outside original"
        assert script.read_text(encoding="utf-8") == "script original"
        assert (bundle / "manifest.json").is_symlink()


def test_write_bundle_rejects_symlinked_output_directory(tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    bundle = tmp_path / "bundle"
    bundle.symlink_to(outside, target_is_directory=True)
    job = RenderedJob(index=0, job_name="job-000", combo={}, script="#!/bin/sh\n")

    with pytest.raises(ValueError, match="output destination.*symbolic link"):
        write_bundle([job], bundle)

    assert list(outside.iterdir()) == []
    assert bundle.is_symlink()


def test_write_bundle_rejects_malformed_existing_manifest_before_changes(tmp_path):
    bundle = tmp_path / "bundle"
    jobs_dir = bundle / "jobs"
    jobs_dir.mkdir(parents=True)
    manifest = bundle / "manifest.json"
    manifest_bytes = b'{"jobs": [{"script": "current.sbatch"}]\n'
    manifest.write_bytes(manifest_bytes)
    current_script = jobs_dir / "current.sbatch"
    stale_script = jobs_dir / "stale.sbatch"
    current_script.write_bytes(b"original current\n")
    stale_script.write_bytes(b"original stale\n")
    before = dict(
        zip(
            (manifest, current_script, stale_script),
            map(Path.read_bytes, (manifest, current_script, stale_script)),
        )
    )
    plan = [
        RenderedJob(index=0, combo={}, script="replacement", job_name="current"),
        RenderedJob(index=1, combo={}, script="new script", job_name="added"),
    ]

    with pytest.raises(ValueError) as exc_info:
        write_bundle(plan, bundle)

    message = str(exc_info.value)
    assert str(manifest) in message
    assert "malformed JSON" in message
    assert manifest.read_bytes() == manifest_bytes
    assert current_script.read_bytes() == b"original current\n"
    assert stale_script.read_bytes() == b"original stale\n"
    assert not (jobs_dir / "added.sbatch").exists()
    assert dict(zip(before, map(Path.read_bytes, before))) == before


@pytest.mark.parametrize(
    "manifest_data, error",
    [
        (None, "top-level value must be an object"),
        ([], "top-level value must be an object"),
        ({"jobs": {}}, "'jobs' must be a list"),
        ({"jobs": ["current.sbatch"]}, "jobs entry 0 must be an object"),
        ({"jobs": [{}]}, "script must be a direct .sbatch filename"),
        (
            {"jobs": [{"script": "../stale.sbatch"}]},
            "script must be a direct .sbatch filename",
        ),
    ],
    ids=[
        "null",
        "top-level",
        "jobs-not-list",
        "entry-not-object",
        "missing-script",
        "unsafe-script",
    ],
)
def test_write_bundle_rejects_invalid_existing_manifest_shape_before_changes(
    tmp_path, manifest_data, error
):
    bundle = tmp_path / "bundle"
    bundle.mkdir()
    manifest = bundle / "manifest.json"
    manifest.write_text(json.dumps(manifest_data), encoding="utf-8")
    manifest_bytes = manifest.read_bytes()
    job = RenderedJob(index=0, combo={}, script="replacement", job_name="current")

    with pytest.raises(ValueError) as exc_info:
        write_bundle([job], bundle)

    assert str(manifest) in str(exc_info.value)
    assert error in str(exc_info.value)
    assert manifest.read_bytes() == manifest_bytes
    assert not (bundle / "jobs").exists()


def test_write_bundle_accepts_legacy_manifest_without_jobs(tmp_path):
    bundle = tmp_path / "bundle"
    bundle.mkdir()
    manifest = bundle / "manifest.json"
    manifest.write_text(json.dumps({"template": {"name": "legacy"}}), encoding="utf-8")
    job = RenderedJob(index=0, combo={}, script="new script", job_name="current")

    write_bundle([job], bundle)

    assert (bundle / "jobs" / "current.sbatch").read_text(encoding="utf-8") == "new script"
    assert json.loads(manifest.read_text(encoding="utf-8"))["jobs"][0]["script"] == (
        "current.sbatch"
    )


def test_write_bundle_records_script_sha256(tmp_path):
    plan = [
        RenderedJob(
            index=0,
            combo={"model": "m1"},
            script="#!/bin/sh\necho first\n",
            job_name="first",
        ),
        RenderedJob(
            index=1,
            combo={"model": "m2"},
            script="#!/bin/sh\necho 'café'\n",
            job_name="second",
        ),
    ]
    bundle = tmp_path / "bundle"
    write_bundle(plan, bundle)

    manifest = json.loads((bundle / "manifest.json").read_text(encoding="utf-8"))
    for job, entry in zip(plan, manifest["jobs"]):
        script_bytes = (bundle / "jobs" / entry["script"]).read_bytes()
        assert script_bytes == job.script.encode("utf-8")
        assert entry["sha256"] == hashlib.sha256(script_bytes).hexdigest()

    changed = RenderedJob(
        index=0,
        combo={"model": "m1"},
        script="#!/bin/sh\necho changed\n",
        job_name="first",
    )
    write_bundle([changed], bundle)

    updated = json.loads((bundle / "manifest.json").read_text(encoding="utf-8"))
    changed_bytes = (bundle / "jobs" / "first.sbatch").read_bytes()
    assert updated["jobs"][0]["sha256"] == hashlib.sha256(changed_bytes).hexdigest()
    assert updated["jobs"][0]["sha256"] != manifest["jobs"][0]["sha256"]


def test_write_bundle_records_template_script_sha256(tmp_path):
    template = SweepTemplate(
        name="example",
        description="Example template",
        defaults={"time": "01:00:00"},
        params={"model": {"required": True}},
        script="#!/bin/sh\necho {{model}}\n",
    )
    plan = render_plan(template, [{"model": "m1"}])
    bundle = tmp_path / "bundle"
    write_bundle(plan, bundle, template=template)

    manifest = json.loads((bundle / "manifest.json").read_text(encoding="utf-8"))
    original_template = manifest["template"]
    original_jobs = manifest["jobs"]
    original_digest = hashlib.sha256(template.script.encode("utf-8")).hexdigest()
    assert original_template["script_sha256"] == original_digest

    changed_template = replace(template, script=template.script + "echo changed\n")
    write_bundle(plan, bundle, template=changed_template)

    changed_manifest = json.loads((bundle / "manifest.json").read_text(encoding="utf-8"))
    changed_digest = hashlib.sha256(changed_template.script.encode("utf-8")).hexdigest()
    assert changed_digest != original_digest
    assert changed_manifest["template"] == {
        **original_template,
        "script": changed_template.script,
        "script_sha256": changed_digest,
    }
    assert changed_manifest["jobs"] == original_jobs


def test_write_bundle_preserves_previous_manifest_when_replace_fails(tmp_path, monkeypatch):
    bundle = tmp_path / "bundle"
    original = RenderedJob(index=0, combo={"model": "old"}, script="old script", job_name="old-job")
    write_bundle([original], bundle)
    manifest = bundle / "manifest.json"
    previous_content = manifest.read_bytes()
    real_replace = os.replace

    def fail_replace(source, destination):
        if Path(destination) == manifest:
            assert Path(source).parent == bundle
            raise OSError("injected replace failure")
        real_replace(source, destination)

    monkeypatch.setattr(os, "replace", fail_replace)
    replacement = RenderedJob(
        index=0, combo={"model": "new"}, script="new script", job_name="new-job"
    )
    with pytest.raises(OSError, match="injected replace failure"):
        write_bundle([replacement], bundle)

    assert manifest.read_bytes() == previous_content
    assert not list(bundle.glob(".manifest.json-*.tmp"))


def test_write_bundle_preserves_previous_script_when_replace_fails(tmp_path, monkeypatch):
    bundle = tmp_path / "bundle"
    original = RenderedJob(index=0, combo={"model": "old"}, script="old script", job_name="job-one")
    write_bundle([original], bundle)
    script = bundle / "jobs" / "job-one.sbatch"
    previous_content = script.read_bytes()
    real_replace = os.replace

    def fail_replace(source, destination):
        if Path(destination) == script:
            assert Path(source).parent == script.parent
            raise OSError("injected replace failure")
        real_replace(source, destination)

    monkeypatch.setattr(os, "replace", fail_replace)
    replacement = RenderedJob(
        index=0, combo={"model": "new"}, script="new script", job_name="job-one"
    )
    with pytest.raises(OSError, match="injected replace failure"):
        write_bundle([replacement], bundle)

    assert script.read_bytes() == previous_content
    assert not list(script.parent.glob(".job-one.sbatch-*.tmp"))


def test_write_bundle_restores_earlier_scripts_when_later_script_replace_fails(
    tmp_path, monkeypatch
):
    bundle = tmp_path / "bundle"
    template = SweepTemplate(
        name="demo",
        params={"model": {"required": True}},
        script="echo {{model}}",
    )
    initial_plan = render_plan(template, [{"model": "old-one"}, {"model": "old-two"}])
    write_bundle(initial_plan, bundle)

    first_script = bundle / "jobs" / f"{initial_plan[0].job_name}.sbatch"
    second_script = bundle / "jobs" / f"{initial_plan[1].job_name}.sbatch"
    manifest = bundle / "manifest.json"
    previous_first = first_script.read_bytes()
    previous_second = second_script.read_bytes()
    previous_manifest = manifest.read_bytes()
    real_replace = os.replace

    def fail_replace(source, destination):
        if Path(destination) == second_script:
            assert Path(source).parent == second_script.parent
            raise OSError("injected second script replace failure")
        real_replace(source, destination)

    monkeypatch.setattr(os, "replace", fail_replace)
    changed_plan = render_plan(template, [{"model": "new-one"}, {"model": "new-two"}])
    with pytest.raises(OSError, match="injected second script replace failure"):
        write_bundle(changed_plan, bundle)

    assert first_script.read_bytes() == previous_first
    assert second_script.read_bytes() == previous_second
    assert manifest.read_bytes() == previous_manifest
    assert not list(bundle.rglob("*.tmp"))


def test_write_bundle_preserves_referenced_scripts_when_manifest_replace_fails(
    tmp_path, monkeypatch
):
    bundle = tmp_path / "bundle"
    template = SweepTemplate(
        name="demo",
        params={"model": {"required": True}},
        script="echo {{model}}",
    )
    initial_plan = render_plan(template, [{"model": "old"}, {"model": "stale"}])
    write_bundle(initial_plan, bundle)

    manifest = bundle / "manifest.json"
    changed_script = bundle / "jobs" / initial_plan[0].job_name
    changed_script = changed_script.with_suffix(".sbatch")
    stale_script = bundle / "jobs" / f"{initial_plan[1].job_name}.sbatch"
    previous_manifest = manifest.read_bytes()
    previous_changed_script = changed_script.read_bytes()
    previous_stale_script = stale_script.read_bytes()
    real_replace = os.replace

    def fail_replace(source, destination):
        if Path(destination) == manifest:
            assert Path(source).parent == bundle
            raise OSError("injected manifest replace failure")
        real_replace(source, destination)

    monkeypatch.setattr(os, "replace", fail_replace)
    changed_plan = render_plan(template, [{"model": "new"}])
    with pytest.raises(OSError, match="injected manifest replace failure"):
        write_bundle(changed_plan, bundle)

    assert manifest.read_bytes() == previous_manifest
    assert changed_script.read_bytes() == previous_changed_script
    assert stale_script.read_bytes() == previous_stale_script
    assert not list(bundle.rglob("*.tmp"))


def test_write_bundle_restores_scripts_when_stale_script_removal_fails(tmp_path, monkeypatch):
    bundle = tmp_path / "bundle"
    initial_plan = [
        RenderedJob(index=0, combo={}, script="old current", job_name="current"),
        RenderedJob(index=1, combo={}, script="old stale a", job_name="stale-a"),
        RenderedJob(index=2, combo={}, script="old stale b", job_name="stale-b"),
    ]
    write_bundle(initial_plan, bundle)
    jobs_dir = bundle / "jobs"
    manifest = bundle / "manifest.json"
    previous_manifest = manifest.read_bytes()
    previous_scripts = {path.name: path.read_bytes() for path in jobs_dir.glob("*.sbatch")}
    current_script = jobs_dir / "current.sbatch"
    added_script = jobs_dir / "added.sbatch"
    stale_names = {"stale-a.sbatch", "stale-b.sbatch"}
    stale_unlinks = []
    real_unlink = Path.unlink

    def fail_second_stale_unlink(path, *args, **kwargs):
        if path.parent == jobs_dir and path.name in stale_names:
            stale_unlinks.append(path.name)
            if len(stale_unlinks) == 2:
                assert current_script.read_bytes() == b"new current"
                raise OSError("injected stale script removal failure")
        return real_unlink(path, *args, **kwargs)

    monkeypatch.setattr(Path, "unlink", fail_second_stale_unlink)
    changed_plan = [
        RenderedJob(index=0, combo={}, script="new current", job_name="current"),
        RenderedJob(index=1, combo={}, script="new added", job_name="added"),
    ]
    with pytest.raises(OSError, match="injected stale script removal failure"):
        write_bundle(changed_plan, bundle)

    assert len(stale_unlinks) == 2
    assert stale_unlinks[0] != stale_unlinks[1]
    assert manifest.read_bytes() == previous_manifest
    assert {path.name: path.read_bytes() for path in jobs_dir.glob("*.sbatch")} == previous_scripts
    assert not added_script.exists()
    assert not list(bundle.rglob("*.tmp"))


class TestCLIParserSetup:
    def test_sweep_group_registered(self):
        import r4.cli as cli_mod

        registry = cli_mod._load_dispatch_registry()
        assert "sweep" in registry

    def _ns(self, **kw):
        from argparse import Namespace

        base = dict(
            sweep_action="render",
            template="llm-bench",
            param=None,
            combos=None,
            max_jobs=256,
            job_name_prefix="r4sweep",
            out=None,
            json=False,
        )
        base.update(kw)
        return Namespace(**base)

    def test_grid_params_expand_axes_in_command_line_order(self):
        from r4._cli.sweep import _parse_grid_params

        grid = _parse_grid_params(["model=m1,m2,m3", "suite=s1,s2"])

        assert grid == {"model": ["m1", "m2", "m3"], "suite": ["s1", "s2"]}
        assert expand_grid(grid) == [
            {"model": "m1", "suite": "s1"},
            {"model": "m1", "suite": "s2"},
            {"model": "m2", "suite": "s1"},
            {"model": "m2", "suite": "s2"},
            {"model": "m3", "suite": "s1"},
            {"model": "m3", "suite": "s2"},
        ]

    @pytest.mark.parametrize(
        "params",
        [
            ["model=m1,m2", "suite=s1,s2", "model=m3"],
            ["model=m1", "model=m1"],
        ],
        ids=["different-values", "identical-values"],
    )
    def test_repeated_grid_params_are_rejected(self, params):
        from r4._cli.sweep import _parse_grid_params

        with pytest.raises(ValueError, match="duplicate --param name 'model'"):
            _parse_grid_params(params)

    def test_render_cli_writes_bundle_and_prints(self, tmp_path, capsys):
        from r4._cli.sweep import _render

        args = self._ns(out=str(tmp_path / "out"), param=["model=m1,m2"])
        rc = _render(args)
        assert rc == 0
        out_text = capsys.readouterr().out
        assert "2 job script(s)" in out_text
        assert (tmp_path / "out" / "manifest.json").exists()

    def test_render_cli_names_durable_submission_path(self, tmp_path, capsys):
        from r4._cli.sweep import _render

        args = self._ns(out=str(tmp_path / "out"), param=["model=m1"])
        assert _render(args) == 0

        guidance = capsys.readouterr().out.strip().splitlines()[-1]
        assert "durable UMRS job path" in guidance
        assert "submit manually" not in guidance.lower()
        assert "sbatch" not in guidance.lower()

    def test_render_cli_embeds_reconstructable_template(self, tmp_path):
        from r4._cli.sweep import _render

        args = self._ns(
            out=str(tmp_path / "bundle"),
            combos=json.dumps({"combos": [{"model": "m1"}, {"model": "m2"}]}),
        )
        assert _render(args) == 0

        bundle = tmp_path / "bundle"
        manifest = json.loads((bundle / "manifest.json").read_text(encoding="utf-8"))
        source = load_template("llm-bench")
        assert manifest["template"] == {
            "name": source.name,
            "description": source.description,
            "defaults": source.defaults,
            "params": source.params,
            "script": source.script,
            "script_sha256": hashlib.sha256(source.script.encode("utf-8")).hexdigest(),
        }

        reconstructed = SweepTemplate.from_dict(manifest["template"])
        combos = [job["params"] for job in manifest["jobs"]]
        reproduced = render_plan(reconstructed, combos)
        for job, entry in zip(reproduced, manifest["jobs"]):
            recorded = (bundle / "jobs" / entry["script"]).read_text(encoding="utf-8")
            assert job.script == recorded

    def test_render_cli_records_grid_and_explicit_combination_inputs(self, tmp_path):
        from r4._cli.sweep import _render

        grid_out = tmp_path / "grid"
        args = self._ns(out=str(grid_out), param=["model=m1,m2"], max_jobs=8)
        assert _render(args) == 0
        grid_manifest = json.loads((grid_out / "manifest.json").read_text(encoding="utf-8"))
        assert grid_manifest["render"] == {
            "mode": "grid",
            "max_jobs": 8,
            "grid": {"model": ["m1", "m2"]},
        }

        combos = [{"model": "m2"}, {"model": "m1", "suite": "s1"}]
        combos_out = tmp_path / "combos"
        args = self._ns(out=str(combos_out), combos=json.dumps(combos), max_jobs=8)
        assert _render(args) == 0
        combos_manifest = json.loads((combos_out / "manifest.json").read_text(encoding="utf-8"))
        assert combos_manifest["render"] == {
            "mode": "combos",
            "max_jobs": 8,
            "combos": combos,
        }

    def test_unknown_template_dies_with_error_id(self, tmp_path):
        from r4._cli.sweep import _render

        args = self._ns(out=str(tmp_path), template="missing", param=["x=y"])
        with pytest.raises(SystemExit):
            _render(args)

    def test_render_cli_rejects_duplicate_grid_param_before_writing(self, tmp_path, capsys):
        from r4._cli.sweep import _render

        args = self._ns(
            out=str(tmp_path / "bundle"),
            param=["model=m1", "model=m1"],
        )
        with pytest.raises(SystemExit):
            _render(args)

        err = capsys.readouterr().err
        assert "sweep.render_invalid" in err
        assert "duplicate --param name 'model'" in err
        assert not (tmp_path / "bundle").exists()

    def test_render_cli_rejects_non_object_combo_before_writing(self, tmp_path, capsys):
        from r4._cli.sweep import _render

        args = self._ns(
            out=str(tmp_path / "bundle"),
            combos=json.dumps({"combos": [{"model": "m1"}, None]}),
        )
        with pytest.raises(SystemExit):
            _render(args)

        err = capsys.readouterr().err
        assert "sweep.render_invalid" in err
        assert "--combos entry 1 must be a JSON object, got null" in err
        assert not (tmp_path / "bundle").exists()

    def test_render_cli_rejects_escaping_prefix_before_writing(self, tmp_path, capsys):
        from r4._cli.sweep import _render

        args = self._ns(
            out=str(tmp_path / "bundle"),
            param=["model=m1"],
            job_name_prefix="../../escape",
        )
        with pytest.raises(SystemExit):
            _render(args)

        assert "sweep.render_invalid" in capsys.readouterr().err
        assert not (tmp_path / "bundle").exists()
        assert not (tmp_path / "escape-llm-bench-001.sbatch").exists()
