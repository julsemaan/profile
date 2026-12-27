#!/bin/bash

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
GWT_EXECUTABLE="$SCRIPT_DIR/gwt"

IMAGE="pi-unleashed-safely:latest"
MNT_HOST="$PWD"
MNT_CONTAINER="$PWD"
WORKDIR="$PWD"
EXTRA_MOUNT_FLAGS=()
EXTRA_WORKSPACE_MOUNTS=()
REBUILD=0
BUILD_BASE=0
USE_TTY=1
HIDE_HOME_PI_EXTENSIONS=0
MODEL_PROFILE="${PI_DEFAULT_MODEL_PROFILE:-}"
DIND_ENABLED=0
BUILDKIT_ENABLED=0
BUILDKIT_VERSION="v0.20.2"
BUILDKIT_IMAGE="moby/buildkit:$BUILDKIT_VERSION-rootless"

# Opt-in phase timing: PI_UNLEASHED_TIMING=1 prints per-phase ms to stderr.
TIMING_ENABLED="${PI_UNLEASHED_TIMING:-0}"
TIMING_LAST="${EPOCHREALTIME:-0}"
TIMING_LAST="${TIMING_LAST/./}"
function phase {
  [[ "$TIMING_ENABLED" == "1" && -n "${EPOCHREALTIME:-}" ]] || return 0
  local now="${EPOCHREALTIME/./}"
  printf 'pi-timing %-24s %5dms\n' "$1" "$(((now - TIMING_LAST) / 1000))" >&2
  TIMING_LAST="$now"
}

# Extra npm packages to install into image.
PI_NPM_INSTALL_PACKAGES=("pi-web-access" "@earendil-works/pi-tui" "pi-mcp-adapter" "mux15-pi")

function usage {
  cat <<'USAGE'
Usage: pi-unleashed-safely.sh [--mount PATH] [--mount2 HOST_DIR CONTAINER_DIR] [--workdir PATH] [--rebuild] [--no-tty] [--dev] [--build-base] [--buildkit] [--docker-host] [-- <pi args...>]

Arguments:
  -m, --mount PATH    Host path to bind-mount into the container.
                      Container path matches host path.
                      Defaults to the current working directory.
  --mount2 HOST DIR   Add extra bind-mount of HOST into container as DIR.
                      Use when host path contains ':' (e.g. gvfs sftp).
                      Can be repeated for multiple extra mounts.
  -w, --workdir PATH  Working directory inside the container.
                      Defaults to the current working directory.
  -r, --rebuild       Rebuild the Docker image before running.
  --build-base        Build code-sandbox/Dockerfile from this wrapper's checkout
                      as code-sandbox-img:pi-local, then rebuild the Pi image.
                      Uses Docker layer caching and skips the base-image pull.
                      Overrides PI_BASE_IMAGE; requires running the checkout wrapper.
  --no-tty            Disable TTY allocation (useful to avoid carriage returns).
  --dev               Mask ~/.pi/agent/extensions, prompts, and skills from the host
                      (sessions, settings, auth, packages persist).
                      Warning: can hide host-installed integrations like
                      Herdr `herdr-agent-state.ts`.
  --model-profile NAME
                      Start Pi with a specific model profile (e.g. deep, openrouter, priv).
                      Overrides PI_DEFAULT_MODEL_PROFILE and julsemaan-tmp/model-profile
                      for this session only.
  Git config forwarding
                      Host ~/.gitconfig is mounted read-only into the container
                      when present on the host. No credential stores or included
                      config files are forwarded.
                      Installed /usr/local/etc/.gitignore (from
                      profile/.gitignore) is mounted read-only as the
                      container's global gitignore.
  Claude config       Host ~/.claude is mounted read-write and CLAUDE_CONFIG_DIR
                      points at it, so pi-claude-bridge logins and sessions
                      persist across runs. This means the sandbox can read and
                      modify your Claude credentials and hooks.
  --buildkit          Enable a reusable per-user rootless BuildKit companion.
                      Mounts ~/.docker/config.json read-only when present,
                      authorizing registry access for the session.
                      Unix socket only, no host Docker socket. First use requires
                      --rebuild to install buildctl. See profile/pi-buildkit.md.
  --docker-host       Start a privileged Docker-in-Docker container (pi-dind)
                      on a private network. Sets DOCKER_HOST inside the container
                      so inner containers run in the companion, not on the host.
  kind network        Joins the Docker network named "kind" when it exists, so
                      kind cluster containers resolve inside the sandbox.
  -h, --help          Show this help text.

Environment:
  PI_BASE_IMAGE         Base image, defaults to julsemaan/code-sandbox-img:latest.
                        Use --rebuild when changing images, including back to default.
  PI_SKIP_BASE_PULL     Set to 1 to skip pulling the base image; it must exist locally.
  PI_NPM_PACKAGE        NPM package name to install for the CLI.
                        Defaults to "@mariozechner/pi-coding-agent".
  PI_FAST_MODE          Set to 1 to default Codex fast mode on; other values
                        leave it off. Saved session settings override this default.
                        /new keeps the current setting, including /fast off.
  PI_TIMING             Pi's own per-extension startup timing. Forwarded
                        into the container.
  PI_STARTUP_BENCHMARK  Pi's full startup benchmark. Requires a TTY.
                        PI_TIMING=1 PI_STARTUP_BENCHMARK=1 ./pi-unleashed-safely.sh
  PI_UNLEASHED_TIMING   Print per-phase wrapper timings (ms) to stderr.
  PI_PASTE_DIR          mux15 image-paste rendezvous directory. Only its
                        private per-session directory is mounted, read-only.
                        Also resolved from the current tmux session environment.
  PI_BUILDKIT_APPARMOR_PROFILE
                        Optional preloaded host AppArmor profile for BuildKit.
                        Defaults to pi-buildkit when installed by this profile,
                        otherwise unconfined. Changing it requires removing
                        the existing companion first, retaining cache volumes.
  PI_DOCKER_CONFIG_DIR  Override ~/.docker as the registry config directory.
                        Requires --buildkit and readable config.json with auths.
                        Only that file is mounted read-only. The agent can read
                        credentials and push without individual approvals.
                        Use revocable, repository-scoped tokens outside contexts.
  GH_MCP_TOKEN          Fallback GitHub CLI token. First nonempty value wins:
                        GH_TOKEN, GITHUB_TOKEN, then GH_MCP_TOKEN.
  BB_MCP_TOKEN          Optional base64-encoded Basic credential. Supplies bkt
                        and Atlassian MCP. Invalid supplied values fail without
                        printing credentials. Bitbucket Cloud scopes are required.
  PI_SSH_KEY_PATH       Opt-in host SSH private key path. When valid, Git
                        explicitly uses mounted key with IdentitiesOnly=yes
                        and mounted host ~/.ssh/known_hosts for strict
                        host-key verification.
  SSH forwarding        File-only. No SSH agent/socket forwarding.
                        When PI_SSH_KEY_PATH points under host ~/.ssh, key
                        keeps same relative path inside container ~/.ssh to
                        match IdentityFile entries. Host ~/.ssh/config is
                        selected with -F when present.
  Pi state persistence  Persists ~/.pi across runs for settings,
                        auth, packages, and sessions.
                        Use --dev to isolate extensions, prompts, and skills.
  Clipboard forwarding  Forwards terminal (TERM/TMUX/etc) and Wayland/X11
                        settings when available for clipboard integration.
  Herdr forwarding      Forwards `HERDR_*` runtime vars when present and
                        bind-mounts `HERDR_SOCKET_PATH` parent dir so
                        container path matches host path.
  Go cache reuse       Detects Go environment on the host and mounts
                        GOMODCACHE (read-only) and GOCACHE into the container,
                        reusing downloaded Go modules without exposing
                        credentials. Private modules cached on host are
                        available for container builds.
                        Forwarded vars: GOPATH, GOMODCACHE, GOCACHE,
                        GOPRIVATE, GONOPROXY, GONOSUMDB, GOVCS.
                        GOFLAGS defaults to -mod=readonly.
                        For fully offline builds, run 'go mod vendor' on host
                        and use -mod=vendor.

Examples:
  ./pi-unleashed-safely.sh
  ./pi-unleashed-safely.sh --rebuild --mount /home/julien/src
  ./pi-unleashed-safely.sh --mount /home/julien/src --workdir /home/julien/src/profile
  ./pi-unleashed-safely.sh --mount2 /run/user/1000/gvfs/sftp:host=ubun22-backup-2/root /backup --workdir /backup
  ./pi-unleashed-safely.sh --mount2 "$HOME" /mnt
  ./pi-unleashed-safely.sh --dev --build-base --rebuild
  ./pi-unleashed-safely.sh --model-profile deep
  ./pi-unleashed-safely.sh -- --help
USAGE
}

