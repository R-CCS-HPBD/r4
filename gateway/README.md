# The edge — NGINX + auth sidecar

**Status (2026-09-22, corrected 2026-10-18):** this directory is the
external HTTP entry point in front of UMRS. ADR-059 (Accepted 2026-09-22)
declared it **UMRS's edge process**: edge and server together are the single
trusted gateway, and the design carries HTTPS control plane + ZeroMQ data
plane (gap rows D-01/D-02 Implemented by design amendment in
[../docs/R4-UMRS-GAP-ANALYSIS-2026-09-22.md](../docs/R4-UMRS-GAP-ANALYSIS-2026-09-22.md)).
It is deployed on every profile and never bypassed. It must remain stateless
(CONSTITUTION §1.5). (This paragraph said the edge was not a design component
and its future was the open decision D-01/D-02.)

## What it does

- **Authentication**: NGINX `auth_request` to the sidecar, which validates
  bearer JWTs locally (site tokens, admin-issued HS256 or OIDC RS256),
  returns `X-User-ID` / `X-Project-ID`, and refuses the dev secret outside
  development/test.
- **Routing**: `/gw/<family>/*` → UMRS `/umrs/<family>/*` (llm, rag, mcp,
  skills, endpoints, jobs, models, knowledge, catalog, companion, sessions,
  workflows, loops, …). UMRS owns endpoint discovery and the LLM proxy.
- **Rate limiting** per route class (LLM, upload-heavy, general).
- **Files**: `/gw/files/upload` streams to UMRS; `/gw/files/download/*` is
  validated by the sidecar and served via X-Accel-Redirect — presigned S3
  URLs never leave the platform.
- **ZeroMQ session bootstrap**: on JWT login the client obtains a
  session-CURVE credential through UMRS (`/umrs/zmq/session`) so direct-TCP
  ZeroMQ traffic is authenticated (ZAP) and encrypted.
- **Audit** to Postgres (`gateway_audit_log`).
- **Health**: `/health` is the gateway's own liveness (static 200, never
  asks the backend); `/health/backend` is 200 only when this gateway's UMRS
  answers its `/health`, else 503 — the probe for "is the platform
  serving"; `/ready` is aggregate readiness (sidecar + UMRS `/readiness`);
  `/health/ready` is the sidecar's own liveness. *(2026-10-30, issue #634:
  this line called `/health/ready` the aggregate; the rows and the reasoning
  are in [docs/architecture/design/apis.md §2](../docs/architecture/design/apis.md).)*
- **Public service-model badge** (2026-11-07): `/status/models.json` is a
  shields.io endpoint JSON (`label` "models", e.g. `6/6 up`), anonymous,
  GET/HEAD only, its own rate-limit zone, a 30 s micro-cache, and no client
  header, body or query string forwarded to UMRS
  (`/umrs/status/service-badge`). Contract and the anonymous exception:
  [ADR-106 amendment 2026-11-07](../docs/adr/106-amendment-2026-11-07-public-service-badge.md).
  The public README consumes only #796's address-free `<site>-models.json`
  publication, never this gateway's URL (D-7, 2026-11-10).

```
r4 ──HTTPS + JWT──▶ NGINX :8080 ──auth_request──▶ sidecar :8081
                       │
                       └──/gw/* → UMRS HTTP sidecar (/umrs/*) → mini-RiVault (LiteLLM → vLLM), S3, Postgres
```

The standalone A2L service (`:8002`) no longer exists — A2L is the bounded
module `umrs.a2l` (ADR-034). The Python gateway package was removed on
2026-09-11 (ADR-014).

## Layout

```
gateway/
├── nginx/           # nginx.conf, conf.d/server.conf (route table), Dockerfile, entrypoint
├── sidecar/         # main.py (FastAPI: /validate, /validate-optional, /audit, /health), site_tokens.py, console_login.py, Dockerfile
├── tests/           # sidecar contract + security tests (30)
└── k8s/             # Kubernetes manifests
```

The R-CCS sites deploy the gateway with Ansible, which is kept in the
development repository and is not part of the public tree (there an Apache
HTTPS reverse proxy on port 443 fronts NGINX). With the public repository,
deploy with [deploy/standalone](../deploy/standalone/README.md) or your own
tooling, and build the images from `gateway/nginx/Dockerfile` and
`gateway/sidecar/Dockerfile`.

## Environment

