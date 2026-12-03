# shellcheck shell=bash
# `quickstart` prerequisite bootstrap: downloads explicit, small, supported
# package sets, starts only the selected engine, and never edits shell files.
# A person approves one plan with yes/--yes; apt/dnf can then ask for sudo.
# Needs: lib/common.sh, host.sh, model.sh, client.sh, preflight.sh.

# PATH is per-process only. In particular, no ~/.profile, ~/.bashrc, launchctl
# proxy or container-engine socket is written here.
prereq_export_tool_paths() {
  local dir
  for dir in "${HOME}/.local/bin" "${HOME}/bin" /opt/homebrew/bin /usr/local/bin; do
    [[ -d "$dir" ]] || continue
    case ":${PATH}:" in
      *":${dir}:"*) ;;
      *) PATH="${dir}:${PATH}" ;;
    esac
  done
  export PATH
}

prereq_engine_choice() {
  local recorded; recorded="$(state_get engine)"
  if [[ -n "${STANDALONE_ENGINE:-}" ]]; then printf '%s' "$STANDALONE_ENGINE"
  elif [[ -n "$recorded" ]]; then printf '%s' "$recorded"
  elif command -v docker >/dev/null 2>&1 || docker_desktop_installed; then printf 'docker'
  else printf 'podman'
  fi
}

prereq_engine_ready() {
  case "$1" in
    docker) command -v docker >/dev/null 2>&1 && docker_answers ;;
    podman)
      command -v podman >/dev/null 2>&1 && command -v docker-compose >/dev/null 2>&1 || return 1
      [[ "$(uname -s)" == Darwin ]] || podman info >/dev/null 2>&1
      ;;
    *) return 1 ;;
  esac
}

# Package names only: no vendor repository, key, daemon.json or channel change.
prereq_engine_package_spec() {
  local os="$1" engine="$2"
  case "$os" in
    debian|ubuntu|linuxmint|pop)
      [[ "$engine" == podman ]] && printf 'podman docker-compose-v2 uidmap dbus-user-session'
      [[ "$engine" == docker ]] && printf 'docker.io docker-compose-v2'
      ;;
    fedora|rhel|centos|rocky|almalinux)
      [[ "$engine" == podman ]] && printf 'podman docker-compose uidmap dbus-user-session'
      [[ "$engine" == docker ]] && printf 'moby-engine docker-compose'
      ;;
    arch|manjaro)
      [[ "$engine" == podman ]] && printf 'podman docker-compose uidmap dbus-user-session'
      [[ "$engine" == docker ]] && printf 'docker docker-compose'
      ;;
    darwin)
      [[ "$engine" == podman ]] && printf 'podman docker-compose'
      [[ "$engine" == docker ]] && printf -- '--cask docker'
      ;;
    *) return 1 ;;
  esac
  [[ "$engine" == podman || "$engine" == docker ]]
}

prereq_os_install() {
  local os; os="$(os_id)"
  case "$os" in
    darwin)
      command -v brew >/dev/null 2>&1 \
        || die "Homebrew is required for automatic macOS prerequisites. Install it from https://brew.sh first, or follow the manual tutorial installation."
      brew install "$@"
      ;;
    debian|ubuntu|linuxmint|pop)
      sudo apt-get update
      sudo apt-get install -y "$@"
      ;;
    fedora|rhel|centos|rocky|almalinux) sudo dnf install -y "$@" ;;
    arch|manjaro) sudo pacman -S --needed "$@" ;;
    *) die "automatic prerequisite installation supports Homebrew, apt, dnf and pacman, not ${os:-this OS}. Install the named packages with your package manager: $*" ;;
  esac
}

prereq_tool_package() {
  [[ "$1:$2" == darwin:python3 ]] && { printf 'python'; return 0; }
  tool_package "$1" "$2"
}

