"""``r4 hpc drift`` (ADR-141 slice 6): the site's declared profile beside its
measured record, for a site admin at their own terminal.

The site compares and serves typed values; :mod:`r4.site_drift` re-checks
each one and writes every sentence printed here. ``--json`` prints the same
re-checked values, never the body as served. The command changes nothing and
keeps nothing.

This module imports nothing from :mod:`r4._cli.hpc`: the handler there passes
in the site's name and ``_site_client``.
"""

from __future__ import annotations

import json
import sys
from argparse import Namespace
from typing import Any, Callable, Optional

ADMIN_ONLY = (
    "the drift report is for a site admin: your account is not an admin of {site}. "
    "Ask the site's operator."
)
PERSON_ONLY = (
    "the site took this for an assistant's or a work level's request. "
    "Run it in your own terminal, outside a work level."
)
NO_ROUTE = "{site}'s server has no drift report (older server). Nothing was compared."
NO_STORE = "{site}'s database does not answer; nothing was compared."

#: The site's typed refusals, each with its one sentence.
REFUSALS = {
    "auth.admin_required": ADMIN_ONLY,
    "hpcaccess.person_required": PERSON_ONLY,
    "projects.unavailable": NO_STORE,
}
_BY_STATUS = {403: ADMIN_ONLY, 404: NO_ROUTE}

SiteClient = Callable[[Optional[str]], Any]


def _status_code(exc: Exception, details: dict[str, Any]) -> int:
    code = details.get("status_code") or getattr(exc, "status_code", None)
    return code if isinstance(code, int) else 0


def refusal_text(exc: Exception, site: str) -> Optional[str]:
    """The one sentence for a refusal r4 knows, else None: the site's typed
    code, or the status alone (a 403, an older server's 404) when the site
    gave no code. A code r4 does not know is never read as "not an admin"."""
    details = getattr(exc, "details", None)
    details = details if isinstance(details, dict) else {}
    code = str(details.get("code") or "")
    text = REFUSALS.get(code) if code else _BY_STATUS.get(_status_code(exc, details))
    return text.format(site=site) if text else None


def show(args: Namespace, site: str, site_client: SiteClient) -> int:
    """``r4 hpc drift``: 0, or 1 when the site refused or its report could
    not be read. An error r4 has no sentence for is raised for the caller's
    error boundary."""
    from .. import site_drift
    from ..errors import R4Error

    client = site_client(args.site)
    try:
        report = site_drift.read(client, site=site)
    except R4Error as exc:
        text = refusal_text(exc, site)
        if text is None:
            raise
        print(f"✗ r4 hpc drift: {text}", file=sys.stderr)
        return 1
    if args.as_json:
        print(json.dumps(site_drift.summary(report), indent=2))
    else:
        print("\n".join(site_drift.lines(report)))
    return 1 if report.status == "unreadable" else 0
