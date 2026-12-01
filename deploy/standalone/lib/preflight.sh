# shellcheck shell=bash
# Preflight: check the host, refuse early and by name, and fix what can be
# fixed (onboarding plan §2 Phase 1, 2026-10-15).
#
#   - host tools (python3, curl, nc, openssl), with the exact install line;
#   - memory in MiB with a tolerance (lib/host.sh), the WSL2 VM's limit with
#     the exact .wslconfig fix, Docker Desktop's VM (macOS, Linux, WSL2);
#   - WSL2 systemd: required for rootless podman, a warning under Docker
#     Desktop;
#   - the macOS podman machine: present, RUNNING (podman info answers) and
#     big enough; quickstart offers to create, start or resize it, which runs
#     only with --yes or an interactive yes; then `podman compose` must run;
#   - disk;
#   - ports 8080 and 5555-5563 free or held by this stack; dev ports held by
#     another program are moved in env/local.env by quickstart, refused with
#     the fix line otherwise. A moved port never lands on a port the stack
#     itself publishes.
#   - profile P2 (STANDALONE_HPC=1, 2026-11-24 slice S-D62-4): site.hpc.yaml
#     exists and every key the cluster lane needs carries a real value, and
#     the SSH key and known_hosts files compose.hpc.yaml mounts are usable.
#   - the deploy profile (2026-11-24 slice S-D62-2): P1 or P2 with the
#     active env overlay, env/local.env and the shell's knobs, through
#     tools/standalone_profile_validator.py; a dev knob in a hardened
#     overlay (or a relaxed gate in any) is refused by its rule name.
#
# One pass per process: quickstart, bootstrap and up all call it.
# Needs: lib/common.sh, state.sh, host.sh, and from standalone.sh: HERE,
# MIN_RAM_GB, MIN_DISK_GB, MIN_BUILD_DISK_GB, detect_engine, cfg_get,
# model_host, hpc_wanted.

cmd_preflight() {
  [[ "${PREFLIGHT_PASSED:-0}" == 1 ]] && return 0
  detect_engine
  ok "engine: ${COMPOSE[*]}"
  # Nothing that grows or resizes a VM may run before the host disk floor, and
  # no new secrets may be generated for a volume whose originals are missing.
  preflight_disk
  preflight_store_secrets
  preflight_tools
  case "$(uname -s)" in
    Linux) preflight_linux ;;
    Darwin) preflight_macos ;;
    *) die "unsupported host OS '$(uname -s)'. Linux, macOS and WSL2 are supported; native Windows is not (no win32 console binary)." ;;
  esac
  preflight_ports
  preflight_hpc_site
  preflight_profile
  warn_other_checkout
  PREFLIGHT_PASSED=1
}

# ── the deploy profile (S-D62-2) ───────────────────────────────────────────
# The overlays as this host composes them: base.env, profile.<active>.env,
# env/local.env, env/.env.secrets, then the shell (a variable set there wins
# at compose time).
PROFILE_VALIDATOR="${HERE}/../../tools/standalone_profile_validator.py"

preflight_profile() {
  local env_profile profile=P1 out
  env_profile="$(resolve_profile hardened)"
  if hpc_wanted; then profile=P2; fi
  [[ -f "$PROFILE_VALIDATOR" ]] || die "the profile validator is missing (${PROFILE_VALIDATOR}); run from a full checkout."
  local args=(--profile "$profile" --env-profile "$env_profile" --dir "$HERE" --environ)
  if [[ -f "$LOCAL_ENV" ]]; then args+=(--env "$LOCAL_ENV"); fi
  # load_env passes the generated secrets file LAST, so a knob written there
  # wins at compose time; check it too (review 2026-11-24).
  if [[ -f "$SECRETS" ]]; then args+=(--env "$SECRETS"); fi
  out="$(python3 "$PROFILE_VALIDATOR" "${args[@]}" 2>&1)" || die "the ${profile} ${env_profile} profile is refused:
${out}
   Remove that setting from env/local.env, env/.env.secrets or your shell. Relaxed development settings belong to the dev profile only, chosen on purpose (./standalone.sh up --dev)."
  ok "profile ${profile} (${env_profile}): no relaxed control"
}