prereq_install_host_tools() {
  local tool pkgs=()
  for tool in $(missing_tools); do pkgs+=("$(prereq_tool_package "$(os_id)" "$tool")"); done
  ((${#pkgs[@]} == 0)) && return 0
  info "installing host tools: ${pkgs[*]}"
  prereq_os_install "${pkgs[@]}"
}

prereq_start_engine() {
  local engine="$1"
  if [[ "$engine" == podman ]]; then
    [[ "$(uname -s)" == Darwin ]] && return 0  # preflight sizes/starts the VM.
    sudo loginctl enable-linger "$USER"
    systemctl --user enable --now podman.socket
  elif [[ "$(uname -s)" == Darwin ]]; then
    open -a Docker
  else
    sudo systemctl enable --now docker
  fi
  prereq_wait_engine "$engine"
}

prereq_wait_engine() {
  local engine="$1" tries=0
  while (( tries < 30 )); do
    prereq_engine_ready "$engine" && return 0
    sleep 2
    tries=$((tries + 1))
  done
  die "${engine} was installed or started but still does not answer. Start it by hand and run ./r4-local up again (podman on macOS is started by preflight)."
}

prereq_install_selected_engine() {
  local engine="$1" os packages
  os="$(os_id)"
  packages="$(prereq_engine_package_spec "$os" "$engine")" \
    || die "there is no safe automatic ${engine} installation path for ${os:-this OS}; follow the Docker/Podman instructions in the tutorial."
  info "installing ${engine} and its Compose provider"
  # Fixed package names from our table only, never user-provided shell text.
  # shellcheck disable=SC2086
  prereq_os_install $packages
  prereq_export_tool_paths
  prereq_start_engine "$engine"
}

prereq_install_uv() {
  command -v uv >/dev/null 2>&1 && return 0
  info "installing uv with Astral's official user-local installer"
  curl -LsSf https://astral.sh/uv/install.sh | sh
  prereq_export_tool_paths
  command -v uv >/dev/null 2>&1 \
    || die "uv was downloaded but is not on this process's PATH. Open a new terminal, or: ${UV_INSTALL_LINE}"
}

# Native Ollama is the lightweight macOS default; an explicit container model
# never triggers a second native installation. Linux keeps the isolated model.
prereq_macos_ollama_needed() {
  [[ "$(uname -s)" == Darwin ]] || return 1
  [[ "$(cfg_get STANDALONE_MODEL_HOST)" == container ]] && return 1
  native_ollama_answers && return 1
  return 0
}

prereq_install_macos_ollama() {
  prereq_macos_ollama_needed || return 0
  if ! ollama_app_installed; then
    info "installing the native Ollama app (Metal, keeps the VM at its lightweight floor)"
    prereq_os_install --cask ollama
  fi
  prereq_export_tool_paths
  open -a Ollama || die "could not open the Ollama app. Open it once, or use STANDALONE_MODEL_HOST=container for the larger in-VM profile."
  wait_for_ollama || die "the Ollama app did not start on 127.0.0.1:11434. Open it, or use STANDALONE_MODEL_HOST=container."
}

qs_prerequisites() {
  local engine work=""
  prereq_export_tool_paths
  engine="$(prereq_engine_choice)"
  [[ -z "$(missing_tools)" ]] || work=" host-tools:$(missing_tools)"
  prereq_engine_ready "$engine" || work="${work} ${engine}-and-compose"
  command -v uv >/dev/null 2>&1 || work="${work} uv"
  prereq_macos_ollama_needed && work="${work} native-ollama"
  if [[ -z "$work" ]]; then
    ok "host prerequisites already present"
    return 0
  fi
  info "setup will download/start:${work} (the OS package manager may request sudo access)"
  confirm "Download and install these prerequisites now?" \
    || die "prerequisites are missing. Grant permission interactively, or rerun ./r4-local up --yes. Nothing was installed."
  prereq_install_host_tools
  prereq_engine_ready "$engine" || prereq_install_selected_engine "$engine"
  prereq_install_uv
  prereq_install_macos_ollama
  ok "prerequisites ready"
}
