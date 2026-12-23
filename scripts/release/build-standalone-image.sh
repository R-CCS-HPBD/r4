#!/usr/bin/env bash
# Build and push the stand-alone UMRS image with rootless podman.
#
# The self-hosted lane of .github/workflows/standalone-image.yaml: those runner
# accounts have podman and no docker socket. Same Dockerfile, build arguments
# and labels as the hosted (buildx) lane; the result is one OCI index.
#
# Environment: IMAGE_TAGS (comma separated), PLATFORMS, LEAN_ARG, REVISION,
# UMRS_REVISION, REGISTRY_AUTH_FILE (written by `podman login` in the
# workflow), DIGEST_FILE (receives the index digest).
# Removes only the manifest list and the images it made.
set -euo pipefail
: "${IMAGE_TAGS:?}" "${PLATFORMS:?}" "${LEAN_ARG:?}" "${REVISION:?}"
: "${UMRS_REVISION:?}" "${REGISTRY_AUTH_FILE:?}" "${DIGEST_FILE:?}"

root="$(git rev-parse --show-toplevel)"
list="localhost/r4-standalone-build:${GITHUB_RUN_ID:-local}-${GITHUB_RUN_ATTEMPT:-1}"

cleanup() {
  local images=""
  images="$(podman manifest inspect "$list" 2>/dev/null \
    | python3 -c 'import json,sys; [print(m["digest"]) for m in json.load(sys.stdin)["manifests"]]' \
    2>/dev/null || true)"
  podman manifest rm "$list" >/dev/null 2>&1 || true
  local digest id
  for digest in $images; do
    id="$(podman images --all --no-trunc --filter "digest=$digest" --quiet 2>/dev/null | head -n 1)"
    [ -z "$id" ] || podman rmi "$id" >/dev/null 2>&1 || true
  done
}
trap cleanup EXIT

podman build --format oci --platform "$PLATFORMS" --manifest "$list" \
  --file "$root/umrs/docker/Dockerfile.server-r4" \
  --build-arg TORCH_INDEX_URL=https://download.pytorch.org/whl/cpu \
  --build-arg UMRS_BUNDLE_TEXT_EMBEDDER=1 \
  --build-arg UMRS_BUNDLE_INGEST_MODELS=1 \
  --build-arg "$LEAN_ARG" \
  --label org.opencontainers.image.title=r4-standalone-umrs \
  --label "org.opencontainers.image.description=UMRS server for the R4 stand-alone stack (CPU)" \
  --label org.opencontainers.image.source=https://github.com/R-CCS-HPBD/r4 \
  --label "org.opencontainers.image.revision=$REVISION" \
  --label org.opencontainers.image.licenses=Apache-2.0 \
  --label "io.r4.umrs.revision=$UMRS_REVISION" \
  "$root"

IFS=, read -r -a tags <<<"$IMAGE_TAGS"
first=""
for tag in "${tags[@]}"; do
  podman manifest push --all --format oci --digestfile "$DIGEST_FILE" "$list" "docker://$tag"
  digest="$(cat "$DIGEST_FILE")"
  case "$digest" in sha256:*) ;; *) echo "no digest for $tag" >&2; exit 1 ;; esac
  if [ -n "$first" ] && [ "$digest" != "$first" ]; then
    echo "tags of one build got different digests: $first, $digest" >&2
    exit 1
  fi
  first="$digest"
done
echo "pushed $first"
