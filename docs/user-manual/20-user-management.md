# 20. User & Access Management

> **Need the short version?** See the [user management overview](user-management-overview.md) for the administrator and user steps.

This chapter covers user enrollment, token management, Slurm account binding, and project membership.

> **New to user onboarding?** See [Chapter 0 — Account Creation & Onboarding](00-onboarding.md) for the step-by-step walkthrough that combines admin and user instructions in one place.

## UMRS and R4 ownership

UMRS owns user management, projects, authorization, quotas, and storage. The `umrs-server admin` operations below manage those UMRS-owned resources directly; R4 remains the optional agent client.

R4 already provides the assisted submission path for sites whose HPC access mode is `user_account`. For a signed run intent, `r4 workflow trigger` with `--site SITE` prepares and verifies the intent, shows its summary, and asks for terminal confirmation before signing and submitting through your own HPC account. A plain R4 trigger that receives `hpcaccess.signature_required` enters the same flow and always asks for terminal confirmation. See [Triggering a Workflow](09-workflows-jobs.md#triggering-a-workflow) and [Run work](31-own-hpc-accounts.md#317-run-work) for the existing workflow and HPC-account instructions. The separate standalone-UMRS limitation remains: standalone `umrs workflow run` is not this R4-assisted signed submission path and does not yet submit through a person's own HPC account.

## Admin CLI

All administrative tasks use `umrs-server admin` on the UMRS host:

```bash
umrs-server admin --help
```

A full development checkout requires Python 3.11 or newer. The installable r4
client supports Python 3.10 or newer.

## User Lifecycle

### Add a User

```bash
# Basic user creation
umrs-server admin user add alice --project team-alpha

# Create user with immediate token
umrs-server admin user add alice --project team-alpha --issue-token

# Create with specific role
umrs-server admin user add alice --project team-alpha --role admin
```

### List Users

```bash
umrs-server admin user list
umrs-server admin user show alice
```

### Disable / Enable / Delete

```bash
umrs-server admin user disable alice
umrs-server admin user enable alice
umrs-server admin user delete alice
```

**Disabling ends what the account holds (2026-10-22, RS-0 S-2).**
`disable`, `delete` (soft, `--purge`, `--deprovision`) end the account's work on
this site, as one audited event (`audit_events.event = 'account.cascade'`):

- every lease the user holds on this site is revoked; the inference proxy and
  the venue rail refuse it at once;
- the user's remote sessions end at their next status check (about 5 s), through
  the revoked lease;
- the user's planned, queued and running jobs on this site are cancelled
  (durable cancel; a running Slurm job is not killed);
- the user's CURVE/ZMQ sessions end at the server's next keystore sweep (60 s);
- the user's tokens stop working at the gateway within 30 s
  (`GATEWAY_MEMBERSHIP_CACHE_TTL_SEC`), admin tokens included: every request
  gets 403 with the code `account_disabled`. This needs
  `GATEWAY_PROJECT_MEMBERSHIP=live` (the deploy default) or `enforce`; under
  `token` the gateway looks nothing up, and a token works until it expires.
  A disabled admin's JWT is also refused by the UMRS admin routes
  (`umrs-server admin endpoint|session`). `enable` restores both within the
  same 30 s. An account that signs in through the IdP is matched by its
  `oidc_subject`, and a disable holds while the `users` table is unreachable
  (the JSON record is read first). *(2026-10-23, ADR-097 Amendment D-8.)*

The command prints what it ended. It needs the site database (the same
`DATABASE_URL` / `DB_*` / `POSTGRES_*` environment the server uses, so run it
in the server container). Without one it says so, and the server's account
sweep (below) does the same within a minute.

The site's only enabled admin cannot be disabled or deleted: make another
account admin first (`set-role <name> admin`).

**Account sweep.** Every UMRS server re-checks, every
`UMRS_ACCOUNT_SWEEP_SEC` seconds (default 30, at most 60), the owners of the
live leases on its site: a disabled account gets the cascade above. Under
`UMRS_PROJECT_MEMBERSHIP=enforce` (set it together with the gateway's
`GATEWAY_PROJECT_MEMBERSHIP=enforce`), a lease in a project the owner is no
longer a member of gets the project-scoped cascade too; admin and service
accounts are never swept out of a project. `UMRS_ACCOUNT_SWEEP_ENABLED=false`
turns the sweep off.

### Set Roles

```bash
umrs-server admin user set-role alice admin
umrs-server admin user set-role alice user
```

## One Login for Every Site

Where your sites have a login issuer, people log in at your institution's identity
provider or with a security key, and need no token from you. Each site still
decides by its own user record. At every site where the person works:

```bash
umrs-server admin user add alice --project team-alpha
umrs-server admin user set-oidc-subject alice SUBJECT   # without a subject: unlink
```

`SUBJECT` is the person's identifier at the identity provider. A record that is
missing, disabled or not linked gives no token for that site, and r4 tells the
person which of the three it is. A site token names the projects of the record and
no others, so give every record a project. After a change of the link or the role,
the person runs `r4 auth refresh`; without it, the change comes with the next token,
within an hour.

Disabling the account at a site ends new tokens for that site at once. To end every
login of a person, or to add or remove a security key, use the issuer's own
commands. They are in the
administrator guide.

## Token Management

### Generate Admin Token

For UMRS direct access (umrs), `generate` requires a token `NAME`:

```bash
umrs-server admin token generate ops-token
```

The token command supports `generate NAME`, `generate-jwt`, `list`, and
`revoke NAME`. Opaque tokens created with `generate` are for the ZMQ control
plane; use `generate-jwt` for Gateway/r4 HTTP authentication.

### Generate JWT

For Gateway/r4 authentication where the sites have no login issuer:

```bash
umrs-server admin token generate-jwt \
  --user alice \
  --project team-alpha \
  --days 30
```

Output shows `sub`, `project_id`, `roles`, `gateway` and `expires` — verify before distributing.

**Gateway URL in the token (2026-10-03).** Both `token generate-jwt` and
`user add --issue-token` embed the public gateway URL as the `gateway_url`
claim: `--gateway-url URL` when given, else `UMRS_PUBLIC_GATEWAY_URL`, which
your deployment sets in each site's server container (e.g.
`https://gateway.example.test/front`). Mint inside the site's container —
`podman exec <server-container> umrs-server admin token generate-jwt ...` — and
the user needs only `r4 auth login --api-key TOKEN`; the printed login line
says so. `--no-gateway-url` leaves the claim out; the login line then carries
`--gateway-url https://HOST/SITE` for you to fill in. One URL rule holds for
`--gateway-url`, `UMRS_PUBLIC_GATEWAY_URL` and the deployment's `.env` line:
`http(s)://HOST[:PORT][/PATH]` from letters, digits and `. _ ~ / -` only (no
user:password, query, fragment, space or shell character), trailing slash
dropped. An explicit `--gateway-url` outside it, or the literal example
`https://HOST/SITE`, exits 2 before anything is created; an env value outside
it is ignored with a warning. `user add` without `--issue-token` prints the
`generate-jwt` command that mints the same token (`--projects P1 P2` for
several projects, `--profile` forwarded), every value shell-quoted.

