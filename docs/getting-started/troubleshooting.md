# UMRS Platform — Troubleshooting Guide

> **Audience:** End users, operators, administrators
> **Status:** Command examples and container/topology notes refreshed 2026-12-03; verify site-specific names and ports against your deployment

This guide covers common problems, their causes, and solutions. For operational
error codes and diagnostics, see Operations: Errors and
Operations: Diagnostics.

---

## Table of Contents

1. [Client-Side Issues](#client-side-issues)
2. [Authentication Issues](#authentication-issues)
3. [Endpoint Issues](#endpoint-issues)
4. [Chat/RAG Issues](#chatrag-issues)
5. [Workflow/Job Issues](#workflowjob-issues)
6. [Deployment Issues](#deployment-issues)
7. [Performance Issues](#performance-issues)
8. [Getting Help](#getting-help)

---

## Client-Side Issues

### "Connection refused" or "Cannot reach gateway"

**Symptoms:** Any `r4` command fails with connection error.

**Causes:**
- Gateway is not running
- Wrong gateway URL configured
- Network/VPN not connected
- Firewall blocking the port

**Solutions:**
```bash
# 1. Check the saved profile and authenticated health
r4 config show
r4 health

# 2. Try a different gateway without editing the saved profile
R4_GATEWAY_URL="https://<gateway-host>/<site>" r4 health

# 3. Check if VPN is required and connected
```

### "SSL certificate verify failed"

**Symptoms:** SSL errors when connecting to gateway.

**Solutions:**
```bash
# Only for a deliberate development endpoint with a self-signed cert:
R4_VERIFY_SSL=0 r4 health

# For production: install the private CA into the system/Python trust store.
# Keep certificate verification enabled; do not use R4_VERIFY_SSL=0 as a fix.
```

### "Command not found: r4"

**Symptoms:** `r4: command not found`

**Solutions:**
```bash
# Locate the installed command
command -v r4 || true
export PATH="$HOME/.local/bin:$PATH"

# Re-run the release installer (do not use the unrelated PyPI package named r4)
curl -fsSL https://raw.githubusercontent.com/R-CCS-HPBD/r4/main/scripts/install-r4.sh | bash
r4 --version
```

---

## Authentication Issues

### "401 Unauthorized"

**Symptoms:** Every request returns 401.

**Causes:**
- Login or token expired
- Invalid API key
- Wrong gateway URL (authenticated against different gateway)
- Gateway rejecting the token

**Solutions:**
```bash
# 1. See what is wrong; with one login for every site, renew the site tokens
r4 auth status
r4 auth refresh

# 2. Log in again and check the project
r4 auth login --gateway-url <correct-url>
r4 project current

# 3. Inspect saved contexts; choose one explicitly for a command
r4 config context list
R4_PROFILE=<profile-name> r4 auth status

# 4. Clear and re-authenticate
r4 auth logout
r4 auth login --gateway-url <url>
```

### "403 Forbidden"

**Symptoms:** 403 on specific operations.

**Causes:**
- Insufficient permissions (project membership, model access)
- Rate limit exceeded
- Operation requires admin role

**Solutions:**
```bash
# Projects adopted on this machine / visible after login
r4 project list

# Authoritative account membership (admin, inside the site's server container)
umrs-server admin user show <username>

# A circle roster is a different audience list, not account membership
r4 circle members <project> <circle>

# Check available models (scope-limited)
r4 model list

# Contact admin for access
```

### The login in the browser succeeds, but r4 keeps waiting

**Symptoms:** Browser opens, login succeeds, but CLI doesn't receive the answer.

**Cause:** The answer goes to `http://127.0.0.1:18338` on the computer where the browser runs. r4 has to run on the same computer.

**Solutions:**
```bash
# On a computer without a browser: a security key, where the login service takes one
r4 auth login --key --gateway-url <url>

# Or a token from your administrator
printf '%s' "$TOKEN" | r4 auth login --api-key-stdin
```

### r4 says that a site has no account for you

**Symptoms:** After the login in the browser, r4 says "you have no account at this site", "is disabled" or "is not linked to your login".

**Solutions:** Ask the administrator of that site. Then run `r4 auth refresh`. Your other sites work in the meantime. See [Authentication](../user-manual/03-authentication.md#your-sites).

---

## Endpoint Issues

### Endpoint stuck in "provisioning"

**Symptoms:** `r4 endpoint up` returns a job ID, but endpoint never becomes ready.

**Causes:**
- Slurm queue is full — job is waiting for resources
- No GPU nodes available
- Slurm partition misconfigured

**Solutions:**
```bash
# 1. Check Slurm queue (admin)
squeue -p gpu

# 2. Check specific endpoint status
r4 endpoint status <endpoint-id>

# 3. Check UMRS job status
r4 job describe <job-id>

# 4. Cancel and retry with different model
r4 endpoint down <endpoint-id>
r4 endpoint up --model <smaller-model>

# 5. Check Slurm logs (admin)
sacct -j <slurm-job-id>
```

### Endpoint "starting" but never "ready"

**Symptoms:** Endpoint shows `starting` status indefinitely.

**Causes:**
- Model loading is slow (large model on cold start)
- vLLM failed to start
- LiteLLM health check failing
- Container runtime error

**Solutions:**
```bash
# Wait — large models can take 5-15 minutes to load
# Check endpoint details for errors
r4 endpoint status <endpoint-id>

# Admin: check Slurm job output
scontrol show job <slurm-job-id>
# Check container logs on compute node

# Cancel and retry
r4 endpoint down <endpoint-id>
```

### "No endpoints available"

**Symptoms:** Can't chat or run inference.

**Solutions:**
```bash
# Check active endpoints
r4 endpoint list

# Provision an endpoint
r4 endpoint up --model <model-name>

# If endpoints exist but are "draining":
# Wait for drain to complete or provision new one
r4 endpoint up --model <model-name>
```

---

## Chat/RAG Issues

### Chat returns empty or timeout

**Symptoms:** Chat request hangs or returns empty.

**Solutions:**
```bash
# 1. Check endpoint is ready
r4 endpoint list

# 2. Try with explicit model
r4 chat "test" --model <model-name>

# 3. Increase the request timeout for this invocation
R4_TIMEOUT=120 r4 chat "test" --model <model-name>

# Non-streaming is already the default. Add --stream only to test the streaming path.
```

### RAG returns no results

**Symptoms:** `r4 rag query` returns empty or irrelevant results.

**Solutions:**
```bash
# 1. Verify documents were uploaded
r4 rag docs list --project <project>

# 2. Recursively upload a directory when needed
r4 rag bulk-upload ./docs/ --project <project> --recursive

# 3. Try broader query
r4 rag query "broader search terms" --project <project>

# 4. Check project is correct
r4 project current
```

### "Model not found"

**Symptoms:** Chat or endpoint provision fails with model not found.

**Solutions:**
```bash
# List available models
r4 model list

# Check model name spelling
# Model names are static — use exact name from the list

# If model is missing (admin):
r4 model register <model-name> --path /shared/models/<model-name>
```

---

## Workflow/Job Issues

### Job fails immediately

**Symptoms:** Job transitions to `failed` shortly after submission.

**Solutions:**
```bash
# Check job details, attempts and status detail
r4 job describe <job-id>
r4 job describe <job-id> --json

# Common causes:
# - Invalid workflow YAML syntax
# - Missing required parameters
# - Model not available
# - File not found in S3
```

### Job stuck in "running"

**Symptoms:** Job shows `running` for much longer than expected.

**Solutions:**
```bash
# Check for long-running steps
r4 job describe <job-id> --json

# Cancel and retry a definition directory or .zip bundle
r4 job cancel <job-id>
r4 workflow run <workflow-dir-or-zip> --params-json '{"input": "data.csv"}'

# Or retry a registered workflow by name; repeat --param for more values
r4 workflow trigger <registered-name> --param input=data.csv

# Admin: check UMRS logs for reconciler issues
```

---

## Deployment Issues

### Gateway won't start

**Symptoms:** Gateway service fails to start.

**Solutions:**
```bash
# Check environment without printing the JWT secret value
echo $GATEWAY_ENVIRONMENT
test -n "${JWT_SECRET:-}" || echo "JWT_SECRET is unset"

# Per-site front (RCCS example); use the matching -ai4s/-bdrt/-octopus names
podman exec umrs-front-rccs-gateway-nginx nginx -t
podman logs --tail 50 umrs-front-rccs-gateway-sidecar
podman logs --tail 50 umrs-server-rccs

# Stand-alone checkout: inspect its NGINX and UMRS services instead
./r4-local logs gateway-nginx
./r4-local logs umrs
```

On `umrs-front`, host Apache on 443 forwards each site to its loopback NGINX
listener (RCCS 50080, AI4S 50082, BDRT 50084, Octopus 50086); Apache logs are
separate from the NGINX container logs. Stand-alone NGINX listens on 8080. Use
the listeners configured by the relevant profile, not 8080 as a global port.

### UMRS can't connect to PostgreSQL

**Symptoms:** UMRS startup fails with database connection error.

**Solutions:**
```bash
# Verify PostgreSQL is running
pg_isready -h <host> -p 5432

# Check connection from UMRS host
psql -h <host> -U umrs -d umrs -c "SELECT 1"

# Check pgvector extension
psql -h <host> -U umrs -d umrs -c "SELECT * FROM pg_extension WHERE extname='vector'"

# Check firewall rules between UMRS and PostgreSQL
```

### MinIO/S3 unreachable

**Symptoms:** File uploads fail, RAG indexing fails.

**Solutions:**
```bash
# Check MinIO health
curl http://<s3-host>:9000/status            # SeaweedFS; MinIO profiles: /minio/health/live

# List buckets visible to your account through UMRS (no workstation S3 keys)
r4 bucket list

# Operators: check the deployed store's protected configuration and logs on the host.
# Do not put S3 credentials into shared diagnostics or shell history.
```

---

## Performance Issues

### Chat latency is high

**Causes:**
- Model is large and cold (first request after endpoint provision)
- HPC network latency
- Proxy overhead

**Mitigations:**
```bash
# Pre-warm endpoint with a simple request
r4 chat "ping" --model <model>

# Use smaller model for latency-sensitive tasks
r4 endpoint up --model <smaller-model>

# Check endpoint node location vs client location
```

### RAG search is slow

**Causes:**
- Large document collection
- Vector index not optimized

**Mitigations:**
```bash
# Inspect corpus size before changing query or indexing policy
r4 rag stats --project <project>

# Keep projects separated by corpus; operators can inspect parser/index timings.
```

### Endpoint provisioning is slow

**Causes:**
- Slurm queue contention
- Large model loading time
- Cold HPC node boot

**Mitigations:**
```bash
# Use warm pool (system tier, admin-configured)
# Provision during off-peak hours
# Use smaller model for quick iterations
```

---

## Getting Help

### Diagnostic Commands

```bash
# Full config dump
r4 config show

# Version info
r4 --version

# Check all active resources
r4 endpoint list
r4 project list
r4 model list
r4 job list --limit 10

# Gateway + authenticated platform health
r4 health

# Verbose mode for any command
r4 --verbose chat "test"
```

### Log Locations

| Component | Log Path / Command |
|-----------|----------|
| Gateway NGINX | Inside the site's gateway container: `/var/log/nginx/access.log`, `/var/log/nginx/error.log`, `/var/log/nginx/audit.json.log` |
| Auth sidecar, per-site front | `podman logs umrs-front-rccs-gateway-sidecar` (RCCS example; substitute `-ai4s`, `-bdrt` or `-octopus`) |
| UMRS, per-site front | `podman logs umrs-server-rccs` (RCCS example; substitute `umrs-server-ai4s`, `umrs-server-bdrt` or `umrs-server-octopus`) |
| Stand-alone edge / UMRS | `./r4-local logs gateway-nginx`; `./r4-local logs umrs` |
| Apache, `umrs-front` | Separate host logs: `/var/log/httpd/umrs-gateway-ssl_access.log` and `/var/log/httpd/umrs-gateway-ssl_error.log` |
| mini-RiVault | `r4 endpoint logs <id> --tail 100` (no follow mode; the response identifies job attempts and log objects) |
| Slurm jobs | `/var/log/slurm/` or `sacct` |

### Escalation

1. Check this guide and Operations: Errors
2. Check Operator Runbook (admin)
3. Run diagnostic commands and collect logs
4. Open a GitHub issue with: r4 version, command used, full error output, logs

---

## Related Documents

| Document | Purpose |
|----------|---------|
| [User Guide](user-guide.md) | Usage instructions |
| Admin Guide | Deployment and administration |
| Operations: Errors | Error code reference |
| Operations: Diagnostics | Diagnostic procedures |
| Operator Runbook | Failure detection and remediation |
| [User Manual: Appendix A](../user-manual/appendix-a-troubleshooting.md) | Additional troubleshooting |
