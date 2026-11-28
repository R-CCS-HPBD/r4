"""Plot the observed P travel-time curve and print where Pn starts to arrive first.

    python plot_travel_times.py --data data/kii-channel-2021-12-03
    python plot_travel_times.py --data data/synthetic-kii --out my-plots

Reads ``event.json`` + ``p_picks.csv`` (from fetch_isc_picks.py, or the
synthetic fallback), plots travel time (pick time − ``origin_time`` from
event.json, in s) against epicentral distance (``distance_deg`` × 111.195 km)
with one marker per phase, and writes ``travel_times.png`` into ``--out``
(default: ``local-run/<data folder name>/`` next to this script, which git
ignores). Then it prints one line a small model can relay as it is, e.g.

    largest Pb: JJS at 128 km · smallest Pn: JKS at 132 km · crossover ≈ 130 km

The crossover is the midpoint between the farthest crustal pick (Pg or Pb)
and the nearest Pn. Lab 1.2's reference script (2026-11-23): the 7B tier
could not write a working plotting script itself.
"""

from __future__ import annotations

import argparse
import csv
import json
from datetime import datetime
from pathlib import Path

KM_PER_DEG = 111.195
HERE = Path(__file__).resolve().parent
MARKERS = (("Pg", "o"), ("Pb", "s"), ("Pn", "^"), ("P", "D"))


def _parse(s: str) -> datetime:
    s = s.rstrip("Z")  # ISC writes 2 fractional digits; fromisoformat needs 3.11+
    return datetime.strptime(s, "%Y-%m-%dT%H:%M:%S.%f" if "." in s else "%Y-%m-%dT%H:%M:%S")


def load(data: Path) -> list[dict]:
    """The picks with ``dist_km`` and ``travel_s`` (after the event's origin time)."""
    event = json.loads((data / "event.json").read_text(encoding="utf-8"))
    origin = _parse(event["origin_time"])
    with (data / "p_picks.csv").open(encoding="utf-8") as fh:
        picks = list(csv.DictReader(fh))
    for p in picks:
        p["dist_km"] = float(p["distance_deg"]) * KM_PER_DEG
        p["travel_s"] = (_parse(p["pick_time"]) - origin).total_seconds()
    return picks


def _extreme(picks: list[dict], phases: tuple[str, ...], pick_max: bool) -> dict | None:
    sel = [p for p in picks if p["phase"] in phases]
    if not sel:
        return None
    return (max if pick_max else min)(sel, key=lambda p: p["dist_km"])


def _label(name: str, pick: dict | None) -> str:
    if pick is None:
        return f"{name}: none"
    return f"{name}: {pick['station']} at {pick['dist_km']:.0f} km"


def summary(picks: list[dict]) -> str:
    """Largest Pb, smallest Pn and the crossover distance, as one line."""
    crust = _extreme(picks, ("Pg", "Pb"), pick_max=True)
    first_pn = _extreme(picks, ("Pn",), pick_max=False)
    line = f"{_label('largest Pb', _extreme(picks, ('Pb',), True))} · {_label('smallest Pn', first_pn)}"
    if crust is None or first_pn is None:
        return f"{line} · crossover: not bracketed"
    return f"{line} · crossover ≈ {(crust['dist_km'] + first_pn['dist_km']) / 2:.0f} km"


def plot(out_png: Path, picks: list[dict], title: str) -> None:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    fig, ax = plt.subplots(figsize=(8, 5))
    for phase, marker in MARKERS:
        sel = [p for p in picks if p["phase"] == phase]
        if sel:
            xs, ys = [p["dist_km"] for p in sel], [p["travel_s"] for p in sel]
            ax.scatter(xs, ys, marker=marker, edgecolor="k", zorder=3, label=phase)
    ax.set_xlabel("epicentral distance (km)")
    ax.set_ylabel("P travel time (s)")
    ax.set_title(title, fontsize=10)
    ax.legend()
    ax.grid(alpha=0.3)
    fig.tight_layout()
    fig.savefig(out_png, dpi=150)


def output_dir(out: Path | None, data: Path) -> Path:
    folder = out if out is not None else HERE / "local-run" / data.resolve().name
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--data", type=Path, default=Path("data/kii-channel-2021-12-03"))
    parser.add_argument(
        "--out",
        type=Path,
        default=None,
        help="output folder (default: local-run/<data name>/ next to this script)",
    )
    args = parser.parse_args()
    picks = load(args.data)
    out_png = output_dir(args.out, args.data) / "travel_times.png"
    plot(out_png, picks, f"Observed P travel times · {args.data.resolve().name}")
    print(f"{len(picks)} picks; wrote {out_png}")
    print(summary(picks))


if __name__ == "__main__":
    main()
