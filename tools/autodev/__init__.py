"""autodev: an unattended development line over ``r4 worker`` (ADR-126).

A supervisor that never writes code itself. It takes tasks from GitHub issues,
runs each one as ``r4 worker run`` (ADR-120) on a site model, checks the result
with the repository's gate and a reviewing agent, opens a pull request, and
merges it when the repository's policy allows that. GitHub and git hold all
state; the supervisor keeps no job store of its own.

Entry point: ``python -m tools.autodev`` (see ``cli.py``).
"""

__all__ = ["VERSION"]

VERSION = "1"
