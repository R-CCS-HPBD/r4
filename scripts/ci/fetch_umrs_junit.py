#!/usr/bin/env python3
"""Fetch UMRS-org's JUnit artifact for one umrs commit (U4-f soak).

Finds the newest ``junit-r4-ext`` artifact (or ``--name``) whose workflow run
built ``SHA`` on UMRS-org/umrs and unzips it into ``OUT_DIR``. UMRS-org/umrs is
public, but artifact downloads still need a token: ``GH_TOKEN`` (the r4 job's
own token is enough). Stdlib only, so the runner needs no ``gh``.

Usage: python scripts/ci/fetch_umrs_junit.py SHA OUT_DIR [--name junit-r4-ext]
"""

from __future__ import annotations

import io
import json
import os
import sys
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

API = "https://api.github.com/repos/UMRS-org/umrs/actions/artifacts"


def _get(url: str) -> bytes:
    request = urllib.request.Request(url)
    request.add_header("Accept", "application/vnd.github+json")
    token = os.environ.get("GH_TOKEN", "")
    if token:
        request.add_header("Authorization", f"Bearer {token}")
    with urllib.request.urlopen(request, timeout=60) as response:  # noqa: S310 (fixed https host)
        return response.read()


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):  # noqa: ARG002 (keep the 302 for us)
        return None


def _download(url: str) -> bytes:
    """The archive URL answers 302 to blob storage, which rejects the API
    token urllib would forward: read the Location, fetch it without auth."""
    request = urllib.request.Request(url)
    request.add_header("Authorization", f"Bearer {os.environ.get('GH_TOKEN', '')}")
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        with opener.open(request, timeout=60) as response:  # noqa: S310 (fixed https host)
            return response.read()
    except urllib.error.HTTPError as redirect:
        if redirect.code not in (301, 302, 303, 307, 308):
            raise
        location = redirect.headers["Location"]
    with urllib.request.urlopen(location, timeout=120) as blob:  # noqa: S310 (the API's blob URL)
        return blob.read()


def pick(artifacts: list[dict], sha: str) -> dict | None:
    """The newest unexpired artifact built from ``sha``."""
    matching = [
        a
        for a in artifacts
        if not a.get("expired") and (a.get("workflow_run") or {}).get("head_sha") == sha
    ]
    return max(matching, key=lambda a: a.get("created_at") or "", default=None)


def fetch(sha: str, out_dir: Path, name: str) -> Path | None:
    listing = json.loads(_get(f"{API}?name={name}&per_page=100"))
    artifact = pick(listing.get("artifacts", []), sha)
    if artifact is None:
        return None
    out_dir.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(io.BytesIO(_download(artifact["archive_download_url"]))) as archive:
        archive.extractall(out_dir)
    return next(out_dir.glob("*.xml"), None)


def main(argv: list[str]) -> int:
    args = [a for a in argv[1:] if not a.startswith("--name")]
    name = next((a.split("=", 1)[1] for a in argv[1:] if a.startswith("--name=")), "junit-r4-ext")
    if len(args) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    found = fetch(args[0], Path(args[1]), name)
    if found is None:
        print(f"::warning::no {name} artifact on UMRS-org/umrs for {args[0]}")
        return 1
    print(found)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
