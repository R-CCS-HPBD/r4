#!/usr/bin/env bash
set -euo pipefail

# Generic fine-tune wrapper (ADR-047 Phase FINE), driven entirely by the
# backend/site environment. Site paths and image locations are mandatory
# external configuration; no institution-specific fallback is packaged.

log() { echo "[finetune-adapter $(date -u +%H:%M:%S)] $*"; }
fatal() { log "FATAL: $*"; write_info FAILED "$*"; exit 1; }

_DEFAULT_JOB_INFO_DIR="${SLURM_SUBMIT_DIR:-$(cd "$(dirname "$0")" && pwd)}/jobs"
JOB_INFO_DIR="${JOB_INFO_DIR:-${_DEFAULT_JOB_INFO_DIR}}"
INFO_FILE="${JOB_INFO_DIR}/finetune-${R4_FINETUNE_JOB_ID}-${R4_FINETUNE_ATTEMPT_ID}.info"

write_info() {
  mkdir -p "${JOB_INFO_DIR}"
  {
    echo "STATUS=$1"
    echo "JOB_ID=${R4_FINETUNE_JOB_ID:-}"
    echo "ATTEMPT_ID=${R4_FINETUNE_ATTEMPT_ID:-}"
    echo "SLURM_JOB_ID=${SLURM_JOB_ID:-}"
    echo "NODE=${SLURMD_NODENAME:-}"
    echo "ADAPTER_OUT=${ADAPTER_OUT:-}"
    echo "UPLOAD_REF=${R4_FINETUNE_UPLOAD_REF:-}"
    echo "NOTE=$2"
    echo "UPDATED=$(date -u +%FT%TZ)"
  } > "${INFO_FILE}.tmp" && mv "${INFO_FILE}.tmp" "${INFO_FILE}"
}

: "${R4_FINETUNE_JOB_ID:?required}" "${R4_FINETUNE_ATTEMPT_ID:?required}"
: "${R4_FINETUNE_TARGET_MODEL:?required}" "${R4_FINETUNE_DATASET_REF:?required}"
: "${R4_FINETUNE_ADAPTER_NAME:?required}" "${R4_FINETUNE_RANK:?required}"
: "${R4_FINETUNE_EPOCHS:?required}" "${R4_FINETUNE_MAX_SEQ_LEN:?required}"

SIF="${R4_FINETUNE_SIF:?set R4_FINETUNE_SIF to the training image path}"
if [[ -n "${R4_FINETUNE_MODEL_PATH:-}" ]]; then
  MODEL_PATH="${R4_FINETUNE_MODEL_PATH}"
else
  MODEL_ROOT="${R4_FINETUNE_MODEL_ROOT:?set R4_FINETUNE_MODEL_ROOT or R4_FINETUNE_MODEL_PATH}"
  MODEL_PATH="${MODEL_ROOT}/${R4_FINETUNE_TARGET_MODEL}"
fi
OUT_ROOT="${R4_FINETUNE_OUT_ROOT:?set R4_FINETUNE_OUT_ROOT to the adapter output root}"
ADAPTER_OUT="${OUT_ROOT}/${R4_FINETUNE_JOB_ID}/${R4_FINETUNE_ATTEMPT_ID}/${R4_FINETUNE_ADAPTER_NAME}"
TRAIN_PY="${R4_FINETUNE_TRAIN_PY:-$(cd "$(dirname "$0")" && pwd)/finetune_lora.py}"
STAGE_DIR="${OUT_ROOT}/.staging/${R4_FINETUNE_JOB_ID}/${R4_FINETUNE_ATTEMPT_ID}"
DATASET_PATH="${STAGE_DIR}/dataset.jsonl"

write_info PROVISIONING "wrapper start"
[[ -f "${SIF}" ]] || fatal "training SIF missing: ${SIF}"
[[ -d "${MODEL_PATH}" ]] || fatal "base model path missing: ${MODEL_PATH}"
[[ -f "${TRAIN_PY}" ]] || fatal "trainer entry missing: ${TRAIN_PY}"

command -v singularity >/dev/null || fatal "singularity not on PATH"
mkdir -p "${STAGE_DIR}" "${ADAPTER_OUT}"
if [[ -z "${AWS_ACCESS_KEY_ID:-}" || -z "${AWS_SECRET_ACCESS_KEY:-}" ]]; then
  fatal "no S3 creds in job env — dataset staging for ${R4_FINETUNE_DATASET_REF} refused"
fi

