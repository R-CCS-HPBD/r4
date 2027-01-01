"""``r4 session live`` and ``r4 session send`` (ADR-114 D-7).

``live`` lists the user's R4 sessions running on this machine (the local
session bus); ``send <id|name> <text…>`` puts a message into one's inbox
from the user's terminal. The receiving console shows a notice and, when
idle, lets its agent read it.
"""

from __future__ import annotations

import json as _json
import sys
from argparse import Namespace
from datetime import datetime
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from r4.companion.session_bus import SessionBus

TERMINAL_SENDER = "terminal"


def _bus() -> SessionBus:
    from r4.companion.session_bus import SessionBus

    return SessionBus()


def _when(epoch: float) -> str:
    return datetime.fromtimestamp(epoch).strftime("%Y-%m-%d %H:%M") if epoch else "-"


def _line(entry: Any) -> str:
    return (
        f"{entry.session_id:<28} {entry.name[:24]:<24} {entry.project[:16] or '-':<16} "
        f"{entry.mode or '-':<9} {_when(entry.started_at):<16} {entry.cwd}"
    )


def _send_receipt(sent: Any) -> dict[str, str]:
    return {
        "sent": sent.message_id,
        "from": sent.sender_id,
        "to": sent.recipient_id,
        "body": sent.body,
    }


def handle_live(args: Namespace) -> int:
    from r4.companion.session_bus import SessionBusError

    try:
        live = _bus().live_sessions()
    except (SessionBusError, OSError) as exc:
        print(f"session bus unavailable: {exc}", file=sys.stderr)
        return 1
    if getattr(args, "as_json", False):
        print(_json.dumps([e.as_dict() for e in live], indent=2))
        return 0
    if not live:
        print("No R4 sessions are running on this machine.")
        return 0
    print(f"{'SESSION':<28} {'NAME':<24} {'PROJECT':<16} {'MODE':<9} {'STARTED':<16} CWD")
    for entry in live:
        print(_line(entry))
    return 0


def handle_send(args: Namespace) -> int:
    from r4.companion.session_bus import SessionBusError

    target = str(getattr(args, "session_id", "") or "")
    text = " ".join(getattr(args, "answer_args", None) or []).strip()
    if not target or not text:
        print("usage: r4 session send <session id|prefix|name> <message…>", file=sys.stderr)
        return 2
    if getattr(args, "remote", False):
        return _handle_remote_send(args, target, text)
    bus = _bus()
    try:
        entry = bus.resolve(target)
        sent = bus.send(
            sender_id=TERMINAL_SENDER,
            sender_name="you (terminal)",
            recipient_id=entry.session_id,
            body=text,
            sender_kind="user",
        )
    except (SessionBusError, OSError) as exc:
        print(f"not sent: {exc}", file=sys.stderr)
        return 1
    if getattr(args, "as_json", False):
        print(_json.dumps(_send_receipt(sent)))
    else:
        print(f"sent {sent.message_id} to {entry.session_id} ({entry.name or 'unnamed'})")
    return 0


def _handle_remote_send(args: Namespace, target: str, text: str) -> int:
    from r4.client import Client
    from r4.companion.session_bus import LiveSession, SessionBusError
    from r4.companion.session_bus_remote import for_owner_client, offline_address
    from r4.errors import R4Error

    sender_id = str(getattr(args, "sender_id", "") or "").strip()
    if not sender_id:
        print("remote send requires --sender-id", file=sys.stderr)
        return 2
    sender_name = str(getattr(args, "sender_name", "") or sender_id).strip()
    try:
        sender = LiveSession(session_id=sender_id, name=sender_name)
        recipient = offline_address(target)
        remote = for_owner_client(
            type("OwnerSession", (), {"client": Client(), "session_id": sender_id})(),
            sender,
        )
        sent = remote.send(
            sender_id=sender_id,
            sender_name=sender_name,
            recipient_id=recipient.session_id,
            body=text,
            sender_kind="user",
        )
    except (SessionBusError, OSError, R4Error) as exc:
        print(f"not sent: {exc}", file=sys.stderr)
        return 1
    if getattr(args, "as_json", False):
        print(_json.dumps(_send_receipt(sent)))
    else:
        print(f"sent {sent.message_id} to {sent.recipient_id} ({recipient.name or 'unnamed'})")
    return 0
