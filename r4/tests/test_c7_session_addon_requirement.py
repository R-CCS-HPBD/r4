"""Keep the optional server requirement for remote R4 sessions explicit."""

from pathlib import Path

_GUIDE = Path(__file__).resolve().parents[2] / "docs" / "user-manual" / "when-you-need-r4.md"


def test_remote_sessions_require_optional_addon() -> None:
    guide = _GUIDE.read_text(encoding="utf-8")
    remote_sessions = guide.split("| Use remote agent sessions", 1)[1].split(
        "The last five rows", 1
    )[0]
    remote_sessions = " ".join(remote_sessions.split())

    assert "optional R4 session add-on" in remote_sessions
    assert "package `umrs-r4`" in remote_sessions
    assert (
        "[Starting a remote session]"
        "(30-frontend-venue.md#starting-a-remote-session)" in remote_sessions
    )
    assert "Base UMRS runs models, workflows and jobs without it." in remote_sessions
