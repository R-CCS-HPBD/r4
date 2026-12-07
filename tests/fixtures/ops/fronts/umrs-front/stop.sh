#!/usr/bin/env bash
# Synthetic stop input used to test external-Compose runtime path behavior.
set -euo pipefail
cd "$(dirname "$0")"
SCRIPT_DIR="$(pwd)"
if [[ -z "${UMRS_FRONT_COMPOSE_FILE:-}" && -f .env ]]; then
    UMRS_FRONT_COMPOSE_FILE="$(
        set +u
        # shellcheck source=/dev/null
        source .env
        printf '%s' "${UMRS_FRONT_COMPOSE_FILE:-}"
    )"
fi
COMPOSE_FILE="${UMRS_FRONT_COMPOSE_FILE:-${SCRIPT_DIR}/docker-compose.yaml}"
COMPOSE_ARGS=(--project-directory "$SCRIPT_DIR" -f "$COMPOSE_FILE")

if [[ -f "$COMPOSE_FILE" ]]; then
    podman compose "${COMPOSE_ARGS[@]}" stop umrs-server-alpha umrs-server-beta 2>/dev/null || true
    podman compose "${COMPOSE_ARGS[@]}" rm -f umrs-server-alpha umrs-server-beta 2>/dev/null || true
else
    podman stop umrs-server-alpha umrs-server-beta 2>/dev/null || true
    podman rm -f umrs-server-alpha umrs-server-beta 2>/dev/null || true
fi

if [[ "${1:-}" == "--server" ]]; then
    exit 0
fi
podman stop umrs-docmodels 2>/dev/null || true
podman rm -f umrs-docmodels 2>/dev/null || true
