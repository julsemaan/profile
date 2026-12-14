#!/usr/bin/env bash
# tests/bashrc-smoke.sh - Lightweight regression tests for jprofile bashrc fragments
# shellcheck disable=SC2016
#
# Run: bash tests/bashrc-smoke.sh
# Or:  BASHRC_FRAGMENTS_DIR=/path/to/bashrc.d bash tests/bashrc-smoke.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# Where to find the bashrc fragments (default: repo profile/bashrc.d/)
# shellcheck disable=SC2034
FRAGMENTS_DIR="${BASHRC_FRAGMENTS_DIR:-$REPO_ROOT/profile/bashrc.d}"

# Where the loader script lives (default: repo profile/.bashrc_append)
LOADER="${BASHRC_LOADER:-$REPO_ROOT/profile/.bashrc_append}"

# Where test stubs live
FIXTURES_DIR="$SCRIPT_DIR/fixtures/bin"

# Source assert helpers
# shellcheck source=tests/lib/assert.sh
source "$SCRIPT_DIR/lib/assert.sh"

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

# Run a command in an interactive bash shell with a clean HOME.
# Usage: _run_interactive <path_prefix> <code>
# <path_prefix> is prepended to PATH (optional, pass "" for no prefix).
# <code> is the bash code to run.
# Prints stdout; returns exit code.
function _run_interactive {
  local path_prefix="$1"
  shift
  local code="$*"
  local _tmp_home
  _tmp_home="$(mktemp -d)"
  local _path_export=""
  if [ -n "$path_prefix" ]; then
    _path_export="export PATH=\"$path_prefix:\$PATH\";"
  fi
  HOME="$_tmp_home" bash -i -c "${_path_export}${code}" 2>/dev/null
  local rc=$?
  rm -rf "$_tmp_home"
  return $rc
}

# Run gcoto-model with tty-backed single-key input.
# Usage: _run_gcoto_model_tty <input_bytes> [initial_model]
function _run_gcoto_model_tty {
  local input_bytes="$1"
  local initial_model="${2:-}"
  local _tmp_home
  _tmp_home="$(mktemp -d)"
  printf 'source %q\n' "$LOADER" >"$_tmp_home/.bashrc"

  local model_export=""
  if [ -n "$initial_model" ]; then
    model_export="_GCOTO_MODEL=$initial_model;"
  fi

  local output
  output=$(printf '%s' "$input_bytes" | script -qfec \
    "env HOME=$_tmp_home bash -i -c '${model_export}gcoto-model; rc=\$?; printf \"__RC=%s__\\n\" \"\$rc\"; printf \"__MODEL=%s__\\n\" \"\${_GCOTO_MODEL:-<unset>}\"'" \
    /dev/null 2>/dev/null)
  local rc=$?

  rm -rf "$_tmp_home"
  printf '%s' "$output"
  return $rc
}

# ---------------------------------------------------------------------------
# Scenario 1 - Minimal environment (no optional tools)
# ---------------------------------------------------------------------------
echo "=== Scenario 1: Minimal environment (no optional tools on PATH) ==="

