# ADR-131: External data sources are read-only connectors behind one source record

**Status:** Accepted (2026-12-20, maintainer: "yes go ahead", on the design below). Waves S-1…S-7
in the alpha open-rows plan §4a, client lane
first. *2026-12-25: S-5 shipped (umrs #325, pin `ce9940bd`), so the CONSTITUTION §2 amendment of D-5 is in
force. The server lane stays off until a site sets `sources:` (S-7).*
**Date:** 2026-12-20
**Supersedes:** [ADR-115](115-project-media-browser.md) D-9 as a Nextcloud-only decision. Its
security mechanics (sealed custody, root confinement, EgressGuard, idempotent hashed imports) are
kept here and apply to every kind.
**Relates to:**
- ADR-015: the egress class.
- ADR-077: per-project storage binding, which is where a project's own objects live; that is not a
  source.
- ADR-099: web policy and `denied_networks`.
- ADR-115: intake (D-5, D-6) and provenance (D-2).
- ADR-128: D-1 (UMRS works without R4), D-2 (relay or direct transfers), D-4 (one shared UMRS client).
- Gap row D-78.

## Context

The maintainer, 2026-12-20: "nextcloud is not a standard source for r4/umrs but one of the capable
data sources. at last, users want to connect many places as a data source."

**What exists (verified at parent `4738921bc`, umrs `b2da6f13`):**
- ADR-115 D-9 designs one source kind, WebDAV for Nextcloud: a binding route, a `umrs-transfer`
  worker that alone can unseal the credential, a confined `PROPFIND` tree, and a `SOURCE_IMPORT`
  job.
- None of it is built. The provenance table already lists `nextcloud` among its `source_kind`
  values (`umrs/src/umrs/migrations/0142_object_provenance.sql`).
- The working path is a private partner demo's `nextcloud_fetch.py`, which runs on the
  researcher's machine:
  - an app password in the environment;
  - a WebDAV walk;
  - whole files in memory;
  - deduplication by size;
  - `FilesClient.upload_file` into the bucket, which fires the batch trigger.

  UMRS never talks to Nextcloud there.
- The CONSTITUTION §2 egress row carries a text-only amendment for WebDAV (2026-11-13). It is in
  force when ADR-115 S7 ships.

Designing each new place this way would repeat the binding, custody, egress review, routes,
clients and provenance for every kind. What users will connect next includes:
- other WebDAV stores;
- S3-compatible stores outside UMRS;
- HTTPS file servers and data repositories;
- SFTP on lab machines;
- later, cloud drives that use OAuth.

## Decision

**D-1. One source record for every kind.**
- A source has:
  - `id`, `kind`, `scope` (`project` or `user`; project scope is owner/admin only);
  - `base_url` and `root_path`, which bound everything it may read;
  - `host`, the one host it may reach;
  - `lane` (D-6);
  - a sealed credential (D-3), or none for public sources.
- Routes, the same for every kind:
  - `POST /umrs/sources`, `GET /umrs/sources`, `DELETE /umrs/sources/{id}`;
  - `GET /umrs/sources/{id}/tree?path=`;
  - `POST /umrs/sources/{id}/import`.
- The record lives in `umrs_db` (ADR-063). The credential flows one way and is never returned.

**D-2. A connector is a small, read-only adapter.**
- One interface in `umrs/src/umrs/sources/`:
  - `list(path)` returns entries: name, path, is_dir, size, remote version (ETag or mtime), content type;
  - `stat(path)`;
  - `open(path, offset)` returns a byte stream;
  - `checksum(path)` returns a remote hash where the protocol has one, else `None`.
- Adapters never write, move or delete on the remote.
- Every path is resolved under `root_path`, and traversal is refused before any request.
- Responses are size- and entry-capped. XML is parsed with `defusedxml`.
- A new kind is one adapter plus its tests against a stub server. It brings no new route, client
  or job type.
- First kind: `webdav` (Nextcloud, ownCloud and any RFC 4918 server; ADR-115 D-9's no-PHP rule
  holds). Next: `s3` (an S3-compatible store outside UMRS), `https` (plain file servers and
  repositories), then `sftp`.
- A generic `rclone` adapter, reaching many cloud drives, is a later decision. It is a large
  external tool, and OAuth refresh custody needs its own review.

**D-3. Credentials never reach R4, agents, browsers or the API process.**
- Every source secret is sealed (`umrs/src/umrs/security/seal.py`, X25519 envelope) to a recipient
  whose private key only `umrs-transfer` holds. This covers passwords, app passwords, tokens, S3
  keys and, later, OAuth refresh tokens.
- AAD binds the owner, source id, host and root.
- The ADR-077 key and the `umrs-infer` key are not reused.
- Agents and clients can list, browse and import by source id; they never see a secret.

**D-4. Every import lands through the intake.**
- An import is a durable `SOURCE_IMPORT` job with one child per file. Each child streams `open()`
  into the ADR-115 D-5 intake (native multipart, SHA-256 on the way, verify before ingest;
  D-75).
- An import is idempotent on (source, path, remote version, size), and only failed items retry.
- Provenance records the origin in `source_ref`:
  - `{kind, source_id, lane, remote_path, remote_version, remote_checksum}`;
  - `source_kind` is the generic `source_import`. `nextcloud` stays readable for old rows.
- De-duplication keys on SHA-256 only.
- Batches (D-6 there) and `on: ingest` triggers behave the same whatever the origin.
- Imports copy; nothing is mounted in place, so a run stays reproducible when the remote changes.
  A "keep in sync" source is a scheduled import of changed remote versions (later, D-8).

**D-5. Egress is site policy, not a rule change per kind.**
- `site.yaml` `sources:` lists the kinds the site allows and the exact hosts (or /32s) each may
  reach.
- Each host must also pass the ADR-099 web policy and `denied_networks`. A denied range is never
  widened, only pierced by an exact-host exception.
- Listing and `SOURCE_IMPORT` run only in `umrs-transfer`, under EgressGuard: pinned global-unicast
  sockets, a re-check on each redirect, and read-only methods per kind.
- With no `sources:` setting, the server lane is off.
- The CONSTITUTION §2 row's 2026-11-13 amendment is generalized from WebDAV to this (text only, in
  force when wave S-5 ships).

