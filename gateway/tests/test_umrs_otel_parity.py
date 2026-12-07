"""The gateway and UMRS OTel bootstrap remain the same deliberately shared file."""

from pathlib import Path

from umrs.server import otel


def test_parity_with_umrs_core():
    umrs_file = Path(otel.__file__).read_text()
    sidecar_file = (
        Path(__file__).resolve().parents[2] / "gateway" / "sidecar" / "otel.py"
    ).read_text()
    assert umrs_file == sidecar_file
