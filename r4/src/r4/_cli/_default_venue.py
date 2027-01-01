"""Which site ``r4 workflow`` and ``r4 job`` talk to.

In this order:

1. a flag: ``--site`` on the command, or ``r4 --source NAME``;
2. ``R4_SOURCE`` or ``R4_GATEWAY_URL``;
3. the profile's default venue, when it is ``cluster:<site>`` (``r4 login``
   saves the login's site; ``r4 config context --default-venue`` changes it).
   ``local`` and ``frontend`` name no site;
4. the platform in use.

One exception to 3: a venue that only names the login's own site gives way
when ``r4 source use`` or ``r4 hpc use`` selected another platform. A venue
that ``r4 login`` saved is that site, so no server is asked for its name.

A venue the user set that names no known site stops the command. An older
profile does not say who set it: there the command stays on the platform in
use, with a note. A command that leaves the platform in use says so on stderr.
"""

from __future__ import annotations

import os
import sys
from argparse import Namespace
from contextlib import contextmanager
from typing import TYPE_CHECKING, Any, Iterator

from ..errors import APIError, R4Error

if TYPE_CHECKING:
    from ..config import Config
    from ..sites import SiteRow

_CLUSTER = "cluster:"
_WAY_OUT = (
    "Name a site with `r4 --source NAME …`, or change the default with "
    "`r4 config context --default-venue VENUE` or `--clear-default-venue`"
)


def _named_for_this_command(args: Namespace) -> bool:
    """A flag or the environment decides. The console sets
    ``R4_IGNORE_DEFAULT_VENUE`` for its own commands: its session is at the
    platform in use."""
    names = ("R4_SOURCE", "R4_GATEWAY_URL", "R4_IGNORE_DEFAULT_VENUE")
    flags = (getattr(args, "site", None), getattr(args, "source", None))
    return any(flags) or any(os.environ.get(name) for name in names)


def _saved_site(profile: str) -> tuple[str | None, object]:
    """The site of the profile's default venue (None for another venue) and
    who saved it: ``user``, ``login``, or None in an older profile."""
    from ..config import ProfileConfigStore

    stored = ProfileConfigStore().load(profile)
    venue = stored.get("session_default_venue")
    if not isinstance(venue, str) or not venue.startswith(_CLUSTER):
        return None, None
    return venue[len(_CLUSTER) :], stored.get("session_default_venue_by")


def _near_source(site: str, sources: list[Any], base: Any) -> Any:
    """The platform in use, else the login's own site, when its server says it
    is *site*."""
    from ..sites import row_for
    from ..source_context import same_deployment

    urls = (getattr(base, "gateway_url", None), getattr(base, "login_home", None))
    near = [s for url in urls for s in sources if same_deployment(s.url, url)]
    return next((s for s in near if row_for(s, base).site == site), None)


def _source_of(site: str, base: Any) -> Any:
    """The source called *site*, else the one whose server says that name.

    The near sources are asked first and one by one: a site that does not
    answer costs nothing when one of them is meant, and a name that several
    sources report means the near one.
    """
    from ..sites import site_sources

    sources = [source for source, _home in site_sources(base)]
    named = next((source for source in sources if source.name == site), None)
    return named or _near_source(site, sources, base) or _only_source_called(site, sources, base)


def _only_source_called(site: str, sources: list[Any], base: Any) -> Any:
    """The one source whose server says it is *site*, all sites asked."""
    from ..hpc_jobs import HpcSiteError
    from ..sites import inventory

    rows = inventory(base)
    found = [source for source, row in zip(sources, rows) if row.site == site]
    if len(found) == 1:
        return found[0]
    if len(rows) == 1 and _silence(rows[0]):
        return sources[0]  # its own error then says what is wrong
    raise HpcSiteError(_why_unknown(rows, [source.name for source in found]))


def _silence(row: SiteRow) -> str | None:
    """Why the site did not tell its name; None when it answered."""
    return row.next_step or row.error


def _why_unknown(rows: list[SiteRow], found: list[str]) -> str:
    if found:
        return f"is the name of several of your sites: {', '.join(found)}"
    silent = [f"{row.source}: {_silence(row)}" for row in rows if _silence(row)]
    if silent:
        return f"cannot be found, because not every site answered ({'; '.join(silent)})"
    return f"is not one of your sites ({', '.join(row.source for row in rows)})"


def _is_already_used(source: Any, base: Any) -> bool:
    """Whether *source* is the platform in use, or the login's own site after
    another platform was selected."""
    from ..source_context import same_deployment

    url = getattr(source, "url", None)
    if same_deployment(url, getattr(base, "gateway_url", None)):
        return True
    left = getattr(base, "bound_source", None)
    return bool(left) and same_deployment(url, getattr(base, "login_home", None))


def _venue_source(base: Any) -> Any:
    """The default venue's source; None to stay on the platform in use."""
    from ..hpc_jobs import HpcSiteError

    profile = getattr(base, "profile", "default")
    site, saved_by = _saved_site(profile)
    if site is None or saved_by == "login":
        return None  # the login's own site: in use, or left for another one
    try:
        return _source_of(site, base)
    except HpcSiteError as exc:
        problem = f"the default venue '{_CLUSTER}{site}' of profile '{profile}' {exc}"
        if saved_by == "user":
            raise R4Error(f"{problem}. {_WAY_OUT}") from exc
        print(f"note: {problem}; using the platform in use. {_WAY_OUT}", file=sys.stderr)
        return None


def _venue_config(args: Namespace) -> Config | None:
    if _named_for_this_command(args):
        return None
    from ..config import get_config
    from ..source_context import config_for_source
    from ..source_locality import display_url

    base = get_config()
    source = _venue_source(base)
    if source is None or _is_already_used(source, base):
        return None
    print(
        f"site: '{source.name}' ({display_url(getattr(source, 'url', None))}), your default venue; "
        "r4 --source NAME … chooses another",
        file=sys.stderr,
    )
    if hasattr(args, "site") and getattr(args, "workflow_command", None) != "trigger":
        args.site = source.name  # a printed command must name it
    config: Config = config_for_source(source, base)
    return config


@contextmanager
def default_venue(args: Namespace) -> Iterator[Config | None]:
    """Run a command at the default venue's site: every client it builds goes
    there. Yields that site's config, or None when the command stays where
    r4 is configured."""
    from ..config import using_config

    config = _venue_config(args)
    if config is None:
        yield None
        return
    with using_config(config):
        yield config


def _asked_site(site: str | None) -> str:
    """``'name' (url)`` of ``--site``, else of the site in use."""
    from ..config import get_config
    from ..sites import site_sources
    from ..source_locality import display_url

    for source, home in site_sources(get_config()):
        if source.name == site or (home and not site):
            return f"'{source.name}' ({display_url(source.url)})"
    return f"'{site}'"


@contextmanager
def naming_the_site(args: Namespace) -> Iterator[None]:
    """A not-found answer about an execution or a job says which site gave it."""
    try:
        yield
    except APIError as exc:
        named = getattr(args, "execution_id", None) or getattr(args, "job_id", None)
        if exc.status_code == 404 and named:
            exc.message = (
                f"{exc.message} (asked site {_asked_site(getattr(args, 'site', None))}; "
                "to ask another: r4 --source NAME …)"
            )
            exc.args = (exc.message,)
        raise
