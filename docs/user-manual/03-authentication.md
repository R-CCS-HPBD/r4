# 3. Authentication

How you log in depends on the gateway of your site. This chapter is the full
description; the other chapters link here.

## Authentication Modes

| Mode | When | Login Required? | How Identity Works |
|------|------|-----------------|-------------------|
| **One login** | The gateway names a login service | Yes | `r4 auth login` (browser-based), good for every site |
| **Security key** | The gateway names a login service | Yes | `r4 auth login --key` (FIDO2 key and its PIN), good for every site |
| **API Key / JWT** | The gateway names none; also automation | Yes | `r4 auth login --api-key-stdin`, with a token from your administrator |
| **OIDC** | The gateway names none, and it accepts tokens of an identity provider | Yes | `r4 auth login --oidc` (browser-based) |

For secure direct ZeroMQ, that same login registers a **session-CURVE** keypair with UMRS;
there is no HPC-internal, no-login mTLS mode. Admin-managed long-lived account
CURVE keys, opaque admin tokens and admin JWTs are alternatives for
administered clients, not a user authentication bypass. SSH reachability only
provides a network path to a host; it does not establish platform identity.

## One Login for Every Site

Where a site belongs to a login service, you log in once, in the browser, and
r4 can then use every HPC site of that service where you have an account.

```bash
r4 auth login --gateway-url "https://HOST/SITE"
```

> **It depends on the server.** r4 uses the functions of this section, the
> security key included, only where the gateway names a login service. Everywhere
> else you log in with a token or with OIDC, as described further below. You also
> need a release of r4 after 0.3.4; `r4 --version` shows yours.

r4 asks the host of the gateway whether it has a login service
(`https://HOST/.well-known/umrs-login`). If it has none, the login works as in
the sections below. This is also so for a gateway address without a path, such as
`http://127.0.0.1:PORT` of a tunnel: such a gateway could answer for the login
service itself, so r4 takes none from it. A login with `--api-key`,
`--api-key-stdin`, `--oidc-issuer` or `--oidc-client-id` does not ask. In a
script without a terminal, add `--oidc` to log in this way. The guided set-up
`r4 onboard` and the console's `/login TOKEN` do not use the login service: run
`r4 auth login` in a terminal.

