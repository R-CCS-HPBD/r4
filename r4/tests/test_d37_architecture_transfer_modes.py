"""D-37: the architecture appendix documents both upload transfer modes."""

from pathlib import Path

_APPENDIX = (
    Path(__file__).resolve().parents[2] / "docs" / "user-manual" / "appendix-c-architecture.md"
)


def _upload_flow() -> str:
    appendix = _APPENDIX.read_text(encoding="utf-8")
    return appendix.split("### File Upload\n", 1)[1].split("\n### RAG Query", 1)[0]


def test_upload_flow_offers_site_policy_selected_transfer_modes() -> None:
    upload_flow = " ".join(_upload_flow().split())

    assert "site policy" in upload_flow
    assert "UMRS relay" in upload_flow
    assert "direct object-store transfer" in upload_flow
    assert "r4 CLI → Gateway → UMRS: relay object upload" in upload_flow
    assert "UMRS → S3: write object bytes" in upload_flow
    assert "r4 CLI → S3: direct object upload (direct mode only" in upload_flow
    assert "r4 CLI → S3: direct object upload (no storage credentials)" not in upload_flow
    assert "not the universal upload path" in upload_flow


def test_both_upload_modes_remain_umrs_authorized() -> None:
    upload_flow = _upload_flow()

    assert "UMRS authorizes and accounts for both alternatives" in upload_flow
    assert "UMRS → r4 CLI: authorized object-scoped upload URL" in upload_flow
    assert "no storage credentials" in upload_flow
