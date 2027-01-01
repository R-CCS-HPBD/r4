"""``r4 session pause|resume`` — D-09 venue verbs.

Server: companion_venue.py pause_venue / resume_venue.
"""

from __future__ import annotations

import json
import sys
from argparse import Namespace


def _post_verb(args: Namespace, verb: str) -> int:
    from . import sessions as cli

    session_id = getattr(args, "session_id", None)
    if not session_id:
        print(f"session {verb} requires a session ID", file=sys.stderr)
        return 2
    try:
        client, store = cli._venue_client_and_store()
        cli._refuse_subagent_cli_session(store, session_id)
        payload = client.post(cli._venue_url(client, session_id, f"/{verb}"), json={}, timeout=60)
        expected_state = "paused" if verb == "pause" else "running"
        state = payload.get("state") if isinstance(payload, dict) else None
        if state != expected_state:
            raise ValueError(f"unexpected state {state!r}; expected {expected_state!r}")
    except Exception as exc:  # noqa: BLE001 — CLI renders the typed error code
        error = cli._venue_error(exc)
        if getattr(args, "as_json", False):
            print(json.dumps({"action": verb, "session_id": session_id, "error": error}))
        else:
            print(f"{verb} failed: {error}", file=sys.stderr)
        return 1
    cli._print_venue(
        payload if isinstance(payload, dict) else {},
        as_json=bool(getattr(args, "as_json", False)),
    )
    return 0


def handle_pause(args: Namespace) -> int:
    return _post_verb(args, "pause")


def handle_resume(args: Namespace) -> int:
    return _post_verb(args, "resume")
