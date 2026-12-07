#!/usr/bin/env bash
# Synthetic startup input used by tests; it is not a production entry point.
set -euo pipefail
cd "$(dirname "$0")"
SCRIPT_DIR="$(pwd)"

ENV_UMRS_SERVER_HOST="${UMRS_SERVER_HOST:-}"
ENV_UMRS_FRONT_COMPOSE_FILE="${UMRS_FRONT_COMPOSE_FILE:-}"
ENV_UMRS_FRONT_CONFIG_ROOT="${UMRS_FRONT_CONFIG_ROOT:-}"
set -o allexport
# shellcheck source=/dev/null
source .env
set +o allexport
[[ -n "$ENV_UMRS_SERVER_HOST" ]] && UMRS_SERVER_HOST="$ENV_UMRS_SERVER_HOST"
[[ -n "$ENV_UMRS_FRONT_COMPOSE_FILE" ]] && UMRS_FRONT_COMPOSE_FILE="$ENV_UMRS_FRONT_COMPOSE_FILE"
[[ -n "$ENV_UMRS_FRONT_CONFIG_ROOT" ]] && UMRS_FRONT_CONFIG_ROOT="$ENV_UMRS_FRONT_CONFIG_ROOT"
COMPOSE_FILE="${UMRS_FRONT_COMPOSE_FILE:-${SCRIPT_DIR}/docker-compose.yaml}"
COMPOSE_ARGS=(--project-directory "$SCRIPT_DIR" -f "$COMPOSE_FILE")

export S3_BIND="${S3_BIND:-${MINIO_BIND:-0.0.0.0}}"
echo "WARNING: S3 API will bind ${S3_BIND}"

_pg_cmd() { podman exec umrs-postgres psql -U "${POSTGRES_USER:-umrs}" "$@"; }
_ensure_front_db() {
    local db="$1" found="" checked=0
    for _ in 1 2 3 4 5; do
        if found=$(_pg_cmd -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='${db}'"); then
            checked=1
            break
        fi
        sleep 2
    done
    if [[ "$checked" != 1 ]]; then
        echo "  WARNING: could not check database ${db}; leaving its creation to the server"
        return 0
    fi
    [[ "$found" == "1" ]] && return 0
    _pg_cmd -d postgres -c "CREATE DATABASE ${db};" || true
}
_ensure_front_db "${POSTGRES_DB_ALPHA:-front_alpha}"
_ensure_front_db "${POSTGRES_DB_BETA:-front_beta}"

podman compose "${COMPOSE_ARGS[@]}" up -d postgres seaweedfs

if [[ -z "${UMRS_DOCMODELS_TOKEN:-}" ]]; then
    UMRS_DOCMODELS_TOKEN="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
    printf '\nUMRS_DOCMODELS_TOKEN=%s\n' "$UMRS_DOCMODELS_TOKEN" >> "${SCRIPT_DIR}/.env"
fi
export UMRS_DOCMODELS_TOKEN
podman rm -f umrs-docmodels 2>/dev/null || true
if [[ "${UMRS_FRONT_ENABLE_DOCMODELS:-true}" == "true" ]]; then
    if podman compose "${COMPOSE_ARGS[@]}" up -d umrs-docmodels; then
        echo "umrs-docmodels started"
    fi
else
    for _front in ALPHA BETA; do
        _url_var="UMRS_${_front}_KNOWLEDGE_DOCMODELS_URL"
        [[ -n "${!_url_var:-}" ]] || export "${_url_var}=off"
    done
fi

podman compose "${COMPOSE_ARGS[@]}" up -d \
    umrs-server-alpha \
    umrs-server-beta

# ─── umrs-docmodels readiness (report only) ──────────────────────────────────
if [[ "${UMRS_FRONT_ENABLE_DOCMODELS:-true}" == "true" ]]; then
    curl -sf "http://127.0.0.1:${UMRS_DOCMODELS_HOST_PORT:-8091}/readyz" >/dev/null || true
fi
# ─── Verify servers started ──────────────────────────────────────────────────
podman compose "${COMPOSE_ARGS[@]}" ps