# ── profile P2: your own Slurm cluster ─────────────────────────────────────
# site.hpc.yaml (from site.hpc.example.yaml) is read without a YAML parser on
# the host: a key's value is the text after `key:` on a non-comment line, with
# a trailing comment and quotes removed. A key left empty, "" or as its
# <placeholder> would open the lane with a value that cannot work, or keep it
# shut without saying why (UMRS opens it on non-empty values alone), so each
# is refused here by name.
HPC_SITE_REQUIRED_KEYS="partition operator login consent_ref image image_archive_dir workdir_root helper_path venue_script ssh_target ssh_user"
HPC_SITE_ABSOLUTE_KEYS="image_archive_dir workdir_root helper_path venue_script slurm_job_info_dir slurm_wrapper_script"
# Not part of P2 and unset in the example (model serving on the cluster). If
# set anyway, a <placeholder> or relative value is refused: UMRS would send
# it, unquoted, into a shell command on the login node (review 2026-11-24).
HPC_SITE_OPTIONAL_KEYS="slurm_job_info_dir slurm_wrapper_script"

preflight_hpc_site() {
  hpc_wanted || return 0
  local site="${HERE}/site.hpc.yaml" bad
  [[ -f "$site" ]] || die "STANDALONE_HPC=1 but ${site} does not exist.
   Start from the example: cp site.hpc.example.yaml site.hpc.yaml, then fill in every <placeholder> (README, Profile P2)."
  bad="$(hpc_site_problems "$site")"
  [[ -z "$bad" ]] || die "site.hpc.yaml is not ready for profile P2:
${bad}
   Fill each in (README, Profile P2 names every key), then run this again."
  hpc_ssh_files "$(hpc_site_value "$site" ssh_target)" "$(hpc_site_value "$site" ssh_port)"
  ok "profile P2: site.hpc.yaml names your cluster ($(hpc_site_value "$site" ssh_target))"
}

