#!/usr/bin/env bash
# tests/run-ci-checks.sh - Run all CI checks locally (best-effort)
set -euo pipefail
cd "$(dirname "$(dirname "${BASH_SOURCE[0]}")")"

failures=0
function run_check {
  local label="$1"
  shift
  echo "=== $label ==="
  if "$@" 2>&1; then echo "  PASS"; else failures=$((failures + 1)); fi
  echo
}

run_check "bash -n" bash -n install setup profile/.bashrc_append profile/gwt profile/bashrc.d/*.bash profile/*.sh utils/*.sh tmuxifiers/*.sh tests/*.sh tests/lib/*.sh
run_check "function syntax" bash tests/check-function-syntax.sh
run_check "smoke tests" bash tests/bashrc-smoke.sh
run_check "tmux-equalize-row" bash tests/tmux-equalize-row-test.sh
run_check "tmux handoff" python3 tests/tmux-handoff-test.py
run_check "gwt" bash tests/gwt-test.sh
run_check "pi-unleashed-safely" bash tests/pi-unleashed-safely-test.sh
run_check "pi config" bash tests/pi-config-test.sh
run_check "Letee installer" bash tests/install-letee-test.sh
run_check "Pi file links (Node 24+)" node --test .pi/extensions/tests/file-links.test.ts
run_check "SSH image paste" node --test .pi/packages/ssh-paste-image/test/*.test.js
run_check "ghostty config" bash tests/ghostty-config-test.sh
run_check "port-forward" bash tests/port-forward-test.sh

if command -v shellcheck >/dev/null 2>&1; then
  run_check "shellcheck" shellcheck -x profile/.bashrc_append profile/gwt profile/bashrc.d/*.bash profile/pi-unleashed-safely.sh profile/install-letee.sh tests/*.sh tests/lib/*.sh
else
  echo "FAIL: shellcheck not installed — install it to proceed" >&2
  failures=$((failures + 1))
fi

if command -v shfmt >/dev/null 2>&1; then
  run_check "shfmt" shfmt -i 2 -d profile/.bashrc_append profile/gwt profile/bashrc.d/*.bash profile/pi-unleashed-safely.sh profile/install-letee.sh tests/*.sh tests/lib/*.sh
else
  echo "FAIL: shfmt not installed — install it to proceed" >&2
  failures=$((failures + 1))
fi

echo "=== $failures failure(s) ==="
[ "$failures" -eq 0 ] || exit 1
