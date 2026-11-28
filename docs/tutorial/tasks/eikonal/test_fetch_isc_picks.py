"""fetch_isc_picks.py prints a summary line a small model can relay as it is.

pytest test_fetch_isc_picks.py      # from this folder; no network (fetch is stubbed)
"""

from __future__ import annotations

import sys
import xml.etree.ElementTree as ET

import fetch_isc_picks

QUAKEML = """<q:quakeml xmlns:q="http://quakeml.org/xmlns/bed/1.2">
<q:eventParameters><q:event publicID="smi:ISC/evid=621611300">
<q:description><q:text>Near south coast of western Honshu</q:text></q:description>
{picks}
<q:origin>
<q:time><q:value>2021-12-03T00:28:28.63Z</q:value></q:time>
<q:latitude><q:value>33.8151</q:value></q:latitude>
<q:longitude><q:value>135.1421</q:value></q:longitude>
<q:depth><q:value>16093.3</q:value></q:depth>
{arrivals}
</q:origin>
</q:event></q:eventParameters></q:quakeml>"""

# station, phase, pick second, distance (deg): JFAR is beyond 2.5° and must not count
STATIONS = [
    ("JWM", "Pg", "33.00", 0.18),
    ("JHT", "Pn", "62.00", 2.407),
    ("JKS", "Pn", "48.00", 1.19),
    ("JFAR", "Pn", "70.00", 3.10),
]


def _quakeml() -> ET.Element:
    picks, arrivals = [], []
    for i, (sta, phase, sec, dist) in enumerate(STATIONS):
        picks.append(
            f'<q:pick publicID="p{i}"><q:time><q:value>2021-12-03T00:29:{sec}Z</q:value>'
            f'</q:time><q:waveformID networkCode="JP" stationCode="{sta}"/></q:pick>'
        )
        arrivals.append(
            f"<q:arrival><q:pickID>p{i}</q:pickID><q:phase>{phase}</q:phase>"
            f"<q:distance>{dist}</q:distance><q:azimuth>270</q:azimuth>"
            "<q:timeResidual>-0.5</q:timeResidual></q:arrival>"
        )
    xml = QUAKEML.format(picks="".join(picks), arrivals="".join(arrivals))
    return ET.fromstring(xml)


def test_main_prints_the_count_and_the_farthest_station(monkeypatch, tmp_path, capsys):
    monkeypatch.setattr(fetch_isc_picks, "fetch", lambda _event: _quakeml())
    out = tmp_path / "kii"
    argv = ["fetch_isc_picks.py", "--event", "621611300", "--out", str(out)]
    monkeypatch.setattr(sys, "argv", argv)
    fetch_isc_picks.main()
    line = capsys.readouterr().out.strip().splitlines()[-1]
    assert line.endswith("3 stations within 2.5°; farthest JHT at 268 km")
    assert (out / "p_picks.csv").read_text(encoding="utf-8").count("\n") == 4


def test_summary_line_without_rows_names_no_station():
    origin = {"region": "R", "origin_time": "T"}
    assert fetch_isc_picks.summary_line(origin, [], 2.5) == "R T: 0 stations within 2.5°"


def test_summary_uses_the_largest_distance_not_the_last_row():
    origin = {"region": "R", "origin_time": "T"}
    rows = [{"station": "B", "distance_deg": 2.0}, {"station": "A", "distance_deg": 1.0}]
    assert fetch_isc_picks.summary_line(origin, rows, 2.5).endswith("farthest B at 222 km")
