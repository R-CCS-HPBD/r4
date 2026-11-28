# shellcheck shell=bash
# The staged podman step lane on this host (ADR-091, slice S-D64-3).
#
# site.yaml opts the stand-alone site into the local lane for uploaded step
# code (step_executor.uploaded_code_lane: podman, both profiles). Each step is
# a sibling container that the HOST's rootless podman runs, so the umrs
# container needs four values, which compose.yaml maps:
#
#   STANDALONE_PODMAN_SOCKET  the rootless podman API socket (`podman info`
#                             .Host.RemoteSocket.Path; inside the machine VM
#                             on macOS, which is where compose binds from)
#   STANDALONE_STEP_ROOT      the per-step workdir parent, mounted at the SAME
#                             path in the container: the sibling's `-v` is
#                             resolved by the podman host (ADR-090 D-7).
#                             STANDALONE_STEP_ROOT in env/local.env overrides
#                             the default under XDG_DATA_HOME
#   STANDALONE_STEP_USER      the host uid:gid the step runs as under
#                             --userns=keep-id (umrs UMRS_STEP_USER)
#   STANDALONE_STEP_IMAGE     the platform step image: the image umrs runs
#                             (compose.steplane-image.yaml, P1 only: on P2
#                             site.hpc.yaml names the cluster's image)
#
# Where the lane cannot work (the Docker engine, rootful podman, no socket, a
# root podman cannot name) compose.steplane-off.yaml switches the opt-in off,
# so uploaded code is refused BY NAME instead of failing inside a step, and
# the socket mount is /dev/null. There is never an in-process fallback.
#
# Pure helpers take their inputs as arguments, so tests call them with fixed
# values; step_lane_env reads the engine (needs detect_engine and FILE_ARGS).

# The default step root: <XDG_DATA_HOME or HOME/.local/share>/r4-standalone/steps.
step_lane_default_root() {
  printf '%s/r4-standalone/steps' "${1:-$2/.local/share}"
}

# Why ROOT cannot hold step workdirs, or nothing (step_executor.workdir_root
# rules: absolute, and no ':' or ',' that a podman volume cannot name).
step_lane_root_refusal() {
  case "$1" in
    /*) ;;
    *) printf 'STANDALONE_STEP_ROOT=%s is not an absolute path' "$1"; return 0 ;;
  esac
  case "$1" in
    *:* | *,*) printf "STANDALONE_STEP_ROOT=%s holds ':' or ',', which a podman volume cannot name" "$1" ;;
  esac
  return 0
}

# Why the lane is off for ENGINE, ROOTLESS (true|false; empty when podman
# did not answer) and SOCKET_EXISTS (true|false), or nothing.
step_lane_off_reason() {
  if [[ "$1" != podman ]]; then
    printf 'the engine is %s; the lane needs rootless podman (STANDALONE_ENGINE=podman)' "${1:-unknown}"
  elif [[ -z "$2" ]]; then
    printf "podman does not answer 'podman info'"
  elif [[ "$2" != true ]]; then
    printf 'podman runs rootful; the lane needs rootless podman (--userns=keep-id)'
  elif [[ "$3" != true ]]; then
    printf 'the podman API socket is not running (Linux: systemctl --user enable --now podman.socket)'
  fi
  return 0
}

# The step image: the image umrs runs. Under STANDALONE_BUILD=1 that is the
# local build named in compose.build.yaml (its first `image:`); else the
# pulled one (ensure_umrs_image puts it in the same store).
step_lane_image() {
  if build_wanted; then
    sed -n 's/^ *image: *//p' "$BUILD_OVERLAY" | head -n 1
  else
    umrs_image_ref
  fi
}

# "<rootless> <socket exists> <socket path>" from the podman engine; empty
# for any other engine or when podman does not answer.
step_lane_probe() {
  [[ "${ENGINE:-}" == podman ]] || return 0
  "${ENGINE_BIN:-podman}" info --format \
    '{{.Host.Security.Rootless}} {{.Host.RemoteSocket.Exists}} {{.Host.RemoteSocket.Path}}' \
    2>/dev/null || true
}

# Export the four values and, when the lane cannot work, add the overlay that
# switches it off. Called by load_env once the engine is known.
step_lane_env() {
  local rootless="" exists="" socket="" reason
  export STANDALONE_PODMAN_SOCKET STANDALONE_STEP_ROOT STANDALONE_STEP_USER STANDALONE_STEP_IMAGE
  STANDALONE_STEP_IMAGE="$(step_lane_image)"
  STANDALONE_STEP_USER="$(id -u):$(id -g)"
  STANDALONE_STEP_ROOT="$(cfg_get STANDALONE_STEP_ROOT)"
  STANDALONE_STEP_ROOT="${STANDALONE_STEP_ROOT:-$(step_lane_default_root "${XDG_DATA_HOME:-}" "$HOME")}"
  read -r rootless exists socket <<<"$(step_lane_probe)"
  reason="$(step_lane_off_reason "${ENGINE:-}" "$rootless" "$exists")"
  [[ -n "$reason" ]] || reason="$(step_lane_root_refusal "$STANDALONE_STEP_ROOT")"
  if [[ -z "$reason" ]] && ! mkdir -p "$STANDALONE_STEP_ROOT" 2>/dev/null; then
    reason="cannot create STANDALONE_STEP_ROOT=${STANDALONE_STEP_ROOT}"
  fi
  # P2: site.hpc.yaml names the cluster's step image (compose.steplane-image.yaml).
  hpc_wanted || FILE_ARGS+=(-f "$STEPLANE_IMAGE_OVERLAY")
  if [[ -n "$reason" ]]; then step_lane_off "$reason"; return 0; fi
  chmod 700 "$STANDALONE_STEP_ROOT" 2>/dev/null || true
  STANDALONE_PODMAN_SOCKET="${socket#unix://}"
  # shellcheck disable=SC2034  # read by standalone.sh cmd_doctor
  STEP_LANE_STATE="on (${STANDALONE_STEP_ROOT})"
}

# The lane is off: say why once, mount nothing real, and refuse by name.
step_lane_off() {
  STANDALONE_PODMAN_SOCKET=/dev/null
  STANDALONE_STEP_ROOT="$(step_lane_default_root "${XDG_DATA_HOME:-}" "$HOME")"
  mkdir -p "$STANDALONE_STEP_ROOT" 2>/dev/null || true
  FILE_ARGS+=(-f "$STEPLANE_OFF_OVERLAY")
  # shellcheck disable=SC2034  # read by standalone.sh cmd_doctor
  STEP_LANE_STATE="off: $1"
  warn "uploaded workflow steps are refused on this host: $1"
}
