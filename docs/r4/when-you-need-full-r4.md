# When you need the full R4

UMRS standalone provides the platform capabilities for model execution, data
operations, workflows, and their results. The **R4 session add-on** is
optional: choose it for the agent-driven research capabilities below, not to
obtain a second platform control plane.

## Use UMRS without the full R4

UMRS is the place for:

- **user management**;
- **project quotas**;
- **workflow scheduling**; and
- **pipeline result manifests**.

These capabilities belong to UMRS whether or not R4 is installed. The session
add-on uses UMRS identity, quotas, approvals, provenance, scheduling, and
durable jobs rather than replacing them.

## Use the R4 session add-on

Choose the R4 session add-on when your work needs:

- the **research loop** for iterative, agent-driven research; or
- the **team-plan engine** for coordinated multi-agent research plans.

These are reasons to use the R4 session add-on. They do not move user
management, project quotas, workflow scheduling, or pipeline result manifests
out of UMRS.

## Boundary and migration status

The [ADR-128 D-5 boundary](../adr/128-umrs-client-and-r4-separation.md#d-5-one-optional-loop-engine-c7)
keeps one engine, one UMRS scheduler, and one UMRS durable job store. The
session add-on has not yet been extracted; the existing UMRS loop engine
remains the only engine, and stored runs remain readable. The add-on is the
approved destination for that engine, not a second engine or a requirement
for using UMRS standalone.