*2026-11-24 (S-D47c, DEC-D47):* a server that mints for several venues takes
`--venue VENUE` on both commands: the claim then comes from
`UMRS_<VENUE>_PUBLIC_GATEWAY_URL` (VENUE upper-cased, any character other than
A–Z/0–9 becomes `_`, so `octopus` reads `UMRS_OCTOPUS_PUBLIC_GATEWAY_URL`),
before `UMRS_PUBLIC_GATEWAY_URL`. When the venue line is set but breaks the
URL rule, the token carries no URL (never another venue's). `--gateway-url`
and `--no-gateway-url` still win. Without `--venue` nothing changes, so a
stand-alone with one URL mints as before.
*Corrected 2026-11-24 (S-D47c review):* an unset venue line falls back to
`UMRS_PUBLIC_GATEWAY_URL` (with a note on stderr) only when no other
`UMRS_<VENUE>_PUBLIC_GATEWAY_URL` is set, i.e. on a true single-URL server.
Where other venues' lines are set (every umrs-front container sees them all
through `env_file: .env`, and the converge removes a line that breaks the URL
rule) the single URL is some venue's own, so the token carries no URL; a
warning names the set lines and asks for `--gateway-url https://HOST/SITE`
(replaced by the venue's URL) or the missing line. Earlier text said the
single URL was always used.

### List and Revoke Tokens

```bash
umrs-server admin token list
umrs-server admin token revoke <token-name>
```

`revoke` names an opaque token created with `generate NAME`; it does not revoke
a stateless JWT by its contents. Keep distributing JWTs with deliberate expiry
and use the account/session controls above when access must end immediately.

## Slurm Account Binding

Every user who provisions endpoints needs a Slurm account:

```bash
# Set user's Slurm account
umrs-server admin user set-slurm-account alice my-slurm-project

# List available Slurm accounts
umrs-server admin slurm accounts
```

> **Important:** Users cannot provision endpoints without a configured Slurm account. The Gateway forwards `X-User-ID` to UMRS, which resolves the user's account and passes `--account=` to sbatch.

> **Note (2026-11-08; admission amended 2026-12-02):** the Slurm account is *attribution* (which allocation is charged). It does not choose the login a job runs under. That is now declared per site in `scheduler.hpc_access` ([ADR-112](../adr/112-user-hpc-accounts-gated-delegation.md) D-1, D-2), and the older per-user SSH delegation (`slurm_delegation: per_user_ssh`) is retired. There is no fallback from one login to another: work that cannot run under the site's declared identity is refused with an `hpcaccess.*` code. The current personal-service-account fronts admit every verified project plus the default bucket:
>
> ```yaml
> scheduler:
>   hpc_access:
>     modes_allowed: [service_account]
>     default_mode: service_account
>     service_account:
>       login: <operator-account>     # must equal extra.ssh_user
>       personal: true
>       consent_ref: ""               # empty = interim
>       allowed_projects: ["*", "default"]
> ```
>
> `*` is a reserved entry for every verified project, including projects
> created later; it is not general glob matching. Keep `default` explicit for
> the default bucket. An empty list remains admins-only when consent is empty.
> Admission does not activate a missing uploaded-code lane or change artifact
> ACLs. Growth is bounded at registration by ADR-051 D-1a: **30 active owned
> projects per account** (five until 2026-12-04) across the shared registry (see chapter 5).
>
> Registering your own HPC account, and what UMRS can and cannot do with it: [chapter 31](31-own-hpc-accounts.md). On a site that offers `user_account`, use the ADR-112 gate flow rather than the retired per-user SSH enrolment:
>
> ```bash
> r4 hpc add <site>
> r4 hpc verify <site> --login <login>
> r4 hpc link --project <project> --site <site> --account <allocation>
> ```

## Project Membership

```bash
# Add user to a project
umrs-server admin user add-to-project alice team-beta

# Remove from project
umrs-server admin user remove-from-project alice team-beta
```

**No new token needed (2026-10-22).**
The gateway checks the project of each request against the user's *live*
memberships: the projects in this record plus the projects the user owns.
A change takes effect within 30 s (`GATEWAY_MEMBERSHIP_CACHE_TTL_SEC`), with
no new token. The user's next `r4 auth login` lists the new project, and
`r4 project switch <id>` acts in it.

The setting is `GATEWAY_PROJECT_MEMBERSHIP` on the gateway sidecar:

| Value | Behaviour |
|---|---|
| `token` | The old behaviour: only the token's project. No lookup, so a disabled account's token works until it expires. |
| `live` | The deploy default. Any live membership may be selected. |
| `enforce` | The token's own project must also be a live membership. |

Under `live`, a removed user keeps only the token's own project until the
token expires. Under `enforce`, removal takes effect at once.

**Removal ends the user's work in that project (2026-10-22, RS-0 S-2).**
`remove-from-project` revokes the user's leases in that project, ends their
remote sessions there and cancels their jobs there, as one audited event. The
user's other projects are untouched. Nothing is ended when the user still has
access to the project: an admin or service account, or the project's owner.

*Correction (2026-10-22):* before RS-0 the admin CLI wrote only the user's JSON
file, while the server reads the `users` row first, so a disable or a
membership change made with the CLI reached the server only at its next
restart (not within 30 s). The CLI now writes the row too.
`UMRS_ADMIN_CLI_DB=off` restores the JSON-only behaviour.

Refusals reach the client as JSON 403s:
- `project_not_member`: the requested project is not one of the user's memberships.
- `project_membership_revoked`: `enforce` only; the token's own project is no longer a membership.

When UMRS cannot be asked, the client gets a 503 `membership_unavailable`.

**The ZMQ rail (2026-10-22, ADR-097 Amendment D-7).** r4's DIRECT and
HPC_LOCAL modes send commands over ZMQ, not through the gateway. UMRS
applies the same rule there, at its command dispatcher. The setting is
`UMRS_ZMQ_PROJECT_MEMBERSHIP` on the UMRS server, with the same three values.
Its default is `live`. The session's token projects stand in for the
token's project. The refusals are JSON error replies with the same codes.
Admins act in any project.

## Circles (2026-10-05 — supersedes the 2026-10-03 groups)

Circles are **project-scoped** cells — the boundary that keeps the
contexts of works apart inside one project and the smallest addressable
sharing audience (`circle:<project>/<id>`) in the access lists of
shareable resources (endpoints, knowledge graphs, scientific catalogs,
workflows, buckets, RAG corpora — see §06, §09, §13). Superseded
`group:<id>` entries admit no one and are rejected on writes.

```bash
r4 circle enter proj-a                      # join a project: your personal cell
r4 circle mine                              # my circles + derived project list
r4 circle list proj-a                       # circles of one project
r4 circle create proj-a team-x              # named cell (needs affiliation)
r4 circle members proj-a team-x
r4 circle member-add proj-a team-x bob      # owner / circle-admin / project-owner / admin
r4 circle member-add proj-a team-x cleo --role admin
r4 circle member-remove proj-a team-x bob
r4 circle retire proj-a team-x              # owner-or-admin tombstone
```

The same reads and roster writes ride the console: `/circles [project]`
lists, `/circles <project> <id>` (or `/circles members <p> <id>`) shows a
circle's accounts, and `/circles enter|create|add|remove …` mints cells and
moves accounts in and out (2026-10-19; retire stays CLI-only).

Rules of the model (enforced by UMRS at `/umrs/circles`):

- **Personal cell**: `circle_id == your user id` is your private context
  in that project — creating it IS entering the project (casual, any
  verified user). It never gains other members.
- **Roster ladder** (four-rung, ADR-086 amended 2026-10-19): the circle
  owner, any `role=admin` member, the containing **project's owner**, or a
  platform admin adds/removes members; retire stays
  circle-owner-or-platform-admin — the project-owner rung covers the
  roster only, never lifecycle. Membership is presence-only (no expiry,
  no nesting, no cap).
- **Multi-membership**: a user joins any number of circles — every
  membership counts when an access entry `circle:<proj>/<id>` is checked.
- **Retire is a tombstone, not a delete**: retired circles stop resolving
  immediately — every access list that named the circle silently stops
  admitting (the row is kept for audit). Retired circles cannot grow.
- Propagation is live: membership changes take effect at the next access
  decision (at worst a minute on the LLM routing cache); no converge.
- Only an **admin** creates a circle for another user (`--for-user`).

## The demo account (2026-12-04)

Each front (rccs, ai4s, bdrt, octopus) keeps one shared account named
`demo_user` for demonstrations and for checking the platform the way a normal
user sees it. The converge creates it; nobody adds it by hand.

**What it is.**

- Role `user`, never `admin`. The converge sets any other stored role back to
  `user`, and it never mints a token with a role override.
- A member of one project of its own, `demo-commons`
  (`umrs_front_demo_user_project`), and not of `default`. The converge
  creates no row in the projects table: a project id listed on the user
  record is a live membership without one. That leaves the id unowned until
  someone registers it; see "Limits of the demo project" below.
- One record per front. The four records are separate; disabling one does not
  disable the others.

**What it may do.** What any role-user account may do in its project:

- list and run the system workflows;
- upload its own workflows (user scope) and run them where the site's
  uploaded-code lane is on (rccs, ai4s and bdrt today; not octopus);
- create buckets named `demo_user.demo-commons.<alias>`;
- start its own inference endpoints (system-tier endpoints need an admin).

It cannot administer users or publish system-scope workflows, and the converge
gives it no other membership. It can register new projects of its own (next
paragraph).

**Limits of the demo project.** `demo-commons` groups the account's work; it
is not a security boundary.

- The id is unowned until someone registers it. Any signed-in account can
  register a free id (`r4 project register`, `POST /umrs/projects`) and
  becomes its owner, and that includes whoever holds the demo token. The owner
  of `demo-commons` can retire it, which ends `demo_user`'s membership on
  every front (the four fronts share one projects table), and can change its
  data class.
- `demo_user` can register further projects, up to the per-account limit
  (`umrs_front_active_projects_per_user_max`, 30 on umrs-front), own them and
  act in them.
- The converge reads the user record only. It does not see the projects
  table, so it still passes when the row exists, whoever owns it, and when the
  row is retired.

To close the first point, the maintainer registers the id once from an admin
account, before the first token is handed out. One registration covers the
four fronts:

```bash
r4 project register demo-commons --name "Demo commons"
```

Run again from the same admin account, the command returns the existing
project; an account that is neither its owner, a member nor an admin gets
"already taken". The row counts toward the registering account's project limit
and takes the deployment's default data class (`sensitive` unless
`UMRS_PROJECT_DEFAULT_DATA_CLASS` says otherwise). The converge does not do
this step: it would need an admin credential for the API, and a converge mints
none.

