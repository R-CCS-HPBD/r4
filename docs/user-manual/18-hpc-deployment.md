# 18. HPC Deployment

Deploy UMRS on HPC clusters with Slurm and Podman sandboxes.

> **Corrected 2026-12-03:** the generic `slurm` orchestrator and
> `SingularityWrapper` are retired by
> [ADR-061](../adr/061-mini-rivault-sandbox-profiles.md). Do not start a new
> deployment by substituting Singularity/Apptainer for Podman. This chapter
> describes configuration and support boundaries; it is not a new live-bring-up
> receipt.

## Architecture and scheduler selection

HPC deployment uses a hybrid architecture:

- **Front-end or login node:** runs the NGINX + auth-sidecar edge, UMRS,
  PostgreSQL, and a SeaweedFS/S3 object store as containers or native services.
- **Compute nodes:** run model-serving workloads in the mini-RiVault model
  sandbox after Slurm allocation.
- **Identity:** every site declares `scheduler.hpc_access`; Slurm accounting is
  attribution, not permission to fall back to another Unix login
  ([ADR-112](../adr/112-user-hpc-accounts-gated-delegation.md)).

Select the scheduler for the host that runs UMRS:

| UMRS location | `scheduler.kind` | Compute runtime |
|---------------|------------------|-----------------|
| Persistent front-end reaching a cluster login node over the site's SSH path | `slurm-remote` | Podman Compose on the allocation |
| UMRS directly on a Slurm login host with local `sbatch`/`squeue` | `slurm-podman` | Podman Compose on the allocation |

A minimal selection excerpt is:

```yaml
scheduler:
  kind: slurm-remote       # use slurm-podman instead on a local Slurm host
  # hpc_access: ...        # complete, site-reviewed ADR-112 block required
runtime:
  kind: podman-compose
```

This excerpt is not a complete `site.yaml`: partitions, allocation,
`hpc_access`, storage, model paths, wrapper scripts, secrets, and partition
profiles are site-specific. Use the templates below instead of copying an old
`orchestrator.backend: slurm` example.

## Prerequisites

- Slurm cluster with the required GPU partitions and Munge authentication.
- Podman and Compose support on the relevant login/front-end and compute nodes.
- GPU drivers with CDI where the selected partition requires them.
- A shared filesystem for pre-staged models and site wrapper assets.
- A declared ADR-112 access mode and any required operator consent.
- SeaweedFS or another S3-compatible object store. MinIO remains available
  through its adapter, but is not the current default in this guide.

## Deployment tooling and host discipline

### Managed R-CCS development repository

R-CCS managed hosts use the actual inventories and playbooks under
`deploy/ansible`, driven by the repository converge workflow. The authoritative
operator mechanics are in
deployment-operations.instructions.md:
converge the reviewed commit with `mode=check`, inspect the result, and only
then perform an authorized `mode=apply`. Ansible, not an interactive host shell,
owns service lifecycle.

Examples of the underlying local playbook entry points are:

```bash
cd deploy/ansible
./bootstrap.sh --profile rccs-cloud --check --diff
./bootstrap.sh --profile rccs-cloud
./bootstrap.sh --profile umrs-front --check --diff
```

These commands belong in an authorized deployment lane; they are not a request
to deploy from a documentation-reading session. As of 2026-11-07, the Ansible
inventories live only in the development repository, not the public export.

### Site templates in a source checkout

For a site assembling its own configuration management, start from the actual
UMRS templates:

- **Local Slurm login host:**
  [umrs/deploy/templates/login-node/](../../umrs/deploy/templates/login-node/README.md),
  whose `site.yaml` selects `slurm-podman` and `podman-compose`.
- **Front-end serving multiple clusters:**
  [umrs/deploy/templates/frontend-multi-hpc/](../../umrs/deploy/templates/frontend-multi-hpc/README.md),
  whose per-cluster `site.*.yaml` files select `slurm-remote` and
  `podman-compose`.

Copy and adapt those files through your own site tooling. Their `start.sh` and
`stop.sh` belong to initial, site-owned template bring-up, **not** to quick
redeployment of a converged production host. Review all placeholders and current
site policy before use. The templates still contain legacy MinIO infrastructure
wording and examples; standardizing those source files was deliberately not
performed in this documentation-only correction. For current examples, select
SeaweedFS/S3 and treat MinIO only as the explicitly chosen support adapter.

The front-end template's `gateway.nginx.conf` is a routing asset, not a complete
authenticated edge by itself. The current edge is **NGINX + auth sidecar**;
configure it with the managed Ansible assets or equivalent reviewed site
configuration. There is no `gateway/compose/gateway.yml`, and the removed Python
Gateway must not be resurrected by a Compose fallback.

### Changes and redeployment

Test changes locally, commit and push them, and run the repository converge
`check` → `apply` process for the reviewed commit. Host checkouts are read-only
inputs: do not use `git pull`, `rsync` of uncommitted source, manual edits, or
`stop.sh && start.sh` as a production hot-patch path. Read-only diagnostics are
separate from deployment.

## User enrollment

Run administration where the site's UMRS server configuration and database are
available (normally its server container):

```bash
# A token embeds the site's public gateway URL when configured.
export UMRS_PUBLIC_GATEWAY_URL="https://gateway.example.org/site"

umrs-server admin user add alice --project team-alpha --issue-token
umrs-server admin user set-slurm-account alice my-slurm-account
```

The Slurm account controls `--account=` attribution. It does not select the
login under which work runs. Platform lanes use the platform identity; user-work
lanes follow `scheduler.hpc_access` with no identity fallback.

For a user's own HPC account on a site offering `user_account`, use the ADR-112
gate flow:

```bash
r4 hpc add <site>
r4 hpc verify <site> --login <login>
r4 hpc link --project <project> --site <site> --account <allocation>
```

See [Chapter 31](31-own-hpc-accounts.md) for availability, consent, signing,
gate-version, and live-acceptance requirements. Repository support does not
mean a particular site's enrollment or first-run acceptance has completed.

## Scoped Singularity-family exceptions

Two existing exceptions do not change the generic retirement:

1. **AI4S Apptainer:** AI4S retains its site-scoped
   `runtime.kind: singularity` render path while migration to Podman is an owner
   infrastructure action. This is not a template for new sites.
2. **Direct SGLang Singularity:** named direct-SGLang service recipes/drivers
   can select Singularity when their own runtime configuration requires it.
   Their runner-specific lifecycle and validation do not make the generic
   `slurm` + `SingularityWrapper` path available again.

The direct-SGLang work has its own dated status and outstanding owner actions;
do not infer a general production-ready Singularity deployment from it.

## Validation boundary

Use the maintained harness and reviewed runtime settings for the specific site,
and exercise client health separately from job allocation:

```bash
r4 health
r4 endpoint list
```

`tests/run_hpc_tests.sh` and older E2E material still contain legacy
Singularity assumptions; do not describe them as runtime-neutral or newly
validated by this chapter. A successful live Slurm validation requires a
separate, dated receipt from the site owner.

## Next Steps

- [Chapter 19 — Kubernetes Deployment](19-k8s-deployment.md)
- [Chapter 20 — User & Access Management](20-user-management.md)
- [Chapter 31 — Your Own HPC Accounts](31-own-hpc-accounts.md)
