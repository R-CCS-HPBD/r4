#!/usr/bin/env bash
# Build one server image lane (CPU torch, no bundled embedder and no bundled
# Docling/GLiNER weights: ~1.8 GB the smoke never loads) and run its smoke test
# (ADR-100). Each Dockerfile already runs its smoke test; the explicit `run`
# below proves the TAGGED image too, without network access.
#
# Usage: scripts/deps/image-smoke.sh [core|r4] [<tag>]
#        core default tag: r4ci/umrs-server-core-smoke:local
#        r4   default tag: r4ci/umrs-server-r4-smoke:local
# Env:   CONTAINER_CLI=docker|podman (default: docker if present, else podman)
#        KEEP_IMAGE=1 keeps the image afterwards (default: removed)
#        UMRS_R4_MCP=1 also installs/checks r4-mcp in the r4 lane
#
# It removes only an image successfully tagged by this invocation. In
# particular, a failed build never removes or inspects a pre-existing tag.
set -euo pipefail
root="$(git rev-parse --show-toplevel)"
lane="${1-core}"
if [ "$#" -gt 2 ]; then
  echo "usage: $0 [core|r4] [<tag>]" >&2
  exit 2
fi
case "$lane" in
  core)
    default_tag="r4ci/umrs-server-core-smoke:local"
    dockerfile="$root/umrs/docker/Dockerfile.server"
    context="$root/umrs"
    smoke_command=(python /opt/umrs/server-image-smoke.py --core-only)
    run_env=()
    ;;
  r4)
    default_tag="r4ci/umrs-server-r4-smoke:local"
    dockerfile="$root/umrs/docker/Dockerfile.server-r4"
    context="$root"
    smoke_command=(python -m umrs_r4.image_smoke)
    run_env=(--env UMRS_EXTENSIONS=r4 --env "UMRS_R4_MCP=${UMRS_R4_MCP:-0}")
    ;;
  *)
    echo "unknown image lane '$lane' (expected core or r4)" >&2
    exit 2
    ;;
esac
tag="${2:-$default_tag}"
cli="${CONTAINER_CLI:-$(command -v docker >/dev/null 2>&1 && echo docker || echo podman)}"
cpu_index="https://download.pytorch.org/whl/cpu"
built=0

cleanup() {
  if [ "$built" = "1" ] && [ "${KEEP_IMAGE:-0}" != "1" ]; then
    "$cli" rmi "$tag" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

# docker's buildx docker-container driver (the CI runner) keeps the result in
# the build cache unless told to load it; `run` then tried to pull the tag.
load=()
if [ "$cli" = docker ]; then load=(--load); fi
r4_args=()
if [ "$lane" = r4 ]; then r4_args=(--build-arg "UMRS_R4_MCP=${UMRS_R4_MCP:-0}"); fi

start=$(date +%s)
"$cli" build "${load[@]}" \
  --build-arg TORCH_INDEX_URL="$cpu_index" \
  --build-arg UMRS_BUNDLE_TEXT_EMBEDDER=0 \
  --build-arg UMRS_BUNDLE_INGEST_MODELS=0 \
  "${r4_args[@]}" \
  -f "$dockerfile" -t "$tag" "$context"
built=1
"$cli" run --rm --network=none "${run_env[@]}" "$tag" "${smoke_command[@]}"
echo "image smoke: PASS ($lane, $tag, $(( $(date +%s) - start )) s, $("$cli" image inspect --format '{{.Size}}' "$tag") bytes)"
