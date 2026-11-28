"""plot_travel_times.py writes travel_times.png and prints the crossover line (Lab 1.2).

pytest test_plot_travel_times.py    # from this folder; matplotlib is stubbed
"""

from __future__ import annotations

import sys
from pathlib import Path

import plot_travel_times

SYNTHETIC = Path(__file__).resolve().parent / "data" / "synthetic-kii"
SYNTHETIC_LINE = "largest Pb: S10 at 102 km · smallest Pn: S11 at 110 km · crossover ≈ 106 km"


def _stub_plot(out_png: Path, *_args) -> None:
    out_png.write_bytes(b"stub")


def test_synthetic_set_prints_largest_pb_smallest_pn_and_crossover(monkeypatch, tmp_path, capsys):
    monkeypatch.setattr(plot_travel_times, "plot", _stub_plot)
    out = tmp_path / "plots"
    argv = ["plot_travel_times.py", "--data", str(SYNTHETIC), "--out", str(out)]
    monkeypatch.setattr(sys, "argv", argv)
    plot_travel_times.main()
    lines = capsys.readouterr().out.strip().splitlines()
    assert lines[-1] == SYNTHETIC_LINE
    assert (out / "travel_times.png").read_bytes() == b"stub"


def test_travel_time_is_measured_from_the_origin_time_not_the_first_pick():
    picks = plot_travel_times.load(SYNTHETIC)
    first = min(picks, key=lambda p: p["dist_km"])
    assert first["station"] == "S01"
    assert abs(first["travel_s"] - 4.35) < 1e-9  # 03:12:44.35 − 03:12:40.00


def test_default_output_is_a_scratch_folder_next_to_the_script(monkeypatch, tmp_path):
    monkeypatch.setattr(plot_travel_times, "HERE", tmp_path)
    folder = plot_travel_times.output_dir(None, SYNTHETIC)
    assert folder == tmp_path / "local-run" / "synthetic-kii"
    assert folder.is_dir()


def test_without_pn_the_crossover_is_not_bracketed():
    picks = [{"station": "A", "phase": "Pg", "dist_km": 20.0}]
    line = plot_travel_times.summary(picks)
    assert line == "largest Pb: none · smallest Pn: none · crossover: not bracketed"