| Variable | Default | Description |
|---|---|---|
| `GATEWAY_PORT` | `8080` | NGINX listen port |
| `UMRS_HOST` / `UMRS_PORT` | `umrs` / `8000` | UMRS HTTP sidecar upstream (per-cluster ports on umrs-front) |
| `SIDECAR_HOST` / `SIDECAR_PORT` | `sidecar` / `8081` | Auth sidecar |
| `JWT_SECRET`, `JWT_ALGORITHM` | dev secret / `HS256` | Must be set to a real secret when `GATEWAY_ENVIRONMENT` is `staging` or `production`, also beside a provider key set (`JWT_JWKS_URL`); not needed with `JWT_LEGACY_HS256=refuse` |
| `GATEWAY_ENVIRONMENT` | `development` | Sidecar mode |
| `GATEWAY_ALLOW_INSECURE_DEV_AUTH` | unset | Dev/test only |
| `DATABASE_URL` | — | Audit log database |
| `S3_ENDPOINT`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` | — | Internal download validation |

### Token classes

UMRS reads the same settings with the same meaning; give both the same
values. Every default keeps the behaviour of a gateway without them, and a
misspelt value stops the start.

| Variable | Default | Description |
|---|---|---|
| `JWT_SITE_KEYS_FILE` | unset | Public Ed25519 keys of this site: `{"keys": [{"kty": "OKP", "crv": "Ed25519", "kid": "…", "x": "…"}]}`. A private key in the file stops the start |
| `JWT_SITE_NAME` | unset | The site's configured name, compared with the token's `aud`; a comma-separated list for one server with several venues |
| `JWT_SITE_ISSUER` | unset | The token's `iss`. Set key file, name and issuer together or not at all |
| `JWT_SITE_MAX_TTL_SEC` | `2678400` (31 days) | Longest accepted lifetime (`exp - iat`) in seconds: above 0, at most ten digits |
| `JWT_LEGACY_HS256` | `accept` | Tokens checked with `JWT_SECRET`: `accept`, `report` or `refuse`. SAML browser sessions are of this class |
| `JWT_IDP_DIRECT` | `accept` | Identity provider tokens presented here: `accept`, `report` or `refuse` |
| `JWT_IDP_CLIENT_IDS` | unset | Comma-separated client ids whose provider tokens are taken here |
| `JWT_IDP_CLIENT_CHECK` | `off` | `report` or `enforce`: the provider token's `cid` (its `aud` when it has no `cid`) must be in that list; of several values, every one. Both need a list |

- **Site tokens** (ADR-137):
  a token whose header has `typ: umrs-site+jwt` is judged by the `JWT_SITE_*`
  settings alone. Each of its three parts must be unpadded base64url in its one
  canonical spelling, else `bad_signature`. A refusal is a 401 with the reason
  (for example `wrong_site`, `expired`, `site_tokens_disabled`): in
  `X-Auth-Error` from the sidecar, as `code` in the JSON body from nginx.
- **Key rotation:** put the next key beside the present one. The file is read
  again when a token names an unknown `kid` and the file has changed, at most
  once every 30 seconds. Restart the sidecar to drop a removed key. Mount the
  file's directory, not the file, so that a replaced file is seen.
- **`report`** accepts the token and logs one `token_report` line per user and
  minute, never the token.
- **Provider keys** are downloaded at most once every 30 seconds. When they
  cannot be read, a token that needs them gets a 503 with
  `idp_keys_unavailable`; keys already loaded stay in use.
- **Web login** (`/auth/web-login`) sets no cookie for a disabled account, nor,
  with `GATEWAY_PROJECT_MEMBERSHIP=enforce`, for a caller without any live
  project (`live` and `enforce` read the live record). When UMRS cannot be
  reached the cookie is set, and each request asks again.

### Console login at the login issuer

By default the web console signs in with a pasted token. With these two
settings it signs in at the login issuer of the institution instead (ADR-137);
the form is then gone and a posted token gets a 403 `paste_login_off`.

| Variable | Default | Description |
|---|---|---|
| `CONSOLE_LOGIN_ISSUER_URL` | unset | The issuer's login path, for example `https://login.example.org/umrs`. The person's browser and this sidecar must both reach it |
| `CONSOLE_LOGIN_CALLBACK_URL` | unset | This gateway's `https://…/auth/web-login/callback`, letter by letter as `console_callback` of the site in the issuer's settings |

Set both or none, together with the `JWT_SITE_*` settings and one
`JWT_SITE_NAME`; both are https addresses, and the callback has no path before
`/auth/web-login/callback`. SAML cannot be on beside it. Anything else stops the
start.

**Give the console a host name of its own**, for this one site and nothing else.
A page can read the address of another page of its host, and the way back has the
code in its address. The issuer refuses two consoles on one host, and a console
on the host of the login path when it serves several sites. What else is served
on the host only the operator can see.

- The browser goes to the issuer from `/auth/web-login/start` and comes back to
  `/auth/web-login/callback` with a code for one use. Its secret stays in the
  cookie `__Host-r4-console-login` for at most ten minutes; without it the code
  is refused, and used up at the issuer. `/auth/web-login/start` begins a login
  only from a page of the console itself; opened in another way (a link on
  another site, a typed address) it shows the login page with its link. The
  code is the only secret in an address. The logs of NGINX and
  of the sidecar leave it out, also when NGINX answers itself (429, 5xx), and the
  path has no trace span. NGINX writes no error line for this path. A web server
  in front of the gateway has to leave the query out of its own logs.
- NGINX limits these pages per client address to 90 a minute after a burst of 90
  (a login takes three requests), apart from the limit for posted tokens (6 a
  minute after a burst of 10).
- The sidecar redeems the code for a site token, checks it like any site token,
  asks for the live record as below, and sets the session cookie (`Secure`,
  `HttpOnly`, `SameSite=Strict`). The cookie ends with the token, at most an
  hour later; then the console asks the person to sign in again.
- A refusal is a page with the reason in `X-Auth-Error` (for example
  `second_factor_required`, `account_absent`, `not_started`) and an
  `auth.failed` audit row.

## Tests

```bash
cd gateway && pip install -r sidecar/requirements.txt && pytest tests/
```

See also [ADR-003](../docs/adr/003-three-component-gateway.md),
[ADR-014](../docs/adr/014-python-gateway-retirement.md),
[GATEWAY_SIDECAR_BOUNDARY.md](../docs/architecture/boundaries/GATEWAY_SIDECAR_BOUNDARY.md).
