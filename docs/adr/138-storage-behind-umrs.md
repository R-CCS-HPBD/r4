# ADR-138: The object store stays behind UMRS; direct access is off until a site chooses it

**Status:** Proposed (2026-12-26; D-1 to D-3 ship with this record, D-4 to D-7 are open)
**Date:** 2026-12-26
**Relates to:** [ADR-128](128-umrs-client-and-r4-separation.md) (D-2, relay and direct), [ADR-077](077-per-project-external-storage-binding.md) (stores of a project), [ADR-080](080-one-access-guard-shareable-resources.md) (sharing), [ADR-105](105-umrs-agent-capability-layer.md) (agent operations), gap rows D-16, D-17, D-37

## Context

UMRS owns storage. Clients move files through it (relay), or, where a site
allows it, with a short-lived URL for one object (direct, ADR-128 D-2).

The web server in front of the gateways had a third way. It forwarded every
request that carried an S3 signature header to the object store, whatever the
site had chosen. That way was made for clients that hold a storage key. New
keys are no longer handed out (D-16), but the way stayed open, also where the
web console was closed.

An HPC center that brings its own object store or database often wants only
the UMRS server to reach it. UMRS is also meant to be the interface of HPC
for AI agents: an agent should need one login and one address, and no key.

## Decision

- **D-1. Closed by default.** `umrs_front_storage_edge` says whether the web
  server forwards requests to the object store. `closed` (default): never.
  `key_holders`: requests signed with a storage key in their headers. Any
  other value stops the deployment before a change. The setting does not
  depend on `umrs_front_edge_exposure`, which is about the web console.
- **D-2. The advertised address follows the setting.** The deployment gives the
  server a store address to name to clients only with `key_holders`.
- **D-3. `key_holders` is for old clients only.** It gives no new keys, and it
  is removed when no client needs it.
- **D-4. Direct transfer is each site's `data_transfer`** (ADR-128 D-2), not a
  second setting. When the web server is to carry such URLs,
  `umrs_front_storage_edge` gets a value for it, and the deployment refuses a
  site whose setting and the web server disagree. Signed URLs must not be
  written to the web server's logs. **Not built:** until then the web server
  serves no signed URL with either value, so a site cannot yet choose direct
  transfer through it, and must not name it as its `client_endpoint`.
- **D-5. A center's stores are reached by the UMRS server only.** The center
  gives UMRS one account for a project. Members work through UMRS. Direct
  access to such a store needs its own setting on the binding and the
  center's agreement; without both it is refused. A database is never direct.
- **D-6. UMRS decides access; database accounts limit services.** Each service
  gets its own database account with the rights it needs. An account never
  stands for a person. Sharing in a project or circle stays a decision of
  UMRS (ADR-080), so separate service accounts do not affect it.
- **D-7. A check that cannot read refuses.** Before a service gets a limited
  account, each protection that depends on a database read must refuse when
  the read fails.

### Why

One door gives one place for access checks, quota and records. A shared bucket
is shared by UMRS, so it works through UMRS and not with a person's own key.

## Consequences

- Upload, download, workflows, search and sharing through UMRS are unchanged.
- Older commands that need a storage key stop working through the web server.
  Such a request gets the web server's 404, or the answer of the page that
  has this path. A client profile made while the store's address is not
  advertised guesses `http://<server>:9000` instead: the request times out, or
  goes unencrypted where that port is reachable. The client must stop guessing
  before this is applied to a host whose store port is reachable.
- Files pass through the UMRS host. A site with very large transfers can
  allow direct transfer once D-4 is built.
- The setting covers the web server only. The store's own port is protected
  by its listen address and the host's firewall.
- Behind UMRS says who connects, not where data is kept. A rule that data must
  not leave a center needs its own decision.

## Alternatives Considered

- **Use `umrs_front_edge_exposure`** — rejected: a site may want the console
  open and the store closed, or the reverse.
- **Remove the route without a setting** — rejected: a deployment with old
  clients needs time to move them.
- **One database account per person** — rejected: it would put a second access
  system beside UMRS and make sharing harder.

## Rollout-status (2026-12-26)

- D-1, D-2, D-3: in the deployment role, with tests on rendered files and on a
  running web server (`tests/test_gateway_topology.py`,
  `tests/test_login_issuer_wiring.py`). Not yet applied to a deployment.
- D-4 to D-7: open.