_result=$(_run_interactive "" '
  echo "source '"$LOADER"'" > "$HOME/.bashrc"
  source "$HOME/.bashrc"
  echo "__PROFILE_SOURCED_OK__"
')
assert_match "sourcing succeeds with no tools" "__PROFILE_SOURCED_OK__" "$_result"

# ---------------------------------------------------------------------------
# Scenario 2 - Stubbed optional tools
# ---------------------------------------------------------------------------
echo ""
echo "=== Scenario 2: Stubbed optional tools present ==="

_result=$(_run_interactive "$FIXTURES_DIR" '
  echo "source '"$LOADER"'" > "$HOME/.bashrc"
  source "$HOME/.bashrc"
  echo "__PROFILE_SOURCED_OK__"

  # Check key functions exist
  declare -F jprofile_prompt_hook >/dev/null && echo "__FN_jprofile_prompt_hook__"
  declare -F parse_git_branch >/dev/null && echo "__FN_parse_git_branch__"
  declare -F parse_git_dirty >/dev/null && echo "__FN_parse_git_dirty__"
  declare -F trigger-bashrc-reload >/dev/null && echo "__FN_trigger_bashrc_reload__"
  declare -F gchjira >/dev/null && echo "__FN_gchjira__"
  declare -F gom >/dev/null && echo "__FN_gom__"
  declare -F gpoh >/dev/null && echo "__FN_gpoh__"
  declare -F gtagpush >/dev/null && echo "__FN_gtagpush__"
  declare -F gcoto >/dev/null && echo "__FN_gcoto__"
  declare -F gacoto >/dev/null && echo "__FN_gacoto__"
  declare -F gcoto-model >/dev/null && echo "__FN_gcoto_model__"
  declare -F gacp >/dev/null && echo "__FN_gacp__"
  declare -F gcoto-commit-with-model >/dev/null && echo "__FN_gcoto_commit_with_model__"
  declare -F gcoto-openai >/dev/null && echo "__FN_gcoto_openai__"
  declare -F gcoto-deepseek >/dev/null && echo "__FN_gcoto_deepseek__"
  declare -F gcoto-openrouter >/dev/null && echo "__FN_gcoto_openrouter__"
  ! declare -F gcoto-free >/dev/null && echo "__NO_FN_gcoto_free__"
  declare -F add_alias >/dev/null && echo "__FN_add_alias__"
  declare -F jprofile_path_prepend >/dev/null && echo "__FN_jprofile_path_prepend__"
  declare -F stayin-alive >/dev/null && echo "__FN_stayin_alive__"
  declare -F killport >/dev/null && echo "__FN_killport__"

  # Check key aliases
  alias gpush >/dev/null 2>&1 && echo "__AL_gpush__"
  alias gs >/dev/null 2>&1 && echo "__AL_gs__"
  alias gtagv >/dev/null 2>&1 && echo "__AL_gtagv__"
  alias grh >/dev/null 2>&1 && echo "__AL_grh__"
  alias gfo >/dev/null 2>&1 && echo "__AL_gfo__"
  ! alias gpoh >/dev/null 2>&1 && echo "__NO_AL_gpoh__"
  alias ll >/dev/null 2>&1 && echo "__AL_ll__"
  alias rm >/dev/null 2>&1 && echo "__AL_rm__"
  alias sbrc >/dev/null 2>&1 && echo "__AL_sbrc__"
  alias rbrc-all >/dev/null 2>&1 && echo "__AL_rbrc_all__"
  alias qco >/dev/null 2>&1 && echo "__AL_qco__"
  alias qpush >/dev/null 2>&1 && echo "__AL_qpush__"
  alias k >/dev/null 2>&1 && echo "__AL_k__"

  # Short agent/tmux/kube aliases
  printf "\n__AL_pus__=%s\n" "${BASH_ALIASES[pus]}"
  printf "\n__AL_puss__=%s\n" "${BASH_ALIASES[puss]}"
  printf "\n__AL_pi_src__=%s\n" "${BASH_ALIASES[pi-unleashed-safely-src]}"
  alias tnc >/dev/null 2>&1 && echo "__AL_tnc__"
  alias tncw >/dev/null 2>&1 && echo "__AL_tncw__"
  alias kld >/dev/null 2>&1 && echo "__AL_kld__"
')

assert_match "sourcing with stubs succeeds" "__PROFILE_SOURCED_OK__" "$_result"
assert_match "jprofile_prompt_hook exists" "__FN_jprofile_prompt_hook__" "$_result"
assert_match "parse_git_branch exists" "__FN_parse_git_branch__" "$_result"
assert_match "parse_git_dirty exists" "__FN_parse_git_dirty__" "$_result"
assert_match "trigger-bashrc-reload exists" "__FN_trigger_bashrc_reload__" "$_result"
assert_match "gchjira exists" "__FN_gchjira__" "$_result"
assert_match "gom exists" "__FN_gom__" "$_result"
assert_match "gpoh exists" "__FN_gpoh__" "$_result"
assert_match "gpoh is not an alias" "__NO_AL_gpoh__" "$_result"
assert_match "gtagpush exists" "__FN_gtagpush__" "$_result"
assert_match "gcoto exists" "__FN_gcoto__" "$_result"
assert_match "gacoto exists" "__FN_gacoto__" "$_result"
assert_match "gcoto-model exists" "__FN_gcoto_model__" "$_result"
assert_match "gacp exists" "__FN_gacp__" "$_result"
assert_match "gcoto-commit-with-model exists" "__FN_gcoto_commit_with_model__" "$_result"
assert_match "gcoto-openai exists" "__FN_gcoto_openai__" "$_result"
assert_match "gcoto-deepseek exists" "__FN_gcoto_deepseek__" "$_result"
assert_match "gcoto-openrouter exists" "__FN_gcoto_openrouter__" "$_result"
assert_match "gcoto-free is removed" "__NO_FN_gcoto_free__" "$_result"
assert_match "add_alias exists" "__FN_add_alias__" "$_result"
assert_match "jprofile_path_prepend exists" "__FN_jprofile_path_prepend__" "$_result"
assert_match "stayin-alive exists" "__FN_stayin_alive__" "$_result"
assert_match "killport exists" "__FN_killport__" "$_result"

assert_match "gpush alias" "__AL_gpush__" "$_result"
assert_match "gs alias" "__AL_gs__" "$_result"
assert_match "gtagv alias" "__AL_gtagv__" "$_result"
assert_match "grh alias" "__AL_grh__" "$_result"
assert_match "gfo alias" "__AL_gfo__" "$_result"
assert_match "gpoh has no alias" "__NO_AL_gpoh__" "$_result"
assert_match "ll alias" "__AL_ll__" "$_result"
assert_match "rm alias" "__AL_rm__" "$_result"
assert_match "sbrc alias" "__AL_sbrc__" "$_result"
assert_match "rbrc-all alias" "__AL_rbrc_all__" "$_result"
assert_match "qco alias" "__AL_qco__" "$_result"
assert_match "qpush alias" "__AL_qpush__" "$_result"
assert_match "k alias (with kubectl stub)" "__AL_k__" "$_result"

assert_match "pus enables BuildKit" "^__AL_pus__=pi-unleashed-safely --buildkit$" "$_result"
assert_match "puss enables BuildKit through source alias" "^__AL_puss__=pi-unleashed-safely-src --buildkit$" "$_result"
assert_match "source alias preserves source directory" "^__AL_pi_src__=pi-unleashed-safely -m ~/src/$" "$_result"
assert_match "tnc alias" "__AL_tnc__" "$_result"
assert_match "tncw alias" "__AL_tncw__" "$_result"
assert_match "kld alias" "__AL_kld__" "$_result"

# ---------------------------------------------------------------------------
# Scenario 2b - Git completion loads before gch registration
# ---------------------------------------------------------------------------
echo ""
echo "=== Scenario 2b: Lazy Git completion loading ==="

_result=$(_run_interactive "" '
  unset -f _comp_load __load_completion _completion_loader __git_complete 2>/dev/null || true
  complete -r gch 2>/dev/null || true
  function add_alias { :; }
  function _comp_load {
    if [ "$1" != "--" ] || [ "$2" != "git" ]; then
      return 1
    fi
    function git_checkout { :; }
    function __git_complete {
      complete -F "$2" "$1"
    }
  }
  source "'"$FRAGMENTS_DIR"'/20-git.bash"
  complete -p gch
')
assert_match "current Git completion loader registers gch" "git_checkout" "$_result"

_result=$(_run_interactive "" '
  unset -f _comp_load __load_completion _completion_loader __git_complete 2>/dev/null || true
  complete -r gch 2>/dev/null || true
  function add_alias { :; }
  function __load_completion {
    if [ "$1" != "git" ]; then
      return 1
    fi
    function git_checkout { :; }
    function __git_complete {
      complete -F "$2" "$1"
    }
  }
  source "'"$FRAGMENTS_DIR"'/20-git.bash"
  complete -p gch
')
assert_match "legacy Git completion loader registers gch" "git_checkout" "$_result"

# ---------------------------------------------------------------------------
# Scenario 7 - tmux coding window naming
# ---------------------------------------------------------------------------
echo ""
echo "=== Scenario 7: tmux coding window naming ==="

_result=$(_run_interactive "" '
  _wt_path="$(mktemp -d)"
  _git_common_dir="$(mktemp -d)"
  mkdir -p "$_git_common_dir/worktrees/test"
  _regular_path="$(mktemp -d)/regular-root"
  mkdir -p "$_regular_path"

  # Override gwt and git worktree lookup with functions (avoids PATH/heredoc issues)
  function gwt { echo "$_wt_path"; }
  function git {
    if [ "${1:-}" = "-C" ] && [ "${2:-}" = "$_wt_path" ] && [ "${3:-}" = "rev-parse" ]; then
      case "${4:-}" in
        --git-dir) echo "$_git_common_dir/worktrees/test"; return 0 ;;
        --git-common-dir) echo "$_git_common_dir"; return 0 ;;
      esac
    fi
    if [ "${1:-}" = "-C" ] && [ "${2:-}" = "$_wt_path" ] && [ "${3:-}" = "symbolic-ref" ]; then
      echo "feature/foo"
      return 0
    fi
    command git "$@"
  }

  # Run real coding.window.sh with tmuxifier primitives stubbed.
  function window_root { _LAYOUT_ROOT="$1"; }
  function new_window { _LAYOUT_WINDOW="$1"; }
  function run_cmd { :; }
  function split_v { :; }
  function split_h { :; }
  function select_pane { :; }
  function tmuxifier {
    if [ "$1" = "load-window" ] && [ "$2" = "coding" ]; then
      source "'"$REPO_ROOT"'/tmuxifiers/coding.window.sh"
    fi
  }

  echo "source '"$LOADER"'" > "$HOME/.bashrc"
  source "$HOME/.bashrc"

  tmux-new-coding-wt
  echo "TNCW_WINDOW=$_LAYOUT_WINDOW"
  echo "TNCW_ROOT=$_LAYOUT_ROOT"

  unset T_WIN_NAME
  tmux-new-coding "$_wt_path"
  echo "TNC_WORKTREE_WINDOW=$_LAYOUT_WINDOW"

  tmux-new-coding "$_regular_path"
  echo "TNC_WINDOW=$_LAYOUT_WINDOW"
  echo "TNC_ROOT=$_LAYOUT_ROOT"
  rm -rf "$_wt_path" "$_git_common_dir" "$(dirname "$_regular_path")"
')

assert_match "tncw passes worktree path as T_WIN_ROOT" "TNCW_ROOT=/tmp/" "$_result"
assert_match "tncw names window from checked-out branch" "TNCW_WINDOW=feature/foo" "$_result"
assert_match "tnc names worktree window from checked-out branch" "TNC_WORKTREE_WINDOW=feature/foo" "$_result"
assert_match "tnc retains directory-basename naming" "TNC_WINDOW=regular-root" "$_result"

# ---------------------------------------------------------------------------
# Background layout uses real tmux on an isolated socket, with a guard against
# any focus-changing command, not just a before/after comparison.
assert_success "background coding layout preserves focus and routes input" bash "$SCRIPT_DIR/tmux-coding-background-test.sh"

# Scenario 3 - Repeated source does not duplicate PROMPT_COMMAND hook
# ---------------------------------------------------------------------------
echo ""
echo "=== Scenario 3: Repeated source does not duplicate PROMPT_COMMAND ==="

_result=$(_run_interactive "" '
  alias gpoh="echo stale-gpoh-alias"
  echo "source '"$LOADER"'" > "$HOME/.bashrc"
  source "$HOME/.bashrc"
  source "$HOME/.bashrc"
  source "$HOME/.bashrc"

  declare -F gpoh >/dev/null && echo "GPOH_FN_AFTER_RELOAD=1"
  ! alias gpoh >/dev/null 2>&1 && echo "GPOH_ALIAS_AFTER_RELOAD=0"

  count=$(printf "%s" "$PROMPT_COMMAND" | grep -o "jprofile_prompt_hook" | wc -l)
  echo "HOOK_COUNT=$count"

  mkdir -p "$HOME/bin"
  jprofile_path_prepend "$HOME/bin"
  jprofile_path_prepend "$HOME/bin"
  path_count=$(printf "%s" "$PATH" | tr : "\n" | grep -c "^$HOME/bin$")
  echo "PATH_COUNT=$path_count"
')

assert_match "gpoh function survives re-source" "GPOH_FN_AFTER_RELOAD=1" "$_result"
assert_match "gpoh alias stays cleared after re-source" "GPOH_ALIAS_AFTER_RELOAD=0" "$_result"
assert_match "single hook after re-source" "HOOK_COUNT=1" "$_result"
assert_match "path prepend is idempotent" "PATH_COUNT=1" "$_result"

# ---------------------------------------------------------------------------
# Scenario 3b - Branch-aware gpoh behavior
# ---------------------------------------------------------------------------
echo ""
echo "=== Scenario 3b: Branch-aware gpoh behavior ==="

_result=$(_run_interactive "" '
  echo "source '"$LOADER"'" > "$HOME/.bashrc"
  source "$HOME/.bashrc"
  set -e
  remote="$HOME/remote.git"
  seed="$HOME/seed"
  work="$HOME/work"

  git init --bare "$remote" >/dev/null
  git init "$seed" >/dev/null
  git -C "$seed" config user.email "test@test.com"
  git -C "$seed" config user.name "Test"
  printf "main\\n" > "$seed/file.txt"
  git -C "$seed" add file.txt
  git -C "$seed" commit -m main >/dev/null
  git -C "$seed" branch -M main
  git -C "$seed" remote add origin "$remote"
  git -C "$seed" push -u origin main >/dev/null
  git -C "$seed" checkout -b feature >/dev/null
  printf "feature\\n" > "$seed/file.txt"
  git -C "$seed" commit -am feature >/dev/null
  git -C "$seed" push -u origin feature >/dev/null

  git --git-dir="$remote" symbolic-ref HEAD refs/heads/main
  git clone "$remote" "$work" >/dev/null
  git -C "$work" checkout feature >/dev/null
  printf "updated\\n" > "$seed/file.txt"
  git -C "$seed" commit -am updated >/dev/null
  git -C "$seed" push >/dev/null

  echo "GPOH_REMOTE_HEAD=$(git --git-dir="$remote" symbolic-ref --short HEAD)"
  cd "$work"
  if gpoh >/dev/null; then
    echo "GPOH_PULL_OK"
  else
    echo "GPOH_PULL_FAIL"
  fi
  echo "GPOH_BRANCH=$(git branch --show-current)"
  echo "GPOH_FILE=$(cat file.txt)"

  git checkout --detach >/dev/null
  if gpoh >/dev/null 2>&1; then
    echo "GPOH_DETACHED_FAIL"
  else
    echo "GPOH_DETACHED_OK"
  fi

  git checkout -b missing >/dev/null
  if output="$(gpoh 2>&1)"; then
    echo "GPOH_MISSING_FAIL"
  else
    echo "GPOH_MISSING_OK"
    printf "%s\\n" "$output"
  fi

  cd "$HOME"
  if gpoh >/dev/null 2>&1; then
    echo "GPOH_NO_REPO_FAIL"
  else
    echo "GPOH_NO_REPO_OK"
  fi
')
assert_match "gpoh test uses a different remote HEAD" "GPOH_REMOTE_HEAD=main" "$_result"
assert_match "gpoh pulls successfully" "GPOH_PULL_OK" "$_result"
assert_match "gpoh pulls the checked-out branch" "GPOH_BRANCH=feature" "$_result"
assert_match "gpoh updates from the checked-out branch" "GPOH_FILE=updated" "$_result"
assert_match "gpoh rejects detached HEAD" "GPOH_DETACHED_OK" "$_result"
assert_match "gpoh fails for a missing remote branch" "GPOH_MISSING_OK" "$_result"
assert_match "gpoh leaves missing-branch reporting to Git" "remote ref missing" "$_result"
assert_match "gpoh rejects paths outside a repository" "GPOH_NO_REPO_OK" "$_result"

# ---------------------------------------------------------------------------
# Scenario 4 - Helper command sanity
# ---------------------------------------------------------------------------
echo ""
echo "=== Scenario 4: Helper command sanity ==="

# Mock both commands so these checks never signal real processes.
_result=$(_run_interactive "" '
  source "'"$LOADER"'"
  function netstat {
    echo "NETSTAT=$*" >> "$HOME/calls"
    printf "%s\n" "$rows"
    if [ "$lookup_rc" != 0 ]; then echo "lookup denied" >&2; fi
    return "$lookup_rc"
  }
  function kill {
    echo "KILL=$*" >> "$HOME/calls"
    if [ "$kill_rc" = mixed ]; then
      [ "$1" != 456 ] && return 0
      echo "signal denied" >&2
      return 1
    fi
    if [ "$kill_rc" != 0 ]; then echo "signal denied" >&2; fi
    return "$kill_rc"
  }
  lookup_rc=0 kill_rc=0
  rows="tcp 0 0 0.0.0.0:3000 0.0.0.0:* LISTEN 123/node
 tcp6 0 0 :::3000 :::* LISTEN 123/node
 tcp6 0 0 ::1:3000 :::* LISTEN 456/node
 tcp 0 0 0.0.0.0:13000 0.0.0.0:* LISTEN 789/node
 tcp 0 0 0.0.0.0:4000 127.0.0.1:3000 LISTEN 987/node"
  killport 3000; echo "SUCCESS_RC=$?"
  printf -v expected "NETSTAT=-lntp\nKILL=123\nKILL=456"
  [[ $(< "$HOME/calls") == "$expected" ]] && echo "EXACT_COMMANDS_OK"
  for port in 1 65535 03000; do
    rows="tcp 0 0 0.0.0.0:$((10#$port)) 0.0.0.0:* LISTEN 123/node"
    killport "$port"; echo "VALID_${port}_RC=$?"
  done
  : > "$HOME/calls"
  for args in "" "3000 4000" 0 65536 -1 abc 3.5 999999999999999999999999999999; do
    read -ra argv <<< "$args"
    killport "${argv[@]}" 2>&1; echo "INVALID_RC=$?"
  done
  [ ! -s "$HOME/calls" ] && echo "INVALID_NO_COMMANDS"
  for scenario in none hidden zero negative malformed mixed lookup kill partial; do
    : > "$HOME/calls"
    lookup_rc=0 kill_rc=0
    rows="tcp 0 0 0.0.0.0:3000 0.0.0.0:* LISTEN 123/node"
    case "$scenario" in
      none) rows="tcp 0 0 0.0.0.0:13000 127.0.0.1:3000 LISTEN 789/node" ;;
      hidden) rows="${rows%123/node}-" ;;
      zero) rows="${rows%123/node}0/node" ;;
      negative) rows="${rows%123/node}-123/node" ;;
      malformed) rows="${rows%123/node}123x/node" ;;
      mixed) rows="$rows
 tcp6 0 0 :::3000 :::* LISTEN -" ;;
      lookup) lookup_rc=1 ;;
      kill) kill_rc=1 ;;
      partial) kill_rc=mixed; rows="$rows
 tcp6 0 0 :::3000 :::* LISTEN 456/node" ;;
    esac
    output=$(killport 3000 2>&1); rc=$?
    [ "$rc" != 0 ] && [ -n "$output" ] && echo "${scenario}_ERROR_OK"
    printf "%s\n" "$output"
    if [[ $scenario != kill && $scenario != partial ]]; then
      ! grep -q "KILL=" "$HOME/calls" && echo "${scenario}_NO_KILL"
    fi
  done
  unset -f netstat
  PATH=/nonexistent
  output=$(killport 3000 2>&1); rc=$?
  [ "$rc" != 0 ] && [ -n "$output" ] && echo "MISSING_NETSTAT_OK"
  printf "%s\n" "$output"
