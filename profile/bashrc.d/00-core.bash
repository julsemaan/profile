# 00-core.bash - Shell foundation, prompt, reload, ble.sh, fzf
#
# This file is sourced by the jprofile loader (profile/.bashrc_append).
# Edit in the repo; install copies to /usr/local/etc/bashrc.d/.

# return if we are not in a tty
[ -z "$PS1" ] && return

# --- Bashrc reload mechanism ---
__JPROFILE_BASHRC_TRIGGER_FILE="$HOME/.bashrc-reload-trigger"
if [ -f "$__JPROFILE_BASHRC_TRIGGER_FILE" ]; then
  __JPROFILE_LAST_BASHRC_TRIGGER="$(cat "$__JPROFILE_BASHRC_TRIGGER_FILE" 2>/dev/null)"
fi

function jprofile_prompt_hook {
  if [ -f "$__JPROFILE_BASHRC_TRIGGER_FILE" ]; then
    local current_trigger
    current_trigger="$(cat "$__JPROFILE_BASHRC_TRIGGER_FILE" 2>/dev/null)"
    if [ -n "$current_trigger" ] && [ "$current_trigger" != "$__JPROFILE_LAST_BASHRC_TRIGGER" ]; then
      __JPROFILE_LAST_BASHRC_TRIGGER="$current_trigger"
      if [ -z "$__JPROFILE_RELOADING_BASHRC" ]; then
        __JPROFILE_RELOADING_BASHRC=1
        # shellcheck disable=SC1090
        source ~/.bashrc
        unset __JPROFILE_RELOADING_BASHRC
      fi
    fi
  fi
}

function trigger-bashrc-reload {
  echo "$(date +%s):$$:$RANDOM" >"$__JPROFILE_BASHRC_TRIGGER_FILE"
}

alias rbrc-all='trigger-bashrc-reload'
# --- End bashrc reload mechanism ---

export EDITOR=vim

# --- Completions ---
# shellcheck source=/dev/null
if [ -f /etc/bash_completion ]; then
  source /etc/bash_completion
fi
# shellcheck source=/dev/null
if [ -f /etc/bash_completion.d/complete_alias ]; then
  source /etc/bash_completion.d/complete_alias
fi

if command -v direnv >/dev/null 2>&1; then
  eval "$(direnv hook bash)"
fi

# --- Basic aliases ---
alias rm='rm -I'
alias cd..='cd ..'
alias ll='ls -al --color=auto'

function add_alias {
  if [ $# -ne 2 ]; then
    echo "usage: add_alias <name> <command>" >&2
    return 1
  fi

  # shellcheck disable=SC2139
  alias "$1"="$2"
  if declare -F _complete_alias >/dev/null 2>&1; then
    complete -F _complete_alias "$1"
  fi
}

function jprofile_path_prepend {
  if [ $# -ne 1 ] || [ -z "$1" ]; then
    echo "usage: jprofile_path_prepend <dir>" >&2
    return 1
  fi
  [ -d "$1" ] || return 0

  case ":$PATH:" in
  *":$1:"*) ;;
  *) export PATH="$1:$PATH" ;;
  esac
}

