# 19. Kubernetes Deployment

Kubernetes assets exist for separate parts of the platform. There is **no
validated, chart-driven full-stack R4 + UMRS deployment recipe in this checkout**.

> **Historical notice (2026-12-03):** the previous version of this chapter
> described `helm/r4-platform`, `helm/gateway`, and `helm/umrs` as if they could
> install the full platform. Those chart paths do not exist. The old sequence,
> including its MinIO and air-gapped copy steps, is retained only as history and
> is not a current deployment procedure. It has been replaced by the scoped
> asset pointer below rather than an unverified full-stack recipe.

## Current asset scope

| Asset | Actual scope | Important boundary |
|-------|--------------|--------------------|
| [`helm/rivault/`](../../helm/rivault/README.md) | mini-RiVault **inference plane**: vLLM, LiteLLM, and supporting storage/network objects | This is the only scoped Helm chart named here; it does not install the complete Gateway + UMRS platform |
| [`gateway/k8s/`](../../gateway/k8s/README.md) | Separate Gateway Kubernetes manifests | Requires an already deployed, reachable UMRS and reviewed secrets/network policy; not an umbrella chart |
| [`umrs/docker/k8s/`](../../umrs/docker/k8s/) | Separate UMRS-side Kubernetes objects | Assemble and validate with site-owned configuration; do not infer a supported full stack from file presence |
| [`umrs/docker/k8s/seaweedfs.yaml`](../../umrs/docker/k8s/seaweedfs.yaml) | SeaweedFS service and StatefulSet for the S3 object store | Current object-store example; credentials, persistence, exposure, and backup policy remain site responsibilities |

Use each asset's own source and configuration as the authority for its limited
scope. Combining them requires reviewed service URLs, image build/pull policy,
PostgreSQL, secrets, storage classes, ingress, NetworkPolicy behavior, model
volumes, and a site-specific validation plan. No such combined installation is
claimed here.

## Execution authority is not an installation chart

`scheduler.kind: k8s` lets UMRS use Kubernetes execution for eligible jobs. It
does not create the missing full-platform Helm charts and does not remove the
need to deploy the NGINX + auth-sidecar edge and UMRS separately.

The retired generic Slurm + `SingularityWrapper` discussion in
[Chapter 18](18-hpc-deployment.md) does not apply to the K8s Job runtime. The
AI4S Apptainer and direct-SGLang Singularity exceptions are separately scoped
service/HPC lanes, not Kubernetes installation options.

## Object storage

Use SeaweedFS or another reviewed S3-compatible deployment for current
examples. MinIO remains a supported backend adapter, and `mc` can be used for S3
operations, but MinIO is not the default full-stack store in this guide.
Legacy charts or manifests carrying optional MinIO objects must not be read as
evidence of a current platform-wide default.

## Bring-up and host discipline

Render, review, and test changes from a local/site checkout before an authorized
deployment. Commit and push the reviewed source, then use the site's
configuration-management/converge process. Never synchronize uncommitted source
to a cluster or managed host, and do not call a collection of individual
`kubectl apply` commands a validated R4 production installation without a
separate dated acceptance record.

## Next Steps

- [Chapter 20 — User & Access Management](20-user-management.md)
- [Chapter 21 — UMRS Operations](21-umrs-operations.md)