# Match Docker's lexical absolute paths without resolving host symlinks.
function normalize_host_path {
  local path="$2" part
  local -a parts=()
  [[ "$path" == /* ]] || path="$PWD/$path"
  path+=/
  while [[ -n "$path" ]]; do
    part="${path%%/*}"
    path="${path#*/}"
    case "$part" in
    '' | .) ;;
    ..)
      if [[ ${#parts[@]} -gt 0 ]]; then unset 'parts[-1]'; fi
      ;;
    *) parts+=("$part") ;;
    esac
  done
  local IFS=/
  printf -v "$1" '/%s' "${parts[*]}"
}

PI_ARGS=()

while [[ $# -gt 0 ]]; do
  case "$1" in
  -h | --help)
    usage
    exit 0
    ;;
  --)
    shift
    PI_ARGS+=("$@")
    break
    ;;
  -m | --mount)
    if [[ -z "${2:-}" ]]; then
      echo "Error: --mount requires a path argument." >&2
      exit 1
    fi
    MNT_HOST="$2"
    MNT_CONTAINER="$2"
    shift 2
    ;;
  --mount2)
    if [[ -z "${2:-}" || -z "${3:-}" ]]; then
      echo "Error: --mount2 requires HOST_DIR and CONTAINER_DIR arguments." >&2
      exit 1
    fi
    if [[ "$3" != /* ]]; then
      echo "Error: --mount2 container destination must be absolute: $3" >&2
      exit 1
    fi
    normalize_host_path EXTRA_MOUNT_HOST "$2"
    EXTRA_MOUNT_FLAGS+=(--mount "type=bind,src=$EXTRA_MOUNT_HOST,dst=$3")
    EXTRA_WORKSPACE_MOUNTS+=("$EXTRA_MOUNT_HOST" "$3")
    shift 3
    ;;
  -w | --workdir)
    if [[ -z "${2:-}" ]]; then
      echo "Error: --workdir requires a path argument." >&2
      exit 1
    fi
    WORKDIR="$2"
    shift 2
    ;;
  -r | --rebuild)
    REBUILD=1
    shift
    ;;
  --build-base)
    BUILD_BASE=1
    shift
    ;;
  --no-tty)
    USE_TTY=0
    shift
    ;;
  --dev)
    HIDE_HOME_PI_EXTENSIONS=1
    shift
    ;;
  --model-profile)
    if [[ -z "${2:-}" ]]; then
      echo "Error: --model-profile requires a profile name argument." >&2
      exit 1
    fi
    MODEL_PROFILE="$2"
    shift 2
    ;;
  --buildkit)
    BUILDKIT_ENABLED=1
    shift
    ;;
  --docker-host)
    DIND_ENABLED=1
    shift
    ;;
  *)
    PI_ARGS+=("$1")
    shift
    ;;
  esac
done
normalize_host_path MNT_HOST "$MNT_HOST"
MNT_CONTAINER="$MNT_HOST"
WORKSPACE_MOUNTS=("$MNT_HOST" "$MNT_CONTAINER" "${EXTRA_WORKSPACE_MOUNTS[@]}")
PI_FILE_LINK_MOUNTS="$(printf '%s\0' "${WORKSPACE_MOUNTS[@]}" | base64 | tr -d '\n')"
phase prologue

if [[ ! -x "$GWT_EXECUTABLE" ]]; then
  echo "Error: gwt executable is missing or not executable beside this wrapper: $GWT_EXECUTABLE" >&2
  exit 1
fi
GWT_DOCKER_FLAGS=(--mount "type=bind,src=$GWT_EXECUTABLE,dst=/usr/local/bin/gwt,readonly")

if ! command -v docker >/dev/null 2>&1; then
  echo "Error: docker is required but not found in PATH." >&2
  exit 1
fi

if [[ ! -d "$MNT_HOST" ]]; then
  echo "Error: host mount path does not exist: $MNT_HOST" >&2
  exit 1
fi

if [[ $BUILD_BASE -eq 1 ]]; then
  BASE_BUILD_CONTEXT="$(cd "$SCRIPT_DIR/.." && pwd -P)"
  if [[ ! -f "$BASE_BUILD_CONTEXT/code-sandbox/Dockerfile" ]]; then
    echo "Error: --build-base requires the checkout wrapper beside ../code-sandbox/Dockerfile. Run ./profile/pi-unleashed-safely.sh from the profile checkout." >&2
    exit 1
  fi
  PI_BASE_IMAGE=code-sandbox-img:pi-local
  PI_SKIP_BASE_PULL=1
fi

export GH_TOKEN="${GH_TOKEN:-${GITHUB_TOKEN:-${GH_MCP_TOKEN:-}}}"

# BB_MCP_TOKEN is the shared Basic credential for bkt and Atlassian MCP.
# Map controls before command substitution, which would otherwise drop NULs
# and trailing newlines. Decode only once and never put credentials in argv.
BKT_DOCKER_FLAGS=()
if [[ "${BB_MCP_TOKEN+x}" ]]; then
  if ! BB_CREDENTIAL="$(printf '%s' "$BB_MCP_TOKEN" | base64 --decode 2>/dev/null | LC_ALL=C tr '\000-\037\177' '\001')" ||
    [[ "$BB_CREDENTIAL" == *$'\001'* || "$BB_CREDENTIAL" != *:* ||
      -z "${BB_CREDENTIAL%%:*}" || -z "${BB_CREDENTIAL#*:}" ]]; then
    echo "Error: BB_MCP_TOKEN must be valid base64 containing two nonempty colon-separated credential components, without control bytes." >&2
    exit 1
  fi
  export BKT_USERNAME="${BB_CREDENTIAL%%:*}" BKT_TOKEN="${BB_CREDENTIAL#*:}"
  export BKT_HOST=https://bitbucket.org BKT_AUTH_METHOD=basic
  unset BB_CREDENTIAL
  BKT_DOCKER_FLAGS=(-e BKT_USERNAME -e BKT_TOKEN -e BKT_HOST -e BKT_AUTH_METHOD)
fi

# --- Host identity resolution (sudo-safe) ---
RESOLVED_UID=""
RESOLVED_GID=""
RESOLVED_USER=""
RESOLVED_HOME=""

if [[ -n "${SUDO_UID:-}" && -n "${SUDO_GID:-}" && -n "${SUDO_USER:-}" ]]; then
  RESOLVED_UID="$SUDO_UID"
  RESOLVED_GID="$SUDO_GID"
  RESOLVED_USER="$SUDO_USER"
  RESOLVED_HOME="$(getent passwd "$SUDO_USER" 2>/dev/null | cut -d: -f6 || true)"
  if [[ -z "$RESOLVED_HOME" ]]; then
    echo "Error: unable to resolve home directory for sudo user '$SUDO_USER'" >&2
    exit 1
  fi
else
  RESOLVED_UID="$(id -u)"
  RESOLVED_GID="$(id -g)"
  RESOLVED_USER="$(id -un)"
  RESOLVED_HOME="$HOME"
fi

REGISTRY_DOCKER_FLAGS=()
REGISTRY_CONFIG_DIR="${PI_DOCKER_CONFIG_DIR:-}"
if [[ $BUILDKIT_ENABLED -eq 1 && -z "$REGISTRY_CONFIG_DIR" && -f "$RESOLVED_HOME/.docker/config.json" ]]; then
  REGISTRY_CONFIG_DIR="$RESOLVED_HOME/.docker"
fi
if [[ -n "$REGISTRY_CONFIG_DIR" ]]; then
  if [[ $BUILDKIT_ENABLED -ne 1 || ! -f "$REGISTRY_CONFIG_DIR/config.json" || ! -r "$REGISTRY_CONFIG_DIR/config.json" ]]; then
    echo "Error: registry credentials require --buildkit and a readable config.json in $REGISTRY_CONFIG_DIR." >&2
    exit 1
  fi
  REGISTRY_CONFIG="$(cd -- "$REGISTRY_CONFIG_DIR" && pwd -P)/config.json"
  REGISTRY_DOCKER_FLAGS=(--mount "type=bind,src=$REGISTRY_CONFIG,dst=/run/pi-registry/config.json,readonly" -e DOCKER_CONFIG=/run/pi-registry)
fi

# Safe host-dir creation: mkdir -p + chown if running as root-for-other-user
function ensure_host_dir {
  local dir="$1"
  mkdir -p "$dir"
  if [[ $EUID -eq 0 && "$RESOLVED_UID" != "0" ]]; then
    chown "$RESOLVED_UID:$RESOLVED_GID" "$dir"
  fi
}

HOST_PI_HOME="$RESOLVED_HOME/.pi"
HOST_PI_JITI_CACHE="$HOST_PI_HOME/cache/jiti"
HOST_MUX15_AGENTS="$RESOLVED_HOME/.local/state/mux15/agents"
HOST_UNSLOP_PROMPT="$HOST_PI_HOME/agent/UNSLOP.md"
HOST_UNSLOP_EXTENSION="$HOST_PI_HOME/agent/always-on-unslop.ts"
CONTAINER_HOME="$RESOLVED_HOME"

for required_file in "$HOST_UNSLOP_PROMPT" "$HOST_UNSLOP_EXTENSION"; do
  if [[ ! -f "$required_file" ]]; then
    echo "Error: required Pi unslop file is missing: $required_file" >&2
    exit 1
  fi
done
CONTAINER_MUX15_AGENTS="$CONTAINER_HOME/.local/state/mux15/agents"
HOST_SSH_DIR="$RESOLVED_HOME/.ssh"
HOST_SSH_KEY="${PI_SSH_KEY_PATH:-}"
HOST_KNOWN_HOSTS="$HOST_SSH_DIR/known_hosts"
HOST_SSH_CONFIG="$HOST_SSH_DIR/config"
HOST_CACHE_HOME="$RESOLVED_HOME/.cache"
HOST_CLAUDE_HOME="$RESOLVED_HOME/.claude"
ensure_host_dir "$HOST_CACHE_HOME"
CACHE_DOCKER_FLAGS=(-v "$HOST_CACHE_HOME:$RESOLVED_HOME/.cache")
PI_BASE_IMAGE="${PI_BASE_IMAGE:-julsemaan/code-sandbox-img:latest}"
PI_NPM_PACKAGE="${PI_NPM_PACKAGE:-@earendil-works/pi-coding-agent}"
PI_UNLEASHED_NPM_INSTALL_PACKAGES_JSON="[]"
if [[ ${#PI_NPM_INSTALL_PACKAGES[@]} -gt 0 ]]; then
  PI_UNLEASHED_NPM_INSTALL_PACKAGES_JSON="[$(printf '"%s",' "${PI_NPM_INSTALL_PACKAGES[@]}") ]"
  PI_UNLEASHED_NPM_INSTALL_PACKAGES_JSON="${PI_UNLEASHED_NPM_INSTALL_PACKAGES_JSON/, ]/]}"
fi
ensure_host_dir "$HOST_PI_HOME"
ensure_host_dir "$HOST_PI_JITI_CACHE"
ensure_host_dir "$HOST_MUX15_AGENTS"
ensure_host_dir "$HOST_CLAUDE_HOME"

# Image/identity freshness cache: 24h gate on pull+build+identity regen.
# One stamp covers all images.
CACHE_DIR="$RESOLVED_HOME/.cache/pi-unleashed-safely"
STAMP="$CACHE_DIR/.stamp"
ensure_host_dir "$CACHE_DIR"

# Ownership preflight: detect and repair existing root-owned state
# in host ~/.pi before container starts.
if [[ -d "$HOST_PI_HOME" ]]; then
  # Positive uid tests only: find still evaluates predicates when stat fails,
  # so `-not -user` would report files that vanish mid-scan as misowned.
  BROKEN_FILES=$(find "$HOST_PI_HOME" \( -uid "-$RESOLVED_UID" -o -uid "+$RESOLVED_UID" \) -print -quit 2>/dev/null || true)
  if [[ -n "$BROKEN_FILES" ]]; then
    if [[ $EUID -eq 0 ]]; then
      echo "Fixing ownership of $HOST_PI_HOME (running as root)..."
      chown -R "$RESOLVED_UID:$RESOLVED_GID" "$HOST_PI_HOME"
    else
      echo "Error: Some files in $HOST_PI_HOME are not owned by you ($RESOLVED_USER)." >&2
      echo "Run this to repair:" >&2
      echo "  sudo chown -R \"$(id -u):$(id -g)\" \"$HOST_PI_HOME\"" >&2
      exit 1
    fi
  fi
fi
phase ownership-scan

# Go cache discovery for private module reuse in container builds.
# Discovers host Go paths, creates cache dirs, and builds bind-mount flags.
# No credentials (SSH, git, netrc) are forwarded -- container sees only
# already-downloaded module files.
GO_DOCKER_FLAGS=()
if command -v go >/dev/null 2>&1; then
  # One go env spawn for all variables; the indexes below follow GO_ENV_VARS order.
  GO_ENV_VARS=(GOPATH GOMODCACHE GOCACHE GOPRIVATE GONOPROXY GONOSUMDB GOVCS)
  mapfile -t GO_ENV_VALUES < <(go env "${GO_ENV_VARS[@]}" 2>/dev/null || true)

  HOST_GOMODCACHE="${GO_ENV_VALUES[1]:-}"
  HOST_GOCACHE="${GO_ENV_VALUES[2]:-}"

  [[ -n "$HOST_GOMODCACHE" ]] && mkdir -p "$HOST_GOMODCACHE" && GO_DOCKER_FLAGS+=(-v "$HOST_GOMODCACHE:$HOST_GOMODCACHE:rw")
  [[ -n "$HOST_GOCACHE" ]] && mkdir -p "$HOST_GOCACHE" && GO_DOCKER_FLAGS+=(-v "$HOST_GOCACHE:$HOST_GOCACHE:rw")

  # Forward Go env vars (only if set on host)
  for i in 0 3 4 5 6; do
    [[ -n "${GO_ENV_VALUES[$i]:-}" ]] && GO_DOCKER_FLAGS+=(-e "${GO_ENV_VARS[$i]}")
  done
fi
phase go-caches

# GOFLAGS: default to -mod=readonly unless host overrides
GOFLAGS_VALUE="${GOFLAGS:--mod=readonly}"

SSH_DOCKER_FLAGS=()
if [[ -n "$HOST_SSH_KEY" && -f "$HOST_SSH_KEY" ]]; then
  SSH_DOCKER_FLAGS+=(--tmpfs "$CONTAINER_HOME/.ssh:rw,exec,uid=$RESOLVED_UID,gid=$RESOLVED_GID")

  SSH_KEY_CONTAINER_PATH="$CONTAINER_HOME/.ssh/id_rsa"
  SSH_KNOWN_HOSTS_CONTAINER_PATH="$CONTAINER_HOME/.ssh/known_hosts"
  SSH_CONFIG_CONTAINER_PATH="$CONTAINER_HOME/.ssh/config"

  case "$HOST_SSH_KEY" in
  "$HOST_SSH_DIR"/*)
    SSH_KEY_RELATIVE_PATH="${HOST_SSH_KEY#"$HOST_SSH_DIR"/}"
    SSH_KEY_CONTAINER_PATH="$CONTAINER_HOME/.ssh/$SSH_KEY_RELATIVE_PATH"
    SSH_KEY_CONTAINER_RELATIVE_DIR="$(dirname "$SSH_KEY_RELATIVE_PATH")"

    if [[ "$SSH_KEY_CONTAINER_RELATIVE_DIR" != "." ]]; then
      SSH_KEY_PARENT="$CONTAINER_HOME/.ssh"
      IFS='/' read -r -a SSH_KEY_DIR_PARTS <<<"$SSH_KEY_CONTAINER_RELATIVE_DIR"
      for ssh_dir_part in "${SSH_KEY_DIR_PARTS[@]}"; do
        SSH_KEY_PARENT="$SSH_KEY_PARENT/$ssh_dir_part"
        SSH_DOCKER_FLAGS+=(--tmpfs "$SSH_KEY_PARENT:rw,exec,uid=$RESOLVED_UID,gid=$RESOLVED_GID")
      done
    fi
    ;;
  esac

  SSH_DOCKER_FLAGS+=(-v "$HOST_SSH_KEY:$SSH_KEY_CONTAINER_PATH:ro")

  if [[ -f "$HOST_KNOWN_HOSTS" ]]; then
    SSH_DOCKER_FLAGS+=(-v "$HOST_KNOWN_HOSTS:$SSH_KNOWN_HOSTS_CONTAINER_PATH:ro")
  fi

  GIT_SSH_COMMAND_VALUE="ssh -i $SSH_KEY_CONTAINER_PATH -o IdentitiesOnly=yes -o UserKnownHostsFile=$SSH_KNOWN_HOSTS_CONTAINER_PATH"
  if [[ -f "$HOST_SSH_CONFIG" ]]; then
    SSH_DOCKER_FLAGS+=(-v "$HOST_SSH_CONFIG:$SSH_CONFIG_CONTAINER_PATH:ro")
    GIT_SSH_COMMAND_VALUE+=" -F $SSH_CONFIG_CONTAINER_PATH"
  fi
  SSH_DOCKER_FLAGS+=(-e "GIT_SSH_COMMAND=$GIT_SSH_COMMAND_VALUE")
fi

GIT_CONFIG_DOCKER_FLAGS=()
HOST_GITCONFIG="$RESOLVED_HOME/.gitconfig"
if [[ -f "$HOST_GITCONFIG" ]]; then
  GIT_CONFIG_DOCKER_FLAGS+=(-v "$HOST_GITCONFIG:$RESOLVED_HOME/.gitconfig:ro")
fi

# Load the repo's profile/.gitignore as the container's global gitignore.
# Mounted read-only over the path the base image's system config references,
# and registered via GIT_CONFIG_* env so it applies even if the published
# image lags the repo.
GITIGNORE_DOCKER_FLAGS=()
# Installed by `install` to /usr/local/etc/.gitignore; mounted read-only into
# the container as its global gitignore, registered via GIT_CONFIG_* env so it
# applies even if the published image lags the repo.
if [[ -f /usr/local/etc/.gitignore ]]; then
  GITIGNORE_DOCKER_FLAGS+=(-v /usr/local/etc/.gitignore:/usr/local/etc/.gitignore:ro)
  GITIGNORE_DOCKER_FLAGS+=(-e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=core.excludesfile -e GIT_CONFIG_VALUE_0=/usr/local/etc/.gitignore)
fi

if [[ $REBUILD -eq 1 ]]; then
  REBUILD_DOCKER_ARG="--no-cache"
else
  REBUILD_DOCKER_ARG=""
fi

# --- Image freshness gate ---
# Warm path (FRESH=1) skips pull, build, and identity regeneration for 24h.
# Cold/expired paths pull + build unless PI_SKIP_BASE_PULL=1.
# --rebuild forces --no-cache build, still respecting pull suppression.
# Env/package changes take effect on next refresh (or --rebuild).
FRESH=0
if [[ $REBUILD -eq 0 && $BUILD_BASE -eq 0 && -f "$STAMP" && -f "$CACHE_DIR/passwd" && -f "$CACHE_DIR/group" ]] &&
  [[ -z "$(find "$STAMP" -mmin +1440 -print -quit)" ]]; then
  FRESH=1
fi

# Empty build context: Dockerfile comes via stdin, so nothing gets tarred/sent.
WORK_TMPDIR="$(mktemp -d)"
IDENTITY_CONTAINER=""
trap 'rm -rf "$WORK_TMPDIR"; if [[ -n "$IDENTITY_CONTAINER" ]]; then docker rm -f "$IDENTITY_CONTAINER" >/dev/null 2>&1 || true; fi' EXIT

if [[ $BUILD_BASE -eq 1 ]]; then
  docker build -f "$BASE_BUILD_CONTEXT/code-sandbox/Dockerfile" -t "$PI_BASE_IMAGE" "$BASE_BUILD_CONTEXT"
fi

if [[ ${PI_SKIP_BASE_PULL:-0} == 1 ]]; then
  if ! docker image inspect "$PI_BASE_IMAGE" >/dev/null 2>&1; then
    echo "Error: PI_SKIP_BASE_PULL=1 requires base image '$PI_BASE_IMAGE' to exist locally. Build or load it into this Docker daemon first." >&2
    exit 1
  fi
fi

if [[ $FRESH -eq 0 ]]; then
  if [[ ${PI_SKIP_BASE_PULL:-0} != 1 ]]; then
    docker pull "$PI_BASE_IMAGE"
  fi
  cat <<'EOF' | docker build $REBUILD_DOCKER_ARG -t "$IMAGE" \
    --build-arg PI_BASE_IMAGE="$PI_BASE_IMAGE" \
    --build-arg PI_NPM_PACKAGE="$PI_NPM_PACKAGE" \
    --build-arg PI_NPM_INSTALL_PACKAGES_JSON="$PI_UNLEASHED_NPM_INSTALL_PACKAGES_JSON" \
    -f- "$WORK_TMPDIR"
ARG PI_BASE_IMAGE
FROM ${PI_BASE_IMAGE}

ARG PI_NPM_PACKAGE
ARG PI_NPM_INSTALL_PACKAGES_JSON
RUN command -v gh >/dev/null && command -v bkt >/dev/null || { echo "Error: gh/bkt missing. Wait for the updated code-sandbox-img to publish, then run pi-unleashed-safely --rebuild." >&2; exit 1; }
RUN npm i -g "$PI_NPM_PACKAGE"

RUN node -e 'const pkgs = JSON.parse(process.env.PI_NPM_INSTALL_PACKAGES_JSON || "[]"); if (pkgs.length) require("child_process").execFileSync("npm", ["i", "-g", ...pkgs], { stdio: "inherit" });'

ENTRYPOINT ["pi"]
EOF
fi
phase image-gate

# --- Rootless BuildKit companion. No host socket, TCP listener, or privileged fallback. ---
BUILDKIT_DOCKER_FLAGS=()
if [[ $BUILDKIT_ENABLED -eq 1 ]]; then
  BUILDKIT_APPARMOR_PROFILE="${PI_BUILDKIT_APPARMOR_PROFILE:-unconfined}"
  if [[ -z "${PI_BUILDKIT_APPARMOR_PROFILE:-}" && -f /etc/apparmor.d/pi-buildkit ]]; then
    BUILDKIT_APPARMOR_PROFILE=pi-buildkit
  fi
  BUILDKIT_CONTAINER="pi-buildkit-$RESOLVED_UID"
  BUILDKIT_STATE="$BUILDKIT_CONTAINER-state"
  BUILDKIT_SOCKET="$BUILDKIT_CONTAINER-socket"
  BUILDKIT_ADDR="unix:///run/pi-buildkit/buildkitd.sock"
  BUILDKIT_DOCKER_FLAGS=(--mount "type=volume,src=$BUILDKIT_SOCKET,dst=/run/pi-buildkit,readonly" -e "BUILDKIT_HOST=$BUILDKIT_ADDR")

  BUILDKIT_CLIENT_VERSION="$(docker run --rm --user "$RESOLVED_UID:$RESOLVED_GID" --entrypoint buildctl "$IMAGE" --version)" || BUILDKIT_CLIENT_VERSION=""
  if [[ " $BUILDKIT_CLIENT_VERSION " != *" $BUILDKIT_VERSION "* ]]; then
    echo "Error: matching buildctl $BUILDKIT_VERSION is unavailable. Run --buildkit --rebuild first." >&2
    exit 1
  fi
  if [[ ${#REGISTRY_DOCKER_FLAGS[@]} -gt 0 ]]; then
    # Validate inside Pi's image and as its UID, without printing credential contents.
    docker run --rm --user "$RESOLVED_UID:$RESOLVED_GID" "${REGISTRY_DOCKER_FLAGS[@]}" \
      --entrypoint node "$IMAGE" -e '
        try {
          const c = JSON.parse(require("fs").readFileSync("/run/pi-registry/config.json", "utf8"));
          if (!c || typeof c !== "object" || Array.isArray(c) || c.credsStore ||
              (c.credHelpers && Object.keys(c.credHelpers).length) ||
              !c.auths || typeof c.auths !== "object" || Array.isArray(c.auths)) throw Error();
        } catch {
          console.error("Error: registry config must be readable JSON with standalone auths, not credential helpers.");
          process.exit(1);
        }'
  fi

  if ! docker inspect "$BUILDKIT_CONTAINER" >/dev/null 2>&1; then
    docker volume create "$BUILDKIT_STATE" >/dev/null
    docker volume create "$BUILDKIT_SOCKET" >/dev/null
    # Only this short-lived initializer is root. The daemon always runs as UID 1000.
    docker run --rm --user 0:0 --entrypoint sh \
      --mount "type=volume,src=$BUILDKIT_STATE,dst=/home/user/.local/share/buildkit" \
      --mount "type=volume,src=$BUILDKIT_SOCKET,dst=/run/pi-buildkit" \
      "$BUILDKIT_IMAGE" -ec 'chown 1000:1000 /home/user/.local/share/buildkit /run/pi-buildkit; chmod 755 /run/pi-buildkit'
    if ! docker run -d --name "$BUILDKIT_CONTAINER" --user 1000:1000 \
      --security-opt seccomp=unconfined --security-opt "apparmor=$BUILDKIT_APPARMOR_PROFILE" \
      --security-opt systempaths=unconfined \
      --mount "type=volume,src=$BUILDKIT_STATE,dst=/home/user/.local/share/buildkit" \
      --mount "type=volume,src=$BUILDKIT_SOCKET,dst=/run/pi-buildkit" \
      "$BUILDKIT_IMAGE" --addr "$BUILDKIT_ADDR" --oci-worker-snapshotter=native >/dev/null; then
      # Another session may have won the name. Validate it below, never replace it.
      if ! docker inspect "$BUILDKIT_CONTAINER" >/dev/null 2>&1; then
        echo "Error: BuildKit companion creation failed. Pi will not start." >&2
        exit 1
      fi
    fi
  fi
  if [[ "$(docker inspect -f '{{.Config.Image}}' "$BUILDKIT_CONTAINER")" != "$BUILDKIT_IMAGE" ]]; then
    echo "Error: $BUILDKIT_CONTAINER uses another image. Stop enabled sessions, remove the companion with docker rm -f $BUILDKIT_CONTAINER, then retry. Cache volumes are retained." >&2
    exit 1
  fi
  if [[ "$BUILDKIT_APPARMOR_PROFILE" != unconfined &&
    "$(docker inspect -f '{{.AppArmorProfile}}' "$BUILDKIT_CONTAINER")" != "$BUILDKIT_APPARMOR_PROFILE" ]]; then
    echo "Error: $BUILDKIT_CONTAINER needs AppArmor profile $BUILDKIT_APPARMOR_PROFILE. Stop enabled sessions, run docker rm -f $BUILDKIT_CONTAINER, then retry. Cache volumes are retained." >&2
    exit 1
  fi
  if [[ "$(docker inspect -f '{{.State.Status}}' "$BUILDKIT_CONTAINER")" != running ]]; then
    if ! docker start "$BUILDKIT_CONTAINER" >/dev/null &&
      [[ "$(docker inspect -f '{{.State.Status}}' "$BUILDKIT_CONTAINER")" != running ]]; then
      echo "Error: BuildKit companion restart failed. Pi will not start." >&2
      exit 1
    fi
  fi

  BUILDKIT_READY=0
  for ((attempt = 0; attempt < 30; attempt++)); do
    if docker exec "$BUILDKIT_CONTAINER" sh -ec \
      'chmod 666 /run/pi-buildkit/buildkitd.sock && buildctl --addr unix:///run/pi-buildkit/buildkitd.sock --timeout 1 debug workers' >"$WORK_TMPDIR/buildkit-ready.log" 2>&1 &&
      docker run --rm --user "$RESOLVED_UID:$RESOLVED_GID" "${BUILDKIT_DOCKER_FLAGS[@]}" \
        --entrypoint buildctl "$IMAGE" --timeout 1 debug workers >>"$WORK_TMPDIR/buildkit-ready.log" 2>&1; then
      BUILDKIT_READY=1
      break
    fi
    case "$(docker inspect -f '{{.State.Status}}' "$BUILDKIT_CONTAINER" 2>/dev/null)" in
    exited | dead) break ;;
    esac
    sleep 1
  done
  if [[ $BUILDKIT_READY -eq 0 ]]; then
    echo "Error: BuildKit failed readiness. Pi will not start." >&2
    echo "Host must support rootless user namespaces and the documented security options. No privileged fallback or sysctl changes are applied." >&2
    echo "If AppArmor denies user namespaces, see profile/pi-buildkit.md for the targeted host policy test." >&2
    docker logs --tail 50 "$BUILDKIT_CONTAINER" >&2 2>&1 || true
    docker inspect -f '{{.State.Status}} {{.State.Error}}' "$BUILDKIT_CONTAINER" >&2 2>&1 || true
    while IFS= read -r line; do printf '%s\n' "$line" >&2; done <"$WORK_TMPDIR/buildkit-ready.log"
    exit 1
  fi
fi

# --- DinD companion (Docker-in-Docker) ---
DIND_DOCKER_FLAGS=()
NETWORK_DOCKER_FLAGS=()
if [[ $DIND_ENABLED -eq 1 ]]; then
  DIND_NETWORK="pi-dind-net"
  DIND_CONTAINER="pi-dind"
  DIND_IMAGE="docker:dind"
  DIND_VOLUME="pi-dind-store"
  DIND_PORT="2375"

  if [[ $FRESH -eq 0 ]]; then
    docker pull "$DIND_IMAGE"
  fi

  docker network create "$DIND_NETWORK" >/dev/null 2>&1 || true

  if ! docker inspect "$DIND_CONTAINER" >/dev/null 2>&1; then
    docker run -d --name "$DIND_CONTAINER" \
      --privileged \
      --network "$DIND_NETWORK" \
      -e DOCKER_TLS_CERTDIR= \
      -v "$DIND_VOLUME:/var/lib/docker" \
      "$DIND_IMAGE"
  elif [[ "$(docker inspect -f '{{.State.Status}}' "$DIND_CONTAINER" 2>/dev/null)" == "running" ]]; then
    : # already running, reuse
  else
    # ponytail: remove+recreate to pick up config changes; named volume persists data
    docker rm -f "$DIND_CONTAINER" >/dev/null 2>&1 || true
    docker run -d --name "$DIND_CONTAINER" \
      --privileged \
      --network "$DIND_NETWORK" \
      -e DOCKER_TLS_CERTDIR= \
      -v "$DIND_VOLUME:/var/lib/docker" \
      "$DIND_IMAGE"
  fi

  # Wait up to 30s for dockerd to be ready
  READY=0
  for _ in $(seq 1 30); do
    if docker exec "$DIND_CONTAINER" docker version >/dev/null 2>&1; then
      READY=1
      break
    fi
    sleep 1
  done
  if [[ $READY -eq 0 ]]; then
    echo "Error: pi-dind container failed to become ready after 30s. Logs:" >&2
    docker logs "$DIND_CONTAINER" >&2 2>&1 || true
    echo "Container status:" >&2
    docker inspect -f '{{.State.Status}}' "$DIND_CONTAINER" >&2 2>&1 || true
    exit 1
  fi

  NETWORK_DOCKER_FLAGS+=(--network "$DIND_NETWORK")
  DIND_DOCKER_FLAGS+=(-e "DOCKER_HOST=tcp://$DIND_CONTAINER:$DIND_PORT")
fi

# ponytail: one network per run; --docker-host keeps its private net.
if [[ ${#NETWORK_DOCKER_FLAGS[@]} -eq 0 ]] && docker network inspect kind >/dev/null 2>&1; then
  NETWORK_DOCKER_FLAGS+=(--network kind)
fi
phase network

CACHE_PASSWD="$CACHE_DIR/passwd"
CACHE_GROUP="$CACHE_DIR/group"

if [[ $FRESH -eq 0 ]]; then
  # docker create + cp: container never starts (no image runs on warm path).
  IDENTITY_CONTAINER="$(docker create --entrypoint cat "$IMAGE" /etc/passwd /etc/group)"
  if ! docker cp "$IDENTITY_CONTAINER:/etc/passwd" "$WORK_TMPDIR/passwd" ||
    ! docker cp "$IDENTITY_CONTAINER:/etc/group" "$WORK_TMPDIR/group"; then
    echo "Error: image identity files could not be prepared." >&2
    exit 1
  fi
  docker rm -f "$IDENTITY_CONTAINER" >/dev/null 2>&1 || true
  IDENTITY_CONTAINER=""

  awk -F: -v user="$RESOLVED_USER" -v uid="$RESOLVED_UID" -v gid="$RESOLVED_GID" -v home="$RESOLVED_HOME" '
    $1 != user && $3 != uid { print }
    END { printf "%s:x:%s:%s:%s:%s:/bin/bash\n", user, uid, gid, user, home }
  ' "$WORK_TMPDIR/passwd" >"$WORK_TMPDIR/passwd.tmp"
  mv "$WORK_TMPDIR/passwd.tmp" "$CACHE_PASSWD"

  awk -F: -v group_name="$RESOLVED_USER" -v gid="$RESOLVED_GID" '
    $1 != group_name && $3 != gid { print }
    END { printf "%s:x:%s:\n", group_name, gid }
  ' "$WORK_TMPDIR/group" >"$WORK_TMPDIR/group.tmp"
  mv "$WORK_TMPDIR/group.tmp" "$CACHE_GROUP"

  touch "$STAMP"
  if [[ $EUID -eq 0 ]]; then
    chown "$RESOLVED_UID:$RESOLVED_GID" "$CACHE_PASSWD" "$CACHE_GROUP" "$STAMP"
  fi
fi
phase identity-cache
if [[ $USE_TTY -eq 1 ]]; then
  DOCKER_TTY_FLAGS="-it"
  DOCKER_NO_TTY_ENV_FLAGS=""
else
  DOCKER_TTY_FLAGS="-i"
  DOCKER_NO_TTY_ENV_FLAGS="-e NO_COLOR=1 -e TERM=dumb -e CLICOLOR=0 -e FORCE_COLOR=0 -e CI=1"
fi

TERMINAL_DOCKER_FLAGS=()
TERMINAL_ENV_VARS=(
  TERM
  COLORTERM
  TERM_PROGRAM
  TERM_PROGRAM_VERSION
  TERM_SESSION_ID
  TMUX
  TMUX_PANE
  ZELLIJ
  KITTY_WINDOW_ID
  KITTY_PID
  WEZTERM_PANE
  WEZTERM_UNIX_SOCKET
  WT_SESSION
  VTE_VERSION
  SSH_TTY
)

for var_name in "${TERMINAL_ENV_VARS[@]}"; do
  if [[ "$var_name" == "TERM" && $USE_TTY -eq 0 ]]; then
    continue
  fi

  if [[ -n "${!var_name:-}" ]]; then
    TERMINAL_DOCKER_FLAGS+=(-e "$var_name")
  fi
done

HERDR_DOCKER_FLAGS=()
HERDR_ENV_VARS=(
  HERDR_ENV
  HERDR_SOCKET_PATH
  HERDR_PANE_ID
  HERDR_TAB_ID
  HERDR_WORKSPACE_ID
)

for var_name in "${HERDR_ENV_VARS[@]}"; do
  if [[ -n "${!var_name:-}" ]]; then
    HERDR_DOCKER_FLAGS+=(-e "$var_name")
  fi
done

CLIPBOARD_DOCKER_FLAGS=()
HOME_DOCKER_FLAGS=(--tmpfs "$CONTAINER_HOME:rw,exec,uid=$RESOLVED_UID,gid=$RESOLVED_GID")
DEV_DOCKER_FLAGS=()
if [[ $HIDE_HOME_PI_EXTENSIONS -eq 1 && -d "$RESOLVED_HOME/src" ]]; then
  DEV_DOCKER_FLAGS+=(--mount "type=bind,src=$RESOLVED_HOME/src,dst=$RESOLVED_HOME/src")
fi

PI_HOME_DOCKER_FLAGS=(-v "$HOST_PI_HOME:$CONTAINER_HOME/.pi")

# Claude Code state for pi-claude-bridge. Directory mount only: a file bind
# mount of ~/.claude.json breaks Claude's temp-file+rename writes (EBUSY),
# so CLAUDE_CONFIG_DIR moves it inside the mounted directory instead.
CLAUDE_DOCKER_FLAGS=(
  -v "$HOST_CLAUDE_HOME:$CONTAINER_HOME/.claude"
  -e "CLAUDE_CONFIG_DIR=$CONTAINER_HOME/.claude"
  -e IS_SANDBOX=1 # Allow Claude's permission bypass when running as root in Docker.
)
if [[ $HIDE_HOME_PI_EXTENSIONS -eq 1 ]]; then
  mkdir -p "$HOST_PI_HOME/agent/extensions"
  mkdir -p "$HOST_PI_HOME/agent/prompts"
  mkdir -p "$HOST_PI_HOME/agent/skills"
  PI_HOME_DOCKER_FLAGS+=(--tmpfs "$CONTAINER_HOME/.pi/agent/extensions:rw,exec,uid=$RESOLVED_UID,gid=$RESOLVED_GID")
  PI_HOME_DOCKER_FLAGS+=(--tmpfs "$CONTAINER_HOME/.pi/agent/prompts:rw,exec,uid=$RESOLVED_UID,gid=$RESOLVED_GID")
  PI_HOME_DOCKER_FLAGS+=(--tmpfs "$CONTAINER_HOME/.pi/agent/skills:rw,exec,uid=$RESOLVED_UID,gid=$RESOLVED_GID")
fi

if [[ -n "${TMUX:-}" ]]; then
  TMUX_SOCKET_PATH="${TMUX%%,*}"
  if [[ -S "$TMUX_SOCKET_PATH" ]]; then
    TMUX_SOCKET_DIR="$(dirname "$TMUX_SOCKET_PATH")"
    CLIPBOARD_DOCKER_FLAGS+=(-v "$TMUX_SOCKET_DIR:$TMUX_SOCKET_DIR")
  fi
fi

# Existing shells do not inherit session environment changes on reconnect.
if [[ -n "${TMUX:-}" && -n "${TMUX_PANE:-}" && -S "${TMUX%%,*}" ]]; then
  PASTE_SESSION_ENV="$(tmux -S "${TMUX%%,*}" show-environment -t "$TMUX_PANE" PI_PASTE_DIR 2>/dev/null || true)"
  unset PI_PASTE_DIR
  if [[ "$PASTE_SESSION_ENV" == PI_PASTE_DIR=* ]]; then
    PI_PASTE_DIR="${PASTE_SESSION_ENV#PI_PASTE_DIR=}"
  fi
fi

if [[ -n "${PI_PASTE_DIR:-}" ]]; then
  PASTE_ROOT="${PI_PASTE_DIR%/*}"
  if [[ ! "$PI_PASTE_DIR" =~ ^/.*/mux15-paste-${RESOLVED_UID}/[0-9a-f]{32}$ ||
    "$PI_PASTE_DIR" == *,* || -L "$PASTE_ROOT" || -L "$PI_PASTE_DIR" ||
    ! -d "$PI_PASTE_DIR" ||
    "$(cd -- "$PI_PASTE_DIR" && pwd -P)" != "$PI_PASTE_DIR" ||
    "$(stat -c '%u %a' -- "$PASTE_ROOT")" != "$RESOLVED_UID 700" ||
    "$(stat -c '%u %a' -- "$PI_PASTE_DIR")" != "$RESOLVED_UID 700" ]]; then
    echo "Error: PI_PASTE_DIR must be an owned, private mux15 per-session directory." >&2
    exit 1
  fi
  CLIPBOARD_DOCKER_FLAGS+=(--mount "type=bind,src=$PI_PASTE_DIR,dst=$PI_PASTE_DIR,readonly")
  CLIPBOARD_DOCKER_FLAGS+=(-e "PI_PASTE_DIR=$PI_PASTE_DIR")