write_info PROVISIONING "dataset staging ${R4_FINETUNE_DATASET_REF}"
singularity exec --cleanenv \
  --env AWS_ACCESS_KEY_ID,AWS_SECRET_ACCESS_KEY,AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-us-east-1}" \
  --env S3_ENDPOINT_URL="${S3_ENDPOINT_URL:-}" \
  "${SIF}" /opt/venv/bin/python - "${R4_FINETUNE_DATASET_REF}" "${DATASET_PATH}" <<'PYEOF' \
  || fatal "dataset staging failed: ${R4_FINETUNE_DATASET_REF}"
import sys, boto3
ref, dest = sys.argv[1], sys.argv[2]
assert ref.startswith("s3://"), f"dataset_ref must be s3:// (got {ref})"
bucket, key = ref[5:].split("/", 1)
import os
endpoint = os.environ.get("S3_ENDPOINT_URL") or None
client = boto3.client("s3", endpoint_url=endpoint)
client.download_file(bucket, key, dest)
size = os.path.getsize(dest)
assert size > 0, "staged dataset is empty"
print(f"staged {ref} -> {dest} ({size} bytes)")
PYEOF

NGPUS="$(nvidia-smi -L 2>/dev/null | grep -c '^GPU ' || true)"
[[ "${NGPUS}" -ge 1 ]] || fatal "no GPUs visible on ${SLURMD_NODENAME:-node}"
log "training on ${NGPUS} GPU(s): rank=${R4_FINETUNE_RANK} epochs=${R4_FINETUNE_EPOCHS} max_seq_len=${R4_FINETUNE_MAX_SEQ_LEN}"

write_info TRAINING "lora start"
if ! singularity exec --nv --cleanenv \
    --bind "${MODEL_PATH}:${MODEL_PATH}:ro,${ADAPTER_OUT}:${ADAPTER_OUT},${STAGE_DIR}:${STAGE_DIR}:ro,${TRAIN_PY}:${TRAIN_PY}:ro" \
    --env R4_FINETUNE_MODEL_PATH="${MODEL_PATH}" \
    --env R4_FINETUNE_DATASET_PATH="${DATASET_PATH}" \
    --env R4_FINETUNE_ADAPTER_OUT="${ADAPTER_OUT}" \
    --env R4_FINETUNE_RANK="${R4_FINETUNE_RANK}" \
    --env R4_FINETUNE_EPOCHS="${R4_FINETUNE_EPOCHS}" \
    --env R4_FINETUNE_MAX_SEQ_LEN="${R4_FINETUNE_MAX_SEQ_LEN}" \
    --env R4_FINETUNE_NUM_GPUS="${NGPUS}" \
    --env HF_HUB_OFFLINE=1,TRANSFORMERS_OFFLINE=1 \
    "${SIF}" /opt/venv/bin/python "${TRAIN_PY}"; then
  fatal "training failed (see slurm log ${SLURM_JOB_ID:-?})"
fi

if [[ -n "${R4_FINETUNE_UPLOAD_REF:-}" ]]; then
  write_info UPLOADING "adapter -> ${R4_FINETUNE_UPLOAD_REF}"
  singularity exec --cleanenv \
    --env AWS_ACCESS_KEY_ID,AWS_SECRET_ACCESS_KEY,AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-us-east-1}" \
    --env S3_ENDPOINT_URL="${S3_ENDPOINT_URL:-}" \
    --bind "${ADAPTER_OUT}:${ADAPTER_OUT}:ro" \
    "${SIF}" /opt/venv/bin/python - "${R4_FINETUNE_UPLOAD_REF}" "${ADAPTER_OUT}" <<'PYEOF' \
    || fatal "adapter upload failed: ${R4_FINETUNE_UPLOAD_REF}"
import sys, os, boto3
ref, src = sys.argv[1], sys.argv[2]
assert ref.startswith("s3://"), f"upload ref must be s3:// (got {ref})"
bucket, prefix = ref[5:].split("/", 1)
endpoint = os.environ.get("S3_ENDPOINT_URL") or None
client = boto3.client("s3", endpoint_url=endpoint)
count = 0
for root, _dirs, files in os.walk(src):
    for name in files:
        path = os.path.join(root, name)
        rel = os.path.relpath(path, src)
        client.upload_file(path, bucket, f"{prefix.rstrip('/')}/{rel}")
        count += 1
assert count > 0, "no adapter files uploaded"
print(f"uploaded {count} files -> {ref}")
PYEOF
fi

rm -rf "${STAGE_DIR}"
write_info COMPLETED "adapter at ${ADAPTER_OUT}${R4_FINETUNE_UPLOAD_REF:+ (uploaded: ${R4_FINETUNE_UPLOAD_REF})}"
log "COMPLETED adapter=${ADAPTER_OUT}"
