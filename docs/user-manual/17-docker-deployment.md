# 17. Docker/Compose Deployment

Docker or Podman Compose supports local development and evaluation through the
stand-alone stack. It is not a claim of production readiness.

## Supported local path: `./r4-local up`

Use the one-command stand-alone path from a clone with its `umrs` submodule:

```bash
git clone --recurse-submodules https://github.com/R-CCS-HPBD/r4.git
cd r4
./r4-local up
```

This runs `deploy/standalone/standalone.sh quickstart`: preflight, model and
engine selection, stack bootstrap, client registration, and a smoke test. The
stack includes the NGINX + auth-sidecar edge, UMRS, PostgreSQL, SeaweedFS, and a
local model service. The stand-alone stack adopts an endpoint for the local
model service; it does not provision a separate mini-RiVault model sandbox.
`model-server` is the mini-RiVault profile for self-deployed HPC model servers.
Read [Chapter 29](29-standalone-deployment.md) for its 16 GB memory floor,
per-OS requirements, profile choices, validation history, and limitations. In
particular, the Linux one-command path has a dated live receipt; GPU overlays
and the macOS/WSL2 one-command paths have their own explicit verification
boundaries.

Useful follow-up commands are:

```bash
source .venv/bin/activate
R4_SOURCE=standalone r4 chat "hello"
./r4-local status
./r4-local doctor
./r4-local down                         # stop; data kept
```

The older manual operator path is documented in
[deploy/standalone/README.md](../../deploy/standalone/README.md). Do not replace
it with a repository-root `.env` file or a generic full-stack E2E compose
command.

## Historical Compose/E2E/demo notice (2026-12-03)

The previous version of this chapter presented several test and demo fixtures
as a generic deployment. That procedure is **not currently valid** and has been
removed rather than replaced with an invented success recipe:

- `docker-compose.e2e.yaml` is an E2E fixture, not general product deployment.
  It still builds the deleted `a2l/Dockerfile`, and its NGINX service still
  depends on that removed standalone A2L container. A2L is now the bounded
  module inside UMRS. The fixture therefore needs code/config repair before it
  can be presented as a working stack.
- The repository root has no `.env.example`; `cp .env.example .env` is not a
  valid setup step for this path.
- `demos/tiers/workstation/start.sh` still contains a fallback that launches the
  removed Python Gateway. It must not be taught as a supported full-stack
  start procedure.
- The workstation/DGX Spark and other `demos/tiers` procedures remain demo
  assets requiring review. In particular, the demo Compose stack and setup
  scripts still contain floating `minio:latest` or `minioadmin` defaults;
  those are not current platform defaults. Current examples use SeaweedFS/S3;
  MinIO remains a supported S3 adapter, not the default store.

The corresponding Compose/K8s/config changes belong to a separate code/config
owner wave. **This documentation update did not repair, run, or validate those
fixtures.** For their existing intent and implementation details, consult
[tests/E2E_TESTING.md](../../tests/E2E_TESTING.md),
[demos/README.md](../../demos/README.md), and the individual demo READMEs with
the same repair boundary in mind. Use `./r4-local up`, not the historical steps
above, for a local stack meanwhile.

## Object storage support boundary

SeaweedFS is the current object-store example. Other S3-compatible stores can
be configured through the storage backend. MinIO and `mc` remain support lanes
for installations that explicitly select that adapter; a floating MinIO image
or `minioadmin/minioadmin` in a demo fixture is not a production-safe default.

## Next Steps

- [Chapter 18 — HPC Deployment](18-hpc-deployment.md)
- [Chapter 20 — User & Access Management](20-user-management.md)
- [Chapter 29 — Stand-alone Deployment](29-standalone-deployment.md)