fi

if [[ -n "${HERDR_SOCKET_PATH:-}" ]]; then
  HERDR_SOCKET_DIR="$(dirname "$HERDR_SOCKET_PATH")"
  if [[ -d "$HERDR_SOCKET_DIR" ]]; then
    HERDR_DOCKER_FLAGS+=(-v "$HERDR_SOCKET_DIR:$HERDR_SOCKET_DIR")
  fi
fi

if [[ -n "${DISPLAY:-}" ]]; then
  CLIPBOARD_DOCKER_FLAGS+=(-e DISPLAY)

  if [[ -d /tmp/.X11-unix ]]; then
    CLIPBOARD_DOCKER_FLAGS+=(-v /tmp/.X11-unix:/tmp/.X11-unix)
  fi

  HOST_XAUTHORITY="${XAUTHORITY:-$RESOLVED_HOME/.Xauthority}"
  if [[ -f "$HOST_XAUTHORITY" ]]; then
    CLIPBOARD_DOCKER_FLAGS+=(-e XAUTHORITY="$HOST_XAUTHORITY")
    CLIPBOARD_DOCKER_FLAGS+=(-v "$HOST_XAUTHORITY:$HOST_XAUTHORITY:ro")
  fi
fi

if [[ -n "${WAYLAND_DISPLAY:-}" && -n "${XDG_RUNTIME_DIR:-}" && -S "$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY" ]]; then
  CLIPBOARD_DOCKER_FLAGS+=(-e WAYLAND_DISPLAY)
  CLIPBOARD_DOCKER_FLAGS+=(-e XDG_RUNTIME_DIR)
  CLIPBOARD_DOCKER_FLAGS+=(-v "$XDG_RUNTIME_DIR:$XDG_RUNTIME_DIR")