**D-6. Two lanes; the source record says which.**
- `server` lane (default where the site allows the host): `umrs-transfer` fetches. Imports can run
  unattended, started by an agent, a person or a schedule.
- `client` lane: for places UMRS cannot or may not reach (behind a VPN, an instrument PC, a host
  the site has not approved).
  - The researcher's machine runs the same adapters from the shared UMRS client (ADR-128 D-4):
    `r4 sources pull`, or `umrs` itself without R4 (ADR-128 D-1).
  - The credential stays on that machine, in the OS keyring or the environment. It is never sent to
    UMRS or the browser.
  - Bytes go through the same intake with `lane: client` in provenance.
  - It is not a storage credential handed to a client (CONSTITUTION §2): it is the user's own
    credential for their own remote, and it stays with them.
- Browsers show a client-lane source honestly: "available through the CLI relay".

**D-7. Clients are generic.**
- Verbs: `r4 sources add|ls|tree|import|pull|rm`.
- r4-web: a *Sources* tab beside *This computer* in `/app/media`.
- MCP tools for agents (`source_tree`, `source_import`).
- No client names a kind except in the add form.

**D-8. Later, not now:** scheduled sync, OAuth kinds, the `rclone` adapter, write-back to a
remote. Each needs its own decision.

## Consequences

- D-78 is restated as "external data sources through one connector design; WebDAV first". It is
  Implemented when the WebDAV kind works on both lanes with live receipts.
- That demo's workflow keeps working throughout. The client lane replaces `nextcloud_fetch.py`
  with streaming, hashing, resume and a recorded origin, and needs nothing on the hosts.
- Adding a kind later is an adapter wave plus a site setting. It needs no ADR unless the kind
  needs new custody (OAuth) or write access.
- Maintainer steps for the server lane:
  - the `umrs-transfer` keypair;
  - `sources:` in each site file in r4-ops, including the exact-host exception for the Nextcloud host;
  - a read-only service account and its app password, bound through `r4 sources add`;
  - converge.

## Alternatives considered

- **ADR-115 D-9 as written (Nextcloud only).** Rejected: each new place would repeat the
  binding, custody, egress amendment and clients.
- **Mount remotes into steps (FUSE, rclone mount).** Rejected: no verified bytes, no provenance,
  runs not reproducible, and egress from compute nodes.
- **Client lane only.** Rejected: an agent or schedule cannot import unattended, and the
  credential lives on workstations.
- **Server lane only.** Rejected: some places are reachable only from the researcher's network,
  and the alpha would wait on host steps.
