"""japan_event.py writes its results to --out, never into the tracked synthetic data.

pytest test_japan_event.py          # from this folder; no matplotlib needed
"""

from __future__ import annotations

import csv
import hashlib
import shutil
import sys
from pathlib import Path

import japan_event
import pytest

HERE = Path(__file__).resolve().parent
SYNTHETIC = HERE / "data" / "synthetic-kii"
FAST = ["--impl", "answer_key.eikonal_numpy_diag", "--h", "8.0", "--depth", "40"]


def _digests(folder: Path) -> dict[str, str]:
    return {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(folder.iterdir())}


def _stub_plot(out: Path, *_args) -> None:
    (out / "comparison.png").write_bytes(b"stub")


@pytest.fixture
def data(tmp_path: Path) -> Path:
    copy = tmp_path / "synthetic-kii"
    shutil.copytree(SYNTHETIC, copy)
    return copy


def _run(monkeypatch: pytest.MonkeyPatch, argv: list[str]) -> None:
    monkeypatch.setattr(japan_event, "plot", _stub_plot)
    monkeypatch.setattr(sys, "argv", ["japan_event.py", *argv])
    japan_event.main()


def test_out_receives_results_and_data_is_untouched(monkeypatch, data, tmp_path):
    before = _digests(data)
    out = tmp_path / "results"
    _run(monkeypatch, ["--data", str(data), "--out", str(out), *FAST])
    assert (out / "residuals.csv").read_text(encoding="utf-8").startswith("network,station")
    assert (out / "comparison.png").exists()
    assert _digests(data) == before


def test_default_output_is_a_scratch_folder_per_model(monkeypatch, data, tmp_path):
    monkeypatch.setattr(japan_event, "HERE", tmp_path / "script")
    before = _digests(data)
    _run(monkeypatch, ["--data", str(data), "--model", "krso", *FAST])
    scratch = tmp_path / "script" / "local-run" / "synthetic-kii-krso"
    assert (scratch / "residuals.csv").exists()
    assert _digests(data) == before


def test_out_equal_to_data_keeps_the_old_behaviour(monkeypatch, data):
    _run(monkeypatch, ["--data", str(data), "--out", str(data), *FAST])
    assert (data / "comparison.png").read_bytes() == b"stub"


def test_prints_the_mean_residual_per_phase(monkeypatch, data, tmp_path, capsys):
    out = tmp_path / "results"
    _run(monkeypatch, ["--data", str(data), "--out", str(out), *FAST])
    line = next(x for x in capsys.readouterr().out.splitlines() if x.startswith("per phase:"))
    rows = list(csv.DictReader((out / "residuals.csv").open(encoding="utf-8")))
    for phase in ("Pg", "Pb", "Pn"):
        res = [float(r["residual_s"]) for r in rows if r["phase"] == phase]
        assert f"{phase} {sum(res) / len(res):+.2f} s ({len(res)})" in line
    assert line.index("Pg ") < line.index("Pb ") < line.index("Pn ")