fi

# Jiti's current env parser treats JITI_FS_CACHE as a boolean, so TMPDIR selects its persistent cache root.
phase run-assembly
# shellcheck disable=SC2086 # word-splitting intentional: multi-flag string
docker run --rm $DOCKER_TTY_FLAGS \
  $DOCKER_NO_TTY_ENV_FLAGS \
  "${TERMINAL_DOCKER_FLAGS[@]}" \
  "${CLIPBOARD_DOCKER_FLAGS[@]}" \
  "${HERDR_DOCKER_FLAGS[@]}" \
  "${HOME_DOCKER_FLAGS[@]}" \
  "${CACHE_DOCKER_FLAGS[@]}" \
  -e OPENCODE_API_KEY \
  -e OPENAI_API_KEY \
  -e ANTHROPIC_API_KEY \
  -e GOOGLE_API_KEY \
  -e GEMINI_API_KEY \
  -e XAI_API_KEY \
  -e OPENROUTER_API_KEY \
  -e MISTRAL_API_KEY \
  -e GROQ_API_KEY \
  -e CEREBRAS_API_KEY \
  -e DEEPSEEK_API_KEY \
  -e AWS_ACCESS_KEY_ID \
  -e AWS_SECRET_ACCESS_KEY \
  -e AWS_SESSION_TOKEN \
  -e AWS_REGION \
  -e AWS_DEFAULT_REGION \
  -e AZURE_OPENAI_API_KEY \
  -e AZURE_OPENAI_ENDPOINT \
  -e HF_TOKEN \
  -e HUGGINGFACEHUB_API_TOKEN \
  -e GITHUB_TOKEN \
  -e GH_TOKEN \
  -e BRAVE_API_KEY \
  -e GH_MCP_TOKEN \
  -e MCP_UI_VIEWER=none \
  -e BB_MCP_TOKEN \
  "${BKT_DOCKER_FLAGS[@]}" \
  "${GIT_CONFIG_DOCKER_FLAGS[@]}" \
  "${GITIGNORE_DOCKER_FLAGS[@]}" \
  -e CONTEXT7_API_KEY \
  -e PI_FAST_MODE \
  -e PI_TIMING \
  -e PI_STARTUP_BENCHMARK \
  -e JITI_FS_CACHE="$CONTAINER_HOME/.pi/cache/jiti" \
  -e TMPDIR="$CONTAINER_HOME/.pi/cache" \
  -e "GWT_MOUNT_ROOT=$MNT_CONTAINER" \
  -e "PI_FILE_LINK_MOUNTS=$PI_FILE_LINK_MOUNTS" \
  -e PI_DEFAULT_MODEL_PROFILE="$MODEL_PROFILE" \
  -e PI_CODING_AGENT_DIR="$CONTAINER_HOME/.pi/agent" \
  -e HOME="$CONTAINER_HOME" \
  -e USER="$RESOLVED_USER" \
  -e LOGNAME="$RESOLVED_USER" \
  -u "$RESOLVED_UID:$RESOLVED_GID" \
  -v "$CACHE_PASSWD:/etc/passwd:ro" \
  -v "$CACHE_GROUP:/etc/group:ro" \
  "${PI_HOME_DOCKER_FLAGS[@]}" \
  "${CLAUDE_DOCKER_FLAGS[@]}" \
  -v "$HOST_MUX15_AGENTS:$CONTAINER_MUX15_AGENTS" \
  "${GO_DOCKER_FLAGS[@]}" \
  "${SSH_DOCKER_FLAGS[@]}" \
  "${NETWORK_DOCKER_FLAGS[@]}" \
  "${DIND_DOCKER_FLAGS[@]}" \
  "${BUILDKIT_DOCKER_FLAGS[@]}" \
  "${REGISTRY_DOCKER_FLAGS[@]}" \
  "${GWT_DOCKER_FLAGS[@]}" \
  -e GOFLAGS="$GOFLAGS_VALUE" \
  --mount "type=bind,src=$MNT_HOST,dst=$MNT_CONTAINER" -w "$WORKDIR" \
  "${EXTRA_MOUNT_FLAGS[@]}" \
  "${DEV_DOCKER_FLAGS[@]}" \
  "$IMAGE" \
  --extension "$CONTAINER_HOME/.pi/agent/always-on-unslop.ts" \
  "${PI_ARGS[@]}"
phase container
