#!/usr/bin/env bash
# Synthetic setup input; only the generic S3 binding example is exercised.
set -euo pipefail
cat >> .env.example <<'EOF'
S3_BIND=0.0.0.0
# Set to 127.0.0.1 for tunnel-only deployments
EOF
