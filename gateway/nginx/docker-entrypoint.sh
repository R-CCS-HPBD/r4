#!/bin/sh
# =============================================================================
# NGINX Gateway Entrypoint
# =============================================================================
# Substitutes environment variables in nginx.conf before starting.
# =============================================================================

set -e

# The workstation inference relay (/gw/infer/, S-D37-3) is optional. With
# UMRS_INFER_HOST set it reaches umrs-infer there (UMRS_INFER_PORT, default
# 8443). Unset (no umrs-infer in the graph), its upstream is a unix socket path
# nothing creates, so nginx starts and the route answers 503
# infer_relay_unavailable. Not a loopback TCP port: a host-networked gateway
# shares the host's loopback, and /gw/infer/ carries no auth_request.
if [ -n "${UMRS_INFER_HOST:-}" ]; then
    UMRS_INFER_UPSTREAM="${UMRS_INFER_HOST}:${UMRS_INFER_PORT:-8443}"
else
    UMRS_INFER_UPSTREAM="unix:/nonexistent/umrs-infer-not-configured.sock"
fi
export UMRS_INFER_UPSTREAM

# Substitute environment variables in nginx.conf. The single quotes are the
# point: envsubst gets the variable NAMES to replace, not their values.
# shellcheck disable=SC2016
envsubst '${LITELLM_HOST} ${LITELLM_PORT} ${UMRS_HOST} ${UMRS_PORT} ${A2L_HOST} ${A2L_PORT} ${SIDECAR_HOST} ${SIDECAR_PORT} ${UMRS_INFER_UPSTREAM}' \
    < /etc/nginx/nginx.conf.template \
    > /etc/nginx/nginx.conf

# shellcheck disable=SC2016
envsubst '${GATEWAY_PORT}' \
    < /etc/nginx/conf.d/server.conf \
    > /tmp/server.conf
mv /tmp/server.conf /etc/nginx/conf.d/server.conf

# Validate configuration
nginx -t

# Execute the main command
exec "$@"
