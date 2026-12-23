"""Offer the person's ADR-112 registration when a named gated run needs it.

This is deliberately a small adapter around the existing ``r4 hpc add`` and
``r4 hpc link`` handlers.  It is used only by an explicitly named-site gated
trigger; home-site discovery keeps its existing refusal behaviour.  The
Slurm account is always typed by the person and is never taken from an
allocation list or another local default (ADR-135 D-4).
"""

from __future__ import annotations

from argparse import Namespace
from typing import Optional

from ._cli import hpc as _hpc_cli
from .hpc_signing import HpcSigningError, person_refusal


def _add(args: Namespace) -> int:
    """Resolve the existing handler at call time (and keep it mockable)."""
    return _hpc_cli._add(args)


def _link(args: Namespace) -> int:
    """Resolve the existing link handler at call time (and keep it mockable)."""
    return _hpc_cli._link(args)


def _confirm(prompt: str) -> bool:
    """Ask the registration question; a closed input stream means no."""
    try:
        answer = input(prompt)
    except (EOFError, KeyboardInterrupt, OSError):
        return False
    return answer.strip().lower() in {"y", "yes"}


def _answers(site: str, project: Optional[str]) -> Optional[Namespace]:
    """Collect all values before changing the account or installing a key."""
    try:
        answers = _read_answers(site, project)
    except (EOFError, KeyboardInterrupt, OSError):
        return None
    if (
        answers["key_type"] not in {"sk", "ed25519"}
        or not answers["project"]
        or not answers["account"]
    ):
        return None
    if answers["manual"] and not answers["home"]:
        return None
    return Namespace(site=site, **answers)


def _read_answers(site: str, project: Optional[str]) -> dict[str, object]:
    """Read the choices; the Slurm account has no default or inferred value."""
    ssh = input(f"SSH destination [{site}]: ").strip() or None
    key_type = input("Signing key type (sk/ed25519) [sk]: ").strip().lower() or "sk"
    manual_answer = input("Print manual installation instructions instead of SSH? [y/N]: ")
    manual = manual_answer.strip().lower() in {"y", "yes"}
    home = (
        input("Home directory at the site (required for manual setup): ").strip()
        if manual
        else None
    )
    chosen_project = project or input("Project ID: ").strip()
    # There is intentionally no default, allocation lookup, or fallback here.
    account = input("Slurm account (required; no default): ").strip()
    return {
        "ssh": ssh,
        "key_type": key_type,
        "manual": manual,
        "home": home,
        "project": chosen_project,
        "account": account,
    }


def offer_registration(site: str, project: Optional[str] = None) -> Optional[str]:
    """Run add then link after explicit interactive answers, or return ``None``.

    The person/terminal check is repeated here because this helper is also a
    public seam for callers and tests; it happens before the first prompt.
    A nonzero handler result is a failed registration, never permission to
    continue to signing.  The caller retains its original actionable refusal
    when this returns ``None``.
    """
    reason = person_refusal("add", needs_tty=True)
    if reason:
        raise HpcSigningError(reason)
    if not _confirm(f"Register your HPC account at {site} now? [y/N]: "):
        return None
    answers = _answers(site, project)
    if answers is None:
        return None
    add_args = Namespace(
        site=answers.site,
        ssh=answers.ssh,
        key_type=answers.key_type,
        manual=answers.manual,
        home=answers.home,
    )
    if _add(add_args) != 0:
        return None
    link_args = Namespace(site=site, project=answers.project, account=answers.account)
    if _link(link_args) != 0:
        return None
    return str(answers.project)