# Every value of KEY in FILE, one line each. Args: file key.
hpc_site_values() {
  awk -v k="$2" '
    /^[[:space:]]*#/ { next }
    { line = $0; sub(/[[:space:]]+#.*$/, "", line) }
    match(line, "^[[:space:]]*" k ":") {
      v = substr(line, RLENGTH + 1)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", v)
      gsub(/^["\047]|["\047]$/, "", v)
      print v; seen = 1
    }
    END { if (!seen) print "" }' "$1"
}

hpc_site_value() { hpc_site_values "$1" "$2" | head -1; }

# What is wrong with one VALUE of KEY, or nothing. Args: key value.
hpc_value_problem() {
  local key="$1" value="$2"
  if [[ -z "$value" ]]; then printf 'empty'; return 0; fi
  if [[ "$value" == *"<"*">"* ]]; then printf 'still the placeholder %s' "$value"; return 0; fi
  if [[ " ${HPC_SITE_ABSOLUTE_KEYS} " == *" ${key} "* && "$value" != /* ]]; then
    printf 'must be an absolute path on the cluster (got %s)' "$value"; return 0
  fi
  if [[ "$key" == image && ( "$value" != *:* || "$value" == *@* ) ]]; then
    printf 'must be name:tag, no digest (got %s): the name stage_step_image.sh prints' "$value"
  fi
}

# One "  - key: problem" line per bad value, the lane switches included.
hpc_site_problems() {
  local site="$1" key value why
  for key in $HPC_SITE_REQUIRED_KEYS; do
    while IFS= read -r value; do
      why="$(hpc_value_problem "$key" "$value")"
      [[ -z "$why" ]] || printf '  - %s: %s\n' "$key" "$why"
    done < <(hpc_site_values "$site" "$key")
  done
  hpc_optional_problems "$site"
  [[ "$(hpc_site_value "$site" kind)" == slurm-remote ]] || printf '  - scheduler.kind: must be slurm-remote\n'
  [[ "$(hpc_site_value "$site" remote_enabled)" == true ]] || printf '  - step_executor.remote_enabled: must be true\n'
  [[ "$(hpc_site_value "$site" extends)" == site.yaml ]] || printf '  - extends: must be site.yaml (the P1 file compose mounts beside it)\n'
}

# The same lines for HPC_SITE_OPTIONAL_KEYS, which may be absent or empty.
hpc_optional_problems() {
  local site="$1" key value why
  for key in $HPC_SITE_OPTIONAL_KEYS; do
    while IFS= read -r value; do
      [[ -n "$value" ]] || continue
      why="$(hpc_value_problem "$key" "$value")"
      [[ -z "$why" ]] || printf '  - %s: %s\n' "$key" "$why"
    done < <(hpc_site_values "$site" "$key")
  done
}

# The files compose.hpc.yaml mounts. Args: ssh_target ssh_port.
hpc_ssh_files() {
  local key known
  key="$(cfg_get STANDALONE_HPC_SSH_KEY)"; known="$(cfg_get STANDALONE_HPC_KNOWN_HOSTS)"
  [[ -n "$key" && -f "$key" ]] || die "profile P2 needs STANDALONE_HPC_SSH_KEY=<private key file> in env/local.env (got '${key}'): one key without a passphrase, used only for the cluster."
  [[ "$(file_mode "$key")" =~ ^[0-7]00$ ]] || die "${key} is readable by others (mode $(file_mode "$key")); ssh refuses it. Fix: chmod 600 ${key}"
  [[ -n "$known" && -f "$known" ]] || die "profile P2 needs STANDALONE_HPC_KNOWN_HOSTS=<known_hosts file> in env/local.env (got '${known}'), holding the login node's host key."
  hpc_host_known "$known" "$1" "${2:-22}"
}

file_mode() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; }

# The login node's host key must already be in the file: the container's ssh
# would otherwise trust whatever key answers first and forget it.
hpc_host_known() {
  local known="$1" host="$2" port="$3" name="$2"
  [[ "$port" == 22 ]] || name="[${host}]:${port}"
  if ! command -v ssh-keygen >/dev/null 2>&1; then
    warn "ssh-keygen not found: cannot check that ${known} holds ${name}'s host key"
    return 0
  fi
  ssh-keygen -F "$name" -f "$known" >/dev/null 2>&1 || die "${known} has no host key for ${name}.
   Log in once by hand (ssh ${host}), check the fingerprint with your cluster's documentation, then:
   ssh-keygen -F '${name}' >> ${known}"
}

preflight_tools() {
  local missing; missing="$(missing_tools)"
  if [[ -z "$missing" ]]; then ok "host tools: ${HOST_TOOLS}"; return 0; fi
  # shellcheck disable=SC2086  # one word per tool
  die "missing host tools: ${missing}. Install them:
   $(tools_fix_line "$(os_id)" $missing)"
}

# ── memory ────────────────────────────────────────────────────────────────
# Args: mem_mib what need_gb.
preflight_ram() {
  local mem="$1" what="$2" need="$3"
  if mem_at_least "$mem" "$need"; then
    ok "${what} $(mib_as_gib "$mem") GiB (floor ${need} GB, ${RAM_TOLERANCE_PCT}% tolerance)"
    return 0
  fi
  if is_wsl; then
    die "the WSL2 VM has $(mib_as_gib "$mem") GiB; the stack needs ${need} GB.
   $(wslconfig_fix "$need" "$(wslconfig_path)")"
  fi
  die "${what} $(mib_as_gib "$mem") GiB < required ${need} GB (STANDALONE_MIN_RAM_GB)"
}

# ── Linux and WSL2 ────────────────────────────────────────────────────────
# Under Docker Desktop (Linux or WSL2) the containers get Desktop's VM, not
# the host's memory.
preflight_linux() {
  if [[ "$ENGINE" == docker ]] && docker_is_desktop; then
    preflight_ram "$(docker_mem_mib)" "Docker Desktop VM" "$(vm_need_gb)"
  else
    preflight_ram "$(host_mem_mib)" "RAM" "$MIN_RAM_GB"
  fi
  if [[ "$ENGINE" == podman ]]; then preflight_cgroup; fi
  if is_wsl; then preflight_wsl; fi
  return 0
}

# cgroup v2 delegation is what makes rootless podman's resource limits real
# (a rootful Docker daemon enforces them itself).
preflight_cgroup() {
  local ctl
  if [[ ! -r /sys/fs/cgroup/cgroup.controllers ]]; then
    warn "cgroup v2 not detected — resource limits may be ignored"
    return 0
  fi
  ctl="$(cat "/sys/fs/cgroup/user.slice/user-$(id -u).slice/user@$(id -u).service/cgroup.controllers" 2>/dev/null || true)"
  if [[ "$ctl" != *cpu* || "$ctl" != *memory* ]]; then
    warn "cgroup v2 cpu+memory are not delegated to your user; mem_limit/cpus will be ignored."
    info "fix: sudo mkdir -p /etc/systemd/system/user@.service.d && add Delegate=cpu cpuset io memory pids"
  else
    ok "cgroup v2 delegation: ${ctl}"
  fi
}

# WSL2 is the supported Windows path (ADR-090 D-7); native Windows is refused.
preflight_wsl() {
  local sd=0 dd=0
  if wsl_has_systemd; then sd=1; fi
  if [[ "$ENGINE" == docker ]] && docker_is_desktop; then dd=1; fi
  case "$(wsl_systemd_verdict "$sd" "$dd")" in
    ok) ok "WSL2 with systemd" ;;
    warn) warn "WSL2 without systemd: fine for Docker Desktop's engine. Rootless podman needs it: [boot] systemd=true in /etc/wsl.conf, then wsl --shutdown." ;;
    *) die "WSL2 without systemd. Add to /etc/wsl.conf:
     [boot]
     systemd=true
   then in PowerShell: wsl --shutdown. Rootless podman needs it (loginctl enable-linger, user services); Docker Desktop with WSL integration does not." ;;
  esac
  case "$HERE" in /mnt/*) warn "running from /mnt/* — put the checkout and volumes on native ext4, not DrvFs" ;; esac
  return 0
}

# ── macOS ─────────────────────────────────────────────────────────────────
# The VM carries the platform services. Only minimal services plus the host's
# own ollama use the 8 GB laptop VM; full docmodels or a second ollama inside
# the VM retain MIN_RAM_GB. Linux rootless/WSL still use the host's full RAM.
vm_need_gb() {
  if [[ "$(model_host)" == native ]] && minimal_wanted; then
    printf '%s' "${STANDALONE_MIN_VM_GB_NATIVE:-8}"
  else
    printf '%s' "$MIN_RAM_GB"
  fi
}

preflight_macos() {
  local need; need="$(vm_need_gb)"
  if [[ "$ENGINE" == docker ]]; then preflight_docker_desktop "$need"; return 0; fi
  if ! podman machine inspect >/dev/null 2>&1; then podman_machine_create "$need"; fi
  if ! podman info >/dev/null 2>&1; then podman_machine_start; fi
  podman_machine_fit "$need"
  podman_machine_report
  podman_compose_ready
}

# A VM of 0 MiB is a daemon that does not answer: Docker Desktop not started.
preflight_docker_desktop() {
  local need="$1" mem; mem="$(docker_mem_mib)"
  (( mem > 0 )) || die "Docker Desktop does not answer (docker info fails). Start Docker Desktop, then run this again."
  if ! mem_at_least "$mem" "$need"; then
    die "Docker Desktop gives its VM $(mib_as_gib "$mem") GiB; the stack needs ${need} GB.
   Fix: Docker Desktop > Settings > Resources > Memory: ${need} GB, then Apply & restart."
  fi
  ok "macOS + Docker Desktop (VM $(mib_as_gib "$mem") GiB)"
}

podman_machine_create() {
  local need="$1" size m c d line host
  host="$(host_mem_mib)"
  size="$(podman_vm_size "$host" "$need" "$(cpu_count)" "$(free_disk_gb "$HERE")")" \
    || die "this Mac has $(mib_as_gib "$host") GiB: a ${need} GB podman machine would leave macOS under 4 GiB.
   For 8 GB, select STANDALONE_MINIMAL=1 and native Ollama (https://ollama.com/download); full or model-in-container needs ${need} GB."
  read -r m c d <<<"$size"
  line="podman machine init --memory ${m} --cpus ${c} --disk-size ${d} && podman machine start"
  confirm "No podman machine yet. Create one with ${m} MiB, ${c} CPUs and a ${d} GB disk, and start it?" \
    || die "no podman machine. Create it:  ${line}"
  if ! { podman machine init --memory "$m" --cpus "$c" --disk-size "$d" && podman machine start; }; then
    die "creating the podman machine failed. By hand:  ${line}"
  fi
}

podman_machine_start() {
  confirm "The podman machine is not running. Start it?" \
    || die "the podman machine is not running (podman info fails). Start it:  podman machine start"
  podman machine start || die "podman machine start failed"
  podman info >/dev/null 2>&1 || die "the podman machine started but podman info still fails"
}

podman_machine_value() {
  local v; v="$(podman machine inspect --format "{{.Resources.$1}}" 2>/dev/null | head -1 || true)"
  [[ "$v" =~ ^[0-9]+$ ]] || v=0
  printf '%s' "$v"
}

# Memory: the fix line names the size actually needed (need_gb), and runs
# with consent. podman reports the machine's memory in MiB.
podman_machine_fit() {
  local need="$1" mem cpus want line
  mem="$(podman_machine_value Memory)"
  mem_at_least "$mem" "$need" && return 0
  cpus="$(podman_machine_value CPUs)"; (( cpus >= 2 )) || cpus=2
  want=$((need * 1024))
  line="$(podman_vm_fix_line "$want" "$cpus")"
  if (( $(host_mem_mib) - want < 4096 )); then
    die "the podman machine has $(mib_as_gib "$mem") GiB (< ${need} GB), and this Mac cannot spare ${need} GB.
   For 8 GB, select STANDALONE_MINIMAL=1 and native Ollama (https://ollama.com/download); full or model-in-container needs ${need} GB."
  fi
  confirm "The podman machine has $(mib_as_gib "$mem") GiB; the stack needs ${need} GB. Resize it to ${want} MiB (stop, set, start)?" \
    || die "the podman machine has $(mib_as_gib "$mem") GiB (< ${need} GB). Fix:  ${line}"
  if ! { podman machine stop && podman machine set --memory "$want" --cpus "$cpus" && podman machine start; }; then
    die "resizing the podman machine failed. By hand:  ${line}"
  fi
}

# The VM's virtual disk is a SPARSE FILE on the host: a build inside the VM
# can grow it until macOS itself runs out. Measured 2026-10-08 — one image
# build took the host from 35 GB free to 0.12 GB and killed the VM; pruning
# inside does not return space. A warning: the hard floor (host free vs
# MIN_DISK_GB) is what caught that incident.
podman_machine_report() {
  local mem cpus vm_disk host_free
  mem="$(podman_machine_value Memory)"; cpus="$(podman_machine_value CPUs)"
  vm_disk="$(podman_machine_value DiskSize)"; host_free="$(free_disk_gb "$HERE")"
  if (( vm_disk > host_free )); then
    warn "podman machine disk is ${vm_disk} GB but macOS has only ${host_free} GB free."
    info "The VM image is sparse and a build can grow it until the HOST fills, which kills the VM mid-build."
    info "If a build dies with 'ssh: handshake failed', this is why: podman machine rm -f && podman machine init --disk-size ${host_free} --memory ${mem} --cpus ${cpus}"
  fi
  ok "podman machine: running, $(mib_as_gib "$mem") GiB RAM, ${cpus} CPUs, ${vm_disk} GB disk (host has ${host_free} GB free)"
}

# ── disk ──────────────────────────────────────────────────────────────────
preflight_disk() {
  local free_gb; free_gb="$(free_disk_gb "$HERE")"
  (( free_gb >= MIN_DISK_GB )) || die "free disk ${free_gb} GB < ${MIN_DISK_GB} GB needed to RUN the stack"
  # The build floor applies only to STANDALONE_BUILD=1: the default pulls the
  # published image (repo-rename plan P4).
  if build_wanted && (( free_gb < MIN_BUILD_DISK_GB )); then
    warn "disk ${free_gb} GB is under the ${MIN_BUILD_DISK_GB} GB a from-scratch image BUILD needs (~16 GB transient)."
    info "Running pre-built images is fine. If a build is required, free space first."
  else
    ok "disk ${free_gb} GB free"
  fi
}

# A newly cloned checkout can see an older stack's volume but not its gitignored
# secrets. Refuse before cmd_bootstrap writes a replacement that cannot rekey it.
preflight_store_secrets() {
  [[ -f "$SECRETS" ]] && return 0
  local vol info; vol="$(stack_project)_pg_data"
  info="$("$ENGINE_BIN" volume inspect "$vol" 2>/dev/null)" || return 0
  [[ -n "$info" ]] || return 0
  store_credentials_die "$vol"
}

# ── ports ─────────────────────────────────────────────────────────────────
stack_project() { local p; p="$(cfg_get COMPOSE_PROJECT_NAME)"; printf '%s' "${p:-ai4s-standalone}"; }

# Why PORT cannot be used; nothing when it is this stack's own.
port_conflict() {
  local holder
  holder="$(port_holder "$1")"
  if [[ -z "$holder" ]]; then printf 'another program (not a container)'; return 0; fi
  case "$(holder_kind "$holder" "$ENGINE" "$(stack_project)")" in
    ours) return 0 ;;
    other-engine) printf 'this stack under %s (%s): stop it there, or run with STANDALONE_ENGINE=%s' \
      "${holder%% *}" "${holder#* }" "${holder%% *}" ;;
    *) printf '%s container %s' "${holder%% *}" "${holder#* }" ;;
  esac
}

preflight_ports() {
  local p why
  for p in $REQUIRED_PORTS; do
    port_busy "$p" || continue
    why="$(port_conflict "$p")"
    [[ -z "$why" ]] || die "port 127.0.0.1:${p} is in use by ${why}. The stack needs 8080 and 5555-5563: the r4 client and the ZMQ data range name them."
  done
  if [[ "$(resolve_profile hardened)" == dev ]]; then preflight_dev_ports; fi
  ok "ports 8080 and 5555-5563: free or held by this stack"
}

# ── one stack per machine ─────────────────────────────────────────────────
# Every checkout drives the same compose project, so another clone or
# worktree's bootstrap/up/reset acts on the stack running from here (a
# bootstrap without env/.secrets would give its stores new secrets). Compose
# labels each container with the directory it ran from.
stack_owner_dir() {
  local id
  id="$("$ENGINE_BIN" ps -q --filter "label=com.docker.compose.project=$(stack_project)" 2>/dev/null | head -1)"
  [[ -n "$id" ]] || return 0
  "$ENGINE_BIN" inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$id" 2>/dev/null || true
}

# Whether two paths name one directory (symlinks resolved when they exist).
same_dir() {
  local a b
  a="$(cd "$1" 2>/dev/null && pwd -P)" || a="$1"
  b="$(cd "$2" 2>/dev/null && pwd -P)" || b="$2"
  [[ "$a" == "$b" ]]
}

warn_other_checkout() {
  local owner; owner="$(stack_owner_dir)"
  if [[ -z "$owner" || "$owner" == "<no value>" ]] || same_dir "$owner" "$HERE"; then return 0; fi
  warn "the stack '$(stack_project)' is running from another checkout: ${owner}
  Commands here act on THAT stack (bootstrap without its env/.secrets gives its stores new secrets; reset wipes its data).
  Use that checkout, or stop it there first: ./standalone.sh down"
}

# The host port a dev variable publishes: its value, else its default.
dev_port_value() {
  local pair="$1" port; port="$(cfg_get "${pair%%:*}")"
  printf '%s' "${port:-${pair#*:}}"
}

# Every host port the stack will publish (the fixed ones and each dev
# variable's current value), so a moved port never lands on one of them.
stack_ports() {
  local pair out="$REQUIRED_PORTS"
  for pair in $DEV_PORT_VARS; do out="${out} $(dev_port_value "$pair")"; done
  printf '%s' "$out"
}

preflight_dev_ports() {
  local pair var port why
  for pair in $DEV_PORT_VARS; do
    var="${pair%%:*}"
    port="$(dev_port_value "$pair")"
    port_busy "$port" || continue
    why="$(port_conflict "$port")"
    [[ -n "$why" ]] && dev_port_move "$var" "$port" "$why"
  done
  return 0
}

# A dev debugging port held by another program: quickstart moves it in
# env/local.env (unless you set it); every other verb stops with the line.
# The new port is free now and is none the stack publishes (stack_ports is
# read again after each move, so two moves never pick the same port).
dev_port_move() {
  local var="$1" port="$2" why="$3" new
  # shellcheck disable=SC2046  # one word per port
  new="$(free_port_from $((port + 1)) $(stack_ports))" || die "no free port near ${port} for ${var}"
  if [[ "${QS_MOVE_DEV_PORTS:-0}" == 1 ]] && ! user_set "$var"; then
    auto_set "$var" "$new"
    info "dev port ${port} is held by ${why}: ${var}=${new} in env/local.env"
    return 0
  fi
  die "dev port 127.0.0.1:${port} (${var}) is held by ${why}.
   Put ${var}=${new} in env/local.env (the dev profile publishes it on loopback for debugging only)."
}