The command prints an address and opens it in the browser. The browser must run
on the same computer as r4, because the answer comes back to
`http://127.0.0.1:18338` (`R4_OIDC_CALLBACK_PORT` changes the port that r4
listens on; the login service must send the browser to the same one). On a
computer without a browser use a [security key](#logging-in-with-a-security-key)
or a token from your administrator.

The answer names the login service that gave it. When it names another one than
r4 asked, or none, r4 stops the login, sends the answer to nobody and says "The
answer does not come from the login service at ...". Then ask the administrator of
the gateway before you try again.

If you already have a platform token for this gateway and the service accepts
such tokens, r4 hands it in instead of opening the browser. This works once for
each token. When the service refuses it, for example because your account needs a
second factor, r4 goes on in the browser.

At the end r4 says who you are, until when the login lasts, and what it found at
each site:

```text
✓ Logged in as alice, for every site, until 2027-01-08 09:30
  ✓ site-a: https://HOST/site-a
  - site-b: you have no account at this site: ask its administrator to add you. Then run: r4 auth refresh
```

### Your sites

After the login every site of the service is in the source list, under the name
the service gives it. A source you had added for the same gateway keeps its name.

```bash
r4 source list
r4 source use SITE
```

A site gives a token only while your account there is enabled. Logging in creates
no account and gives you no project. Where a site gives no token, r4 says why, at
the login and in `r4 hpc sites`:

| Account | What to do |
|---------|------------|
| no account | ask the administrator of that site to add you |
| disabled | ask the administrator of that site |
| not linked | ask the administrator of that site to link the account of your name to your login |

When it is done, run `r4 auth refresh`. r4 then reads your sites again. The other
sites work in the meantime. When no site knows your login, the whole login is
refused: ask the administrator of one of the sites to add you.

When the login service does not serve the gateway you named, r4 says so, names the
other ways to log in there, and goes on with a site that it does serve.

A key that you stored yourself for one of the sites is kept, and r4 goes on using
it there. To use the login at that site instead, log in with that site's address:
`r4 auth login --gateway-url "https://HOST/SITE"`. r4 then replaces the key, once
the site's token has arrived, and says so.

### How long it lasts

- The login lasts seven days at most; the login service can set a shorter time.
- Each site gets its own short token, for an hour at most. r4 renews it before
  it ends, and once when the site refuses it. You do not have to do anything.
- Administrator rights last eight hours at most, counted from the login. After
  that you go on as an ordinary user, and r4 says so. Log in again to have them
  back.
- When the login has ended, r4 names the command to log in again.

`r4 auth status` asks the gateway whether it accepts your login. It also shows
your user name, the site and the end of the login:

```text
✓ Profile 'site-a' has credentials and Gateway accepts them
  Gateway: https://HOST/site-a
  JWT identity (display only):
    Username: alice
    Site: site-a (r4 renews this token by itself)
    Login ends: 2027-01-08 09:30
```

`r4 auth refresh` renews the tokens of all sites at once. A token that cannot be
renewed now stays in use until its own end. Use it before a longer
time with a program that reads the token but does not renew it, such as the
`umrs` command, and after an administrator changed your account. A package that
`r4 mcp hatch connect` started keeps the token it started with. When it is
refused, connect the package again.

### A second factor

The login service can require a second factor, for administrators or for everyone.
Your institution's login page then asks for it. When a login does not show one,
r4 says "this account needs a second factor": log in again with it. A
[security key](#logging-in-with-a-security-key) and its PIN always count as a
second factor.

### Where the login goes

The login is stored in `~/.config/r4/tokens.json`, which only you can read. r4
sends it to the login service, on the host you logged in to, and nowhere else: no
site, other host, child process or log receives it. When the host later names
another address for the service, your login stays with the first one until you
log in again. A site receives only its own
short token, which no other site accepts.

`r4 auth logout` for any of the sites, also one where you have no account, ends the
login at the service and deletes the tokens of all sites on this computer. A key
that you stored yourself for another site stays. When the service cannot be reached, r4
deletes them all the same and says when the login ends by itself. A site token
that is already in use is good until its own end, an hour at most.

### Logging in with a security key

You can log in with a FIDO2 security key and its PIN instead of the browser,
where the login service accepts such keys. It counts as a second factor. You need
OpenSSH 8.4 or newer; the `ssh-keygen` of macOS has no support for security keys,
so install OpenSSH with Homebrew there.

1. Make a key for the login. Use a key of its own: r4 refuses the one that signs
   your jobs, and every key that is not a security key, also one with a
   passphrase.

   ```bash
   ssh-keygen -t ed25519-sk -O verify-required -f ~/.ssh/id_umrs_login    # or ecdsa-sk
   ```

2. Add it to your account, at most 15 minutes after a login with a second
   factor: in the browser, or with a security key that your account already has.
   If you are still logged in at your institution, log out there before you use
   the browser. If neither way works for you, send the file `id_umrs_login.pub`
   to an administrator of the login service, who can add the key.

   ```bash
   r4 auth login --gateway-url "https://HOST/SITE"
   r4 auth key add
   ```

3. From then on, log in with it:

   ```bash
   r4 auth login --key --gateway-url "https://HOST/SITE"
   ```

`--key` and `r4 auth key add` take the path of the key file when it is not
`~/.ssh/id_umrs_login`. `ssh-keygen` asks for the PIN and the touch on your
terminal; r4 does not see the PIN. What the key signs names the login service, so
the signature is good there only, once, and for a login only. r4 signs nothing for
a service that goes by another name than its address.

The login is stored and used like one from the browser. Everything in this chapter
about sites, renewal and logout holds for it too.

`r4 auth key list` shows the keys of your account, at most five.
`r4 auth key remove SHA256:...` removes one and needs a new login like adding one.
It also ends every login that was made with a security key of your account, also
with another key.

**If you lose a key**, log in without it: with another security key of your
account, or in the browser with a second factor. Look at `r4 auth key list`, then
remove the lost key and every other key that you do not know. If neither way works
for you, ask an administrator of the login service to remove it.

Logging in with the key, adding one and removing one are for you alone: r4 refuses
them in the assistant's shell and without a terminal.

## API-Key Authentication

The way to log in where the gateway names no login service, and for automation.

### Login

Replace `TOKEN` with the token your administrator sent.

```bash
# Admin-issued JWT with embedded gateway_url — single flag is enough:
r4 auth login --api-key TOKEN

# A token without gateway_url (older tokens, --no-gateway-url) — name it:
r4 auth login \
  --gateway-url "https://HOST/SITE" \
  --api-key TOKEN
```

When the token is a JWT, `r4 auth login` automatically extracts and displays
your username, project, gateway URL, and expiry. Explicit flags override JWT claims.

Tokens minted by a server whose deployment sets `UMRS_PUBLIC_GATEWAY_URL`
carry the site's public gateway URL (e.g.
`https://gateway.example.test/front`): the minting commands embed
`UMRS_PUBLIC_GATEWAY_URL`, which your deployment sets in each site's server
container, unless `--gateway-url URL` overrides it or `--no-gateway-url`
leaves it out. Older tokens never carry it and need `--gateway-url`. The
minting command prints the matching login line — `r4 auth login --api-key
TOKEN` when the URL is embedded.

### Token Types

| Token Type | Creator | Lifetime | Use Case |
|------------|---------|----------|----------|
| **Opaque admin token** | `umrs-server admin token generate` | 90 days in the current CLI | Privileged direct-ZMQ admin operations; not r4/Gateway login |
| **JWT** | `umrs-server admin token generate-jwt` | Default 30 days, or `UMRS_JWT_DEFAULT_DAYS`; integer `--days` override | User authentication via Gateway |
| **Environment-provided credential** | Deployment secret manager / environment | Inherits that credential's own issuer and expiry | CI/CD automation |

### Obtaining a Token

Ask your administrator:

```bash
# On the UMRS server host, inside the site's server container — e.g.
# podman exec <server-container> umrs-server admin ... — so the token embeds
# that site's gateway URL.
# Option 1: Create user with token in one step
umrs-server admin user add alice \
  --project team-alpha \
  --issue-token

# Option 2: Generate token separately
umrs-server admin token generate-jwt \
  --user alice \
  --project team-alpha \
  --days 30
```

The output shows `sub`, `project_id`, `roles`, `gateway` (when embedded) and `expires` — verify these match your intended identity.

## OIDC Authentication

For a deployment whose gateway names no login service and accepts the tokens of an
identity provider directly. Your administrator gives you the two values.

### Setup

```bash
export R4_OIDC_ISSUER="https://<identity-provider>/oauth2/default"
export R4_OIDC_CLIENT_ID="<public-client-id>"

r4 auth login \
  --gateway-url "https://HOST/SITE" \
  --project PROJECT_ID \
  --oidc
```

OIDC tokens never carry a gateway URL, so `--gateway-url` stays required here.
This opens a browser for interactive login. The token is cached locally.

Provider presets fill issuer/scope automatically, but **you must still supply
that provider's public client ID** and the gateway/project:

```bash
r4 login --gateway-url "https://HOST/SITE" \
  --project PROJECT_ID \
  --provider gakunin \
  --oidc-client-id "<public-client-id>"
```

The `orcid` and `github` presets also require `--oidc-client-id`; a preset
alone is not a configured OIDC client.

**SSH / headless hosts:** the current browser flow opens a browser and runs its
callback listener on the CLI host. If that machine has no usable browser and
loopback callback path, do not leave the command waiting. Use an administrator-
issued JWT instead (its embedded gateway is adopted during login):

```bash
printf '%s' "$TOKEN" | r4 auth login --api-key-stdin
r4 auth status
```

Keep the token in a protected environment variable or secret manager; do not
paste it into shell history, issue text, or documentation.

## Profile Management

R4 stores credentials in profiles. You can maintain multiple profiles for different deployments.

### View Profiles

```bash
r4 config show                    # Active profile
r4 config context list            # All profiles and contexts
r4 config context list --json     # Machine-readable output
```

### Switch Context

```bash
r4 config context --project new-project
r4 config context --umrs-username alice
r4 config context --clear-project
```

## Auth Commands

### Unified Login (`r4 login`)

The same login as `r4 auth login`, with `--provider` in addition:

```bash
# One login, or OIDC: the gateway decides
r4 login --gateway-url "https://HOST/SITE"

# Token with embedded gateway URL (minted where UMRS_PUBLIC_GATEWAY_URL is set)
r4 login --api-key TOKEN

# Extended setup — prompts for model selection, scaffolds R4.md, runs health checks
r4 login --api-key TOKEN --full
```

Additional flags:
- `--profile NAME` — Save to a named profile (default: `default`)
- `--model NAME` — Set a default model
- `--umrs-username NAME` — Set the UMRS username for job/data operations

### Auth Subcommands (`r4 auth`)

```bash
r4 auth login [--gateway-url URL] [--api-key TOKEN | --oidc | --key [PATH]] [--project ID]
r4 auth logout [--profile NAME] [--revoke-server-session]
r4 auth status [--profile NAME]     # Verify current credentials; show when the login ends
r4 auth refresh [--profile NAME]    # One login: read the sites again, renew their tokens
r4 auth key add [PATH]              # Add a FIDO2 security key to your account
r4 auth key list                    # Its security keys
r4 auth key remove SHA256:...       # Remove one
```

### What `r4 auth logout` removes (2026-10-22)

`r4 auth logout` (and its alias `r4 logout`) works on this machine only, with one
exception: a login at a login service is ended at that service (2026-12-24, see
[Where the login goes](#where-the-login-goes)). It sends no other
credential over the network, whichever way the profile is chosen
(`--profile`, `R4_PROFILE`, the active source, `default`). It deletes every
local copy of the login: the profile's API key, the stored token, the copy on
the platform source row, the umrs connection token, the legacy
`s3cfg_<user>` file, and the CURVE session files of this login. A CURVE
session's client secret key exists only in its file, so deleting the file
ends the session for this machine.

The server keeps its side of the session until the session's TTL runs out.
For each deleted session that records its deployment, logout prints the
command that revokes it now. The command has a `<TOKEN>` placeholder and never
contains your token; a password in the gateway URL (`https://user:pw@host`)
is shown as `***@` (2026-10-22):

```text
curl -fsS -X DELETE -H "Authorization: Bearer <TOKEN>" https://HOST/SITE/umrs/zmq/session/<id>
```

`--revoke-server-session` makes logout revoke the sessions itself. Logout
reads the stored credential, deletes every local copy, then sends that
credential only when all of the following are true:

- the session file records its deployment URL (a plain `http(s)` URL) and
  its subject;
- the subject is this login;
- the credential provably belongs to that deployment, meaning its JWT
  `gateway_url` claim names it, or the credential carries no claim and the
  login that stored this very credential named that gateway (`r4 auth login
  --gateway-url URL`, a URL typed at its prompt, or `r4 onboard`).

The recorded gateway on its own proves nothing (2026-10-22): logout keeps it,
and `r4 source add`, `r4 init` or a token refresh store a different
credential under it. A login that names no gateway, a login the gateway
answered HTTP 401, a credential stored any other way, and a refreshed token
are refused; use the printed command.

If any of these is in doubt, logout refuses, says why, and still deletes the
local files. `R4_GATEWAY_URL`, `UMRS_BASE_URL` and `R4_API_KEY` are never used
to revoke.

## Profile Sync Between r4 and umrs

When you run `r4 login`, a matching umrs connection profile is
automatically written to `~/.config/umrs/connections/<profile>.json`. This keeps
both tools pointed at the same gateway and ZMQ endpoints.

**Fallback chain** — if no umrs profile exists for the active name,
umrs reads r4's config as a fallback:

1. `~/.config/umrs/connections/<name>.json` (primary)
2. `~/.config/r4/sources.json` → matching source entry (fallback)
3. `~/.config/r4/config.json` → matching profile entry (fallback)

Set `R4_PROFILE` to tell umrs which r4 profile to use:

```bash
R4_PROFILE=blue umrs ping       # uses r4's "blue" profile
R4_PROFILE=blue umrs model list  # same fallback
```

**Token sharing** — umrs also falls back to r4's token store
(`~/.config/r4/tokens.json`) when no `.token` file exists for the active profile.
An OIDC token is stored only there: `sources.json` names the login
(`login_profile`) and no `.token` file is written. A pasted key is still
written to both files.

After an OIDC login, the `umrs` command and the umrs Python client look in
`sources.json` for the source with the gateway they call, read the name of its
login there and the token from `tokens.json`, so a single `r4 login` is
sufficient for both tools. A login is used only for the gateway it was made
for. An older umrs does not read the login's name; where it finds no token,
update it, or set the token in the environment:

- the `umrs` command reads `UMRS_JWT_TOKEN`, then `UMRS_API_KEY` (an older
  `umrs ping`, `reload`, `workflow upload` and `workflow export` read only the
  token saved by `umrs login`);
- the umrs Python client reads those two, then `UMRS_JWT`;
- the MCP server `umrs-mcp` reads `UMRS_API_KEY`, then `UMRS_JWT`. It does not
  read `UMRS_JWT_TOKEN`.

**Logging in again while r4 is running** — an open r4 session takes the newer
token by itself when that token names the same user, also when `r4 login` saved
it under the server's site name. When the newer token names
another user, or its user cannot be told, the open session keeps the token it
started with until that token expires: restart r4 to use the new login.
A model of a source at another gateway (`model@source`) is always asked with the
credential that source has at that moment.

**Logging out while r4 is running** — after `r4 logout`, or when the login has
expired, an open r4 session sends that token no more. It continues when the
same user logs in again. If another user logs in instead, the rule above
applies. An open session that used an OIDC login does not take a key pasted
later either: restart r4 to use that key.

**Another gateway address** — a stored credential is sent only to the gateway it
was made for, an OIDC login and a stored key alike. The gateway of a stored key
is the URL of its source, or the one `r4 auth login` or `r4 init` recorded, or
else the `gateway_url` claim in the key. A key without a source also goes to the
`gateway_url` of its profile in your own `config.json`, which only `r4 auth
login`, `r4 init` and `r4 onboard` write (a tunnel, or another name of the
server); an OIDC login does not. When r4 is pointed at another address, by
`Client(gateway_url=...)`, by `R4_GATEWAY_URL` or by a repository's
`.r4/config.toml`, it sends none: log in for that address (`r4 auth login --gateway-url
URL --api-key-stdin`), or pass a key. The packages that `r4 mcp hatch connect`
starts get what r4 itself sends. When r4 sends none, they get a placeholder that
every gateway refuses, not a key from `sources.json`.

A redirect does not change this. r4 follows one that stays at the same gateway
address (a trailing slash, or the change from `http` to `https`) as usual. When a
redirect leads elsewhere, for example to another site on the same host or to a
storage download, r4 follows it without the credential. It never sends the
content of a request on: when the redirect asks for the content to be sent again
(status 307 or 308), the request ends with an error.

`r4 init --gateway-url URL` changes the gateway of a profile. When it stores no
credential itself, the next new login of that profile goes to `URL`, unless the
login names another gateway. This is so also when `R4_GATEWAY_URL` or `R4_SOURCE`
names another one: r4 then says so, and `--gateway-url` logs in there. A plain
`r4 auth login` that only finds a valid OIDC login of the old gateway keeps it
there and says how to log in at `URL`.

Three kinds of credentials go where r4 is pointed: a key passed in code
(`Client(api_key=...)`, or set on a loaded `Config`), a key in `R4_API_KEY` or
`R4_API_KEY_<PROFILE>`, and a stored one that recorded no gateway. The last kind
was stored by an older r4, or by a login that was given no gateway while r4 knew
none: name it with `--gateway-url`. A source with a key of its own uses that key
rather than `R4_API_KEY`.

**The key of a public endpoint** (`r4 up --public URL`) obeys the same rule: a
stored one is sent only to the endpoint it was stored for. For another
`endpoint_url`, from `R4_ENDPOINT_URL` or a repository's `.r4/config.toml`, set
`R4_ENDPOINT_API_KEY`.

Saving a pasted key for another gateway in the same profile ends the profile's
OIDC login; use `--profile` to keep both. A login that the server renames to its
site's profile replaces what that profile held: a new OIDC login ends the key
pasted before it, and a login recorded for another gateway is removed.

In VS Code the `r4.gatewayUrl` setting names the gateway, whichever source is
active. The extension then uses the credential of the source registered for that
URL. Clear the setting to follow the active source.

## Environment Variables

| Variable | Purpose |
|----------|---------|
| `R4_GATEWAY_URL` | Gateway URL (overrides profile) |
| `R4_API_KEY` | API key (overrides profile) |
| `R4_PROJECT_ID` | Default project ID |
| `R4_OIDC_ISSUER` | OIDC issuer URL |
| `R4_OIDC_CLIENT_ID` | OIDC client ID |
| `R4_OIDC_CALLBACK_PORT` | Port on this computer for the answer of a browser login (default `18338`) |
| `R4_PROFILE` | Active profile name (also used by umrs as fallback) |

## Security Notes

- Tokens are stored in `~/.config/r4/` with restrictive file permissions.
- The server re-validates every token on every request — client-side extraction is for UX only.
- Use `r4 auth logout` to clear stored credentials when done.
- For automation, prefer environment variables over stored profiles.

## Next Steps

- [Chapter 4 — Chat & Companion](04-chat.md)
- [Chapter 6 — Endpoints](06-endpoints.md)