')
assert_match "killport succeeds" "SUCCESS_RC=0" "$_result"
assert_match "killport uses netstat -lntp and signals only unique local listener PIDs" "EXACT_COMMANDS_OK" "$_result"
assert_not_match "killport rejects invalid arguments" "INVALID_RC=0" "$_result"
assert_match "invalid input runs no commands" "INVALID_NO_COMMANDS" "$_result"
for port in 1 65535 03000; do
  assert_match "killport accepts port $port" "VALID_${port}_RC=0" "$_result"
done
for scenario in none hidden zero negative malformed mixed lookup kill partial; do
  assert_match "killport reports $scenario failure" "${scenario}_ERROR_OK" "$_result"
  if [[ $scenario != kill && $scenario != partial ]]; then
    assert_match "killport avoids signals on $scenario failure" "${scenario}_NO_KILL" "$_result"
  fi
done
assert_match "killport preserves lookup diagnostics" "lookup denied" "$_result"
assert_match "killport preserves kill diagnostics" "signal denied" "$_result"
assert_match "killport reports missing netstat" "MISSING_NETSTAT_OK" "$_result"

# Test gchjira error paths
_result=$(_run_interactive "" '
  echo "source '"$LOADER"'" > "$HOME/.bashrc"
  source "$HOME/.bashrc"

  # No args -> usage error
  if gchjira 2>&1; then
    echo "GCHJIRA_NO_ARGS_FAIL"
  else
    echo "GCHJIRA_NO_ARGS_OK"
  fi

  # Invalid URL -> extraction error
  if gchjira "not-a-jira-url" 2>&1; then
    echo "GCHJIRA_INVALID_FAIL"
  else
    echo "GCHJIRA_INVALID_OK"
  fi

  # Missing JIRA key in URL
  if gchjira "https://example.com/browse/" 2>&1; then
    echo "GCHJIRA_EMPTY_KEY_FAIL"
  else
    echo "GCHJIRA_EMPTY_KEY_OK"
  fi

  # Test gtagpush usage
  if gtagpush 2>&1; then
    echo "GTAGPUSH_NO_ARGS_FAIL"
  else
    echo "GTAGPUSH_NO_ARGS_OK"
  fi
')

assert_match "gchjira no-args returns error" "GCHJIRA_NO_ARGS_OK" "$_result"
assert_match "gchjira invalid URL returns error" "GCHJIRA_INVALID_OK" "$_result"
assert_match "gchjira empty key returns error" "GCHJIRA_EMPTY_KEY_OK" "$_result"
assert_match "gtagpush no-args returns error" "GTAGPUSH_NO_ARGS_OK" "$_result"

# Test gom error path (no git repo)
_result=$(_run_interactive "" '
  echo "source '"$LOADER"'" > "$HOME/.bashrc"
  source "$HOME/.bashrc"
  if cd /tmp && gom 2>&1; then
    echo "GOM_NO_GIT_FAIL"
  else
    echo "GOM_NO_GIT_OK"
  fi
')
assert_match "gom outside git repo returns error" "GOM_NO_GIT_OK" "$_result"

# Test gom fetches before merging
_result=$(_run_interactive "" '
  echo "source '"$LOADER"'" > "$HOME/.bashrc"
  source "$HOME/.bashrc"
  _gom_log="$HOME/gom.log"
  function git {
    printf "%s\\n" "$*" >> "$_gom_log"
    case "${1:-}" in
      fetch) return 0 ;;
      symbolic-ref) printf "origin/main\\n"; return 0 ;;
      merge) return 0 ;;
      *) command git "$@" ;;
    esac
  }

  if gom; then
    echo "GOM_FETCH_MERGE_OK"
  else
    echo "GOM_FETCH_MERGE_FAIL"
  fi

  fetch_line=$(grep -n "^fetch origin$" "$_gom_log" | cut -d: -f1)
  merge_line=$(grep -n "^merge origin/main$" "$_gom_log" | cut -d: -f1)
  if [ -n "$fetch_line" ] && [ -n "$merge_line" ] && [ "$fetch_line" -lt "$merge_line" ]; then
    echo "GOM_FETCH_BEFORE_MERGE_OK"
  else
    echo "GOM_FETCH_BEFORE_MERGE_FAIL"
  fi