**Risk — read before handing out a token.** The token is shared, so it
identifies nobody. Anyone who holds it can:

- upload code that then runs on the cluster under the site's service account
  (on rccs that is the operator's own login), because the service account
  admits every project. On ai4s (RIKYU), where everyone else must use their
  own account, `demo-commons` is the one listed project: its work runs under
  the site's platform login and is charged to the site's Slurm account
  (since 2026-12-04);
- start GPU endpoints. There is no per-user cap on endpoints or GPUs.

So keep tokens short (the default is 7 days, the converge refuses more than
30), hand them to named people only, and disable the account when no
demonstration is running. A governance quota on `demo-commons` limits its
workflows and endpoints; none is set by default.

**How the converge keeps it** (`deploy/ansible/roles/front_end/tasks/demo-user.yaml`).
On every converge, for each front in `umrs_front_clusters`: read the account
(`user show`), create it only when it is missing, put its role back to `user`,
and add `demo-commons` when it is not listed. Check mode only reads and reports.
A converge never mints a token and never re-enables a disabled account.

| Variable | umrs-front value | Meaning |
|---|---|---|
| `umrs_front_demo_user_enabled` | `true` (role default `false`) | `false` stops the converge from touching the account. It does not remove or disable it. |
| `umrs_front_demo_user_project` | `demo-commons` | The account's project. `default` is refused. |
| `umrs_front_demo_user_token_days` | `7` | Lifetime of a minted token, 1 to 30 days. |
| `umrs_front_demo_user_fronts` | unset (= `umrs_front_clusters`) | The fronts that get the account. |

**Mint a short token (operator, explicit).** Both the tag and the variable are
needed; a normal converge skips these tasks.

```bash
cd deploy/ansible
./bootstrap.sh --profile umrs-front --tags demo_user_token \
  -e umrs_front_demo_user_mint_token=true
# a shorter one:
./bootstrap.sh --profile umrs-front --tags demo_user_token \
  -e umrs_front_demo_user_mint_token=true -e umrs_front_demo_user_token_days=1
```

This writes one token per front to
`~/.config/umrs/gateway/demo-user/<front>.token` on the front-end host (mode
0600, directory 0700). Nothing prints the token. Read the file on the host and
pass the token on over a private channel. A token is refused when the account
is missing, disabled, not role `user`, or not in `demo-commons`. Minting again
replaces the file; the earlier token stays valid until it expires.

The same by hand, inside one front's container:

```bash
podman exec umrs-server-rccs umrs-server admin token generate-jwt \
  --user demo_user --project demo-commons --days 7
```

Never add `--roles`: the token would carry that role instead of the stored one.

The receiver logs in with `r4 auth login --api-key <token>`; the token carries
its front's gateway URL.

**Switch it off.** Per front, on the front-end host:

```bash
podman exec umrs-server-rccs umrs-server admin user disable demo_user
```

This ends the account's leases, sessions and jobs on that front (see
[Disable / Enable / Delete](#disable--enable--delete)) and its tokens stop
working at the gateway within 30 s under the deploy default
`GATEWAY_PROJECT_MEMBERSHIP=live`; under `token` they work until they expire,
which is the second reason to keep them short. The next converge leaves the
account disabled. `user enable demo_user` switches it back on. To stop the
converge from managing the account at all, set
`umrs_front_demo_user_enabled: false` in the inventory.

## User Configuration Template

Generate a config template for new users:

```bash
umrs-server admin user generate-template alice
```

This outputs the configuration the user needs to save.

## User Onboarding Flow

### Admin Side

```bash
# USERNAME, PROJECT_ID, ACCOUNT: your values
# 1. Create user
umrs-server admin user add USERNAME --project PROJECT_ID

# 2. Set Slurm account (HPC deployments)
umrs-server admin user set-slurm-account USERNAME ACCOUNT

# 3. Generate token (embeds the site's gateway URL when run in its container)
umrs-server admin token generate-jwt \
  --user USERNAME \
  --project PROJECT_ID \
  --days 90

# 4. Give the user the token and the login line the command printed
```

### User Side

```bash
# 1. Install client (Python 3.10+; from the repository checkout)
./scripts/setup_r4_client.sh

# 2. Authenticate. With a login issuer:
#   r4 auth login --gateway-url "https://HOST/SITE"
# With a token (it carries the gateway URL and project):
r4 auth login --api-key TOKEN
# A token without a gateway URL needs it named:
#   r4 auth login --gateway-url "https://HOST/SITE" --api-key TOKEN

# 3. Verify
r4 health
r4 model list
```

## Server Configuration

### Reload Config

```bash
umrs-server admin config show
umrs-server admin reload
```

### Boot (One-Time)

```bash
umrs-server admin boot
```

## Multi-User Isolation

Each user gets:
- **Separate S3 buckets** for file storage
- **Project-scoped access** to shared resources
- **Per-user Slurm accounting** for resource tracking
- **Endpoint tier isolation** (system/project/user)

## Next Steps

- [Chapter 21 — UMRS Operations](21-umrs-operations.md)
- [Chapter 22 — Demo Suite](22-demos.md)