# Usage: killport 3000. Send SIGTERM to Linux TCP listeners on that port.
function killport {
  local port sockets proto _recv _send address _remote state process _rest pid
  local found=0 unavailable=0 failed=0
  local -a pids=()
  local -A seen=()
  if [[ $# -ne 1 || ! $1 =~ ^0*([1-9][0-9]{0,4})$ ]]; then
    echo "usage: killport <port 1-65535>" >&2
    return 2
  fi
  port=${BASH_REMATCH[1]}
  if ((port > 65535)); then
    echo "usage: killport <port 1-65535>" >&2
    return 2
  fi
  if ! command -v netstat >/dev/null 2>&1; then
    echo "killport: netstat is required" >&2
    return 1
  fi
  if ! sockets=$(netstat -lntp); then
    echo "killport: netstat lookup failed" >&2
    return 1
  fi
  while read -r proto _recv _send address _remote state process _rest; do
    [[ $proto == tcp || $proto == tcp6 ]] || continue
    [[ $state == LISTEN && ${address##*:} == "$port" ]] || continue
    found=1
    if [[ ! $process =~ ^([1-9][0-9]*)/ ]]; then
      unavailable=1
      continue
    fi
    pid=${BASH_REMATCH[1]}
    if [[ ! ${seen[$pid]:-} ]]; then
      pids+=("$pid")
      seen[$pid]=1
    fi
  done <<<"$sockets"
  if ((!found)); then
    echo "killport: no TCP listener on port $port" >&2
    return 1
  fi
  if ((unavailable)); then
    echo "killport: process IDs unavailable for port $port, check permissions" >&2
    return 1
  fi
  for pid in "${pids[@]}"; do
    kill "$pid" || failed=1
  done
  return "$failed"
}

# Restart a command forever, 5s after each exit. Ctrl-C stops it.
# Usage: stayin-alive make port-forward STACK=grafana LOCAL_PORT=19090
function stayin-alive {
  if [ $# -eq 0 ]; then
    echo "usage: stayin-alive <command> [args...]" >&2
    return 2
  fi

  while true; do
    "$@"
    sleep 5
  done
}

# --- Prompt ---
# parse_git_dirty and parse_git_branch are defined in 20-git.bash
PS1="\$(history -a)\u\[$(tput bold)\]\[$(tput sgr0)\]\[\033[38;5;196m\]@\H\[$(tput sgr0)\]\[$(tput sgr0)\]\[\033[38;5;15m\] [\w] \$(parse_git_branch) \n\[$(tput bold)\]\\$\[$(tput sgr0)\] \[$(tput sgr0)\]"
shopt -s histappend

if [ -z "$PROMPT_COMMAND" ]; then
  PROMPT_COMMAND='jprofile_prompt_hook'
elif [[ "$PROMPT_COMMAND" != *"jprofile_prompt_hook"* ]]; then
  PROMPT_COMMAND="$PROMPT_COMMAND;jprofile_prompt_hook"
fi

trap 'printf "\033]0;%s\007" "${BASH_COMMAND//[^[:print:]]/}"' DEBUG

# --- Shell binds ---
bind '"\C-xa": alias-expand-line'

# --- ble.sh ---
if [ -z "${BLE_ENABLE+x}" ]; then
  if [ "${TERM_PROGRAM:-}" = "ghostty" ] || [ "${TERM:-}" = "xterm-ghostty" ]; then
    BLE_ENABLE=no
  else
    BLE_ENABLE=yes
  fi
fi
if [ -z "$__JPROFILE_RELOADING_BASHRC" ] && [ "$BLE_ENABLE" = "yes" ] && [ -f /usr/local/etc/ble.sh/out/ble.sh ]; then
  # shellcheck source=/dev/null
  source /usr/local/etc/ble.sh/out/ble.sh
  bind '"\e\C-?": backward-kill-word'
fi

# --- fzf ---
if [ -f /usr/local/etc/.fzf.bash ]; then
  jprofile_path_prepend /usr/local/etc/fzf/bin
  if [ -z "$__JPROFILE_RELOADING_BASHRC" ]; then
    # shellcheck source=/dev/null
    source /usr/local/etc/.fzf.bash
    _ble_contrib_fzf_base=/usr/local/etc/fzf
  fi

  function _fzf_comprun {
    local command=$1
    shift
    case "$command" in
    cd) fzf --preview 'ls -l {} | head -200' "$@" ;;
    export | unset | echo) fzf --preview "eval 'echo \$'{}" "$@" ;;
    ssh) fzf --preview 'comm -13 <(ssh -T -G non-existing-host | sort) <(ssh -T -G {} | sort)' "$@" ;;
    *) fzf --preview 'bat -n --color=always {}' "$@" ;;
    esac
  }
  complete -o default -o nospace -v -F _fzf_var_completion echo
fi

# --- PATH ---
jprofile_path_prepend /opt/nvim-linux64/bin