')
assert_match "gom fetches and merges successfully" "GOM_FETCH_MERGE_OK" "$_result"
assert_match "gom fetches before merging" "GOM_FETCH_BEFORE_MERGE_OK" "$_result"

# Test gom skips merging when fetch fails
_result=$(_run_interactive "" '
  echo "source '"$LOADER"'" > "$HOME/.bashrc"
  source "$HOME/.bashrc"
  _gom_log="$HOME/gom-fetch-failure.log"
  function git {
    printf "%s\\n" "$*" >> "$_gom_log"
    if [ "${1:-}" = "fetch" ]; then
      return 1
    fi
    return 0
  }

  if gom; then
    echo "GOM_FETCH_FAILURE_FAIL"
  else
    echo "GOM_FETCH_FAILURE_OK"
  fi
  if grep -q "^merge " "$_gom_log"; then
    echo "GOM_MERGE_AFTER_FAILURE_FAIL"
  else
    echo "GOM_MERGE_AFTER_FAILURE_OK"
  fi
')
assert_match "gom reports fetch failure" "GOM_FETCH_FAILURE_OK" "$_result"
assert_match "gom skips merge after fetch failure" "GOM_MERGE_AFTER_FAILURE_OK" "$_result"

# Test gch picker propagates fzf failures in non-interactive contexts
_result=$(_run_interactive "" '
  echo "source '"$LOADER"'" > "$HOME/.bashrc"
  source "$HOME/.bashrc"
  if gch 2>&1; then
    echo "GCH_PICKER_FAIL"
  else
    echo "GCH_PICKER_OK"
  fi
')
assert_match "gch picker failure returns error" "GCH_PICKER_OK" "$_result"

# Test genCommitMsg refuses to run without staged changes before invoking an agent
_result=$(_run_interactive "" '
  echo "source '"$LOADER"'" > "$HOME/.bashrc"
  source "$HOME/.bashrc"
  mkdir "$HOME/repo"
  cd "$HOME/repo" || exit 1
  git init >/dev/null 2>&1
  if genCommitMsg openai-codex/gpt-5.4-mini 2>&1; then
    echo "GEN_NO_STAGED_FAIL"
  else
    echo "GEN_NO_STAGED_OK"
  fi
')
assert_match "genCommitMsg without staged changes returns error" "GEN_NO_STAGED_OK" "$_result"

# Test genCommitMsg accepts messages containing keywords like 'error'
_result=$(_run_interactive "$FIXTURES_DIR" '
  echo "source '"$LOADER"'" > "$HOME/.bashrc"
  source "$HOME/.bashrc"
  mkdir "$HOME/repo"
  cd "$HOME/repo" || exit 1
  git init >/dev/null 2>&1
  git config user.email "test@test.com"
  git config user.name "Test"
  echo "change" > file.txt
  git add file.txt
  msg="$(genCommitMsg openai-codex/gpt-5.4-mini 2>&1)"
  rc=$?
  echo "RC=$rc"
  echo "MSG=$msg"
')
assert_match "genCommitMsg exits zero with keyword in message" "RC=0" "$_result"
assert_match "genCommitMsg returns message unchanged" "MSG=fix: handle error response" "$_result"

# Inspect attachments during invocation, before genCommitMsg removes them.
_result=$(_run_interactive "$FIXTURES_DIR" '
  echo "source '"$LOADER"'" > "$HOME/.bashrc"
  source "$HOME/.bashrc"
  mkdir "$HOME/repo"
  cd "$HOME/repo" || exit 1
  git init >/dev/null 2>&1
  function pi-unleashed-safely {
    local arg
    for arg in "$@"; do
      case "$arg" in
      @*) cp "${arg#@}" "$HOME/attachment" ;;
      esac
    done
    echo "fix: handle error response"
  }
  for scenario in small exact oversized long; do
    printf "change\n" > file.txt
    git add file.txt
    if [ "$scenario" != small ]; then
      size=$(git diff --staged | wc -c)
      padding=$((122880 - size))
      [ "$scenario" = exact ] || padding=$((padding + 1000))
      if [ "$scenario" = oversized ]; then
        head -c "$padding" /dev/zero | tr "\0" "\n" > file.txt
      else
        head -c "$padding" /dev/zero | tr "\0" x > file.txt
      fi
      printf "change\n" >> file.txt
      git add file.txt
    fi
    git diff --staged > "$HOME/expected"
    msg=$(genCommitMsg test-model 2> "$HOME/warning")
    rc=$?
    [ "$rc" = 0 ] && [ "$msg" = "fix: handle error response" ] && echo "${scenario}_MESSAGE_OK"
    compgen -G ".gen_commit_msg.*.diff" >/dev/null || echo "${scenario}_CLEANUP_OK"
    if [ "$scenario" = small ] || [ "$scenario" = exact ]; then
      cmp -s "$HOME/expected" "$HOME/attachment" && echo "${scenario}_UNCHANGED_OK"
      [ ! -s "$HOME/warning" ] && echo "${scenario}_NO_WARNING_OK"
      if [ "$scenario" = exact ]; then
        [ "$(wc -c < "$HOME/attachment")" -eq 122880 ] && echo "exact_SIZE_OK"
      fi
    else
      size=$(wc -c < "$HOME/attachment")
      [ "$size" -le 122880 ] && echo "${scenario}_CAP_OK"
      tail -n 1 "$HOME/attachment" | grep -q "remaining changes omitted" && echo "${scenario}_NOTICE_OK"
      grep -q "truncated" "$HOME/warning" && echo "${scenario}_WARNING_OK"
      head -c 122000 "$HOME/expected" > "$HOME/prefix"
      head -c 122000 "$HOME/attachment" | cmp -s "$HOME/prefix" - && echo "${scenario}_PREFIX_OK"
    fi
  done
')
for scenario in small exact oversized long; do
  assert_match "$scenario diff produces clean message output" "${scenario}_MESSAGE_OK" "$_result"
  assert_match "$scenario diff temporary attachment is removed" "${scenario}_CLEANUP_OK" "$_result"
done
for scenario in small exact; do
  assert_match "$scenario diff attachment remains byte-for-byte unchanged" "${scenario}_UNCHANGED_OK" "$_result"
  assert_match "$scenario diff emits no warning" "${scenario}_NO_WARNING_OK" "$_result"
done
assert_match "boundary diff is exactly 122880 bytes" "exact_SIZE_OK" "$_result"
for scenario in oversized long; do
  assert_match "$scenario diff attachment respects byte cap" "${scenario}_CAP_OK" "$_result"
  assert_match "$scenario diff attachment includes omission notice" "${scenario}_NOTICE_OK" "$_result"
  assert_match "$scenario diff warns on stderr" "${scenario}_WARNING_OK" "$_result"
  assert_match "$scenario diff retains its prefix" "${scenario}_PREFIX_OK" "$_result"
done

# Test klogs_deploy usage
_result=$(_run_interactive "$FIXTURES_DIR" '
  echo "source '"$LOADER"'" > "$HOME/.bashrc"
  source "$HOME/.bashrc"
  if klogs_deploy 2>&1; then
    echo "KDEPLOY_NO_ARGS_FAIL"
  else
    echo "KDEPLOY_NO_ARGS_OK"
  fi
')
assert_match "klogs_deploy no-args returns error" "KDEPLOY_NO_ARGS_OK" "$_result"

# ---------------------------------------------------------------------------
# Scenario 5 - gcoto-model interactive tty selection
# ---------------------------------------------------------------------------
echo ""
echo "=== Scenario 5: gcoto-model tty single-key selection ==="

_result=$(_run_gcoto_model_tty '1')
assert_match "gcoto-model selects openai on single keypress" "__MODEL=openai-codex/gpt-6-luna__" "$_result"
assert_match "gcoto-model interactive success exits zero" "__RC=0__" "$_result"

_result=$(_run_interactive "" '
  echo "source '"$LOADER"'" > "$HOME/.bashrc"
  source "$HOME/.bashrc"
  gcoto-model openai
  echo "__MODEL=${_GCOTO_MODEL:-<unset>}__"
')
assert_match "gcoto-model openai argument selects openai" "__MODEL=openai-codex/gpt-6-luna__" "$_result"

_result=$(_run_gcoto_model_tty 'x2')
assert_match "gcoto-model invalid key reports error" "Invalid choice" "$_result"
assert_match "gcoto-model retries until valid key" "__MODEL=deepseek/deepseek-flash__" "$_result"
assert_match "gcoto-model invalid then valid exits zero" "__RC=0__" "$_result"

_result=$(_run_gcoto_model_tty '3')
assert_match "gcoto-model selects openrouter on single keypress" "__MODEL=openrouter/openai/gpt-6-luna__" "$_result"
assert_match "gcoto-model openrouter keypress exits zero" "__RC=0__" "$_result"

_result=$(_run_interactive "" '
  echo "source '"$LOADER"'" > "$HOME/.bashrc"
  source "$HOME/.bashrc"
  gcoto-model openrouter
  echo "__MODEL=${_GCOTO_MODEL:-<unset>}__"
')
assert_match "gcoto-model openrouter argument selects openrouter" "__MODEL=openrouter/openai/gpt-6-luna__" "$_result"

# ---------------------------------------------------------------------------
# Scenario 6 - gcoto-model shows current model when pre-set
# ---------------------------------------------------------------------------
echo ""
echo "=== Scenario 6: gcoto-model shows current model when pre-set ==="

_result=$(_run_gcoto_model_tty '2' 'openai-codex/gpt-5.4-mini')
assert_match "gcoto-model displays current model line" "Current model: openai-codex/gpt-5.4-mini" "$_result"
assert_match "gcoto-model selection still updates model" "__MODEL=deepseek/deepseek-flash__" "$_result"
assert_match "gcoto-model selection exits zero" "__RC=0__" "$_result"

_result=$(_run_gcoto_model_tty '1')
assert_match "gcoto-model with no initial model selects openai" "__MODEL=openai-codex/gpt-6-luna__" "$_result"
assert_not_match "gcoto-model no initial model omits Current line" "Current model:" "$_result"

# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------
echo ""
test_summary
