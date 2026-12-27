#!/usr/bin/env bash
# tests/ghostty-config-test.sh - Ghostty must not downgrade modified keys pi binds natively
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# shellcheck source=tests/lib/assert.sh
source "$SCRIPT_DIR/lib/assert.sh"

ghostty_config="$REPO_ROOT/utils/config.ghostty"

if [[ -f "$ghostty_config" ]]; then
  test_pass "utils/config.ghostty exists"
else
  test_fail "utils/config.ghostty exists" "file not found: $ghostty_config"
  test_summary
  exit 1
fi

# Physical Alt is right Ctrl in Kinto. Both sides must agree on the keys
# used to send plain Home/End without releasing Ctrl.
kinto_config="$REPO_ROOT/utils/kinto.py"
assert_success "Kinto maps Alt+Left to Ctrl+F15" grep -Fq 'K("RC-Left"): K("RC-F15")' "$kinto_config"
assert_success "Kinto maps Alt+Right to Ctrl+F16" grep -Fq 'K("RC-Right"): K("RC-F16")' "$kinto_config"
assert_success "Ghostty sends Home for Ctrl+F15" grep -Fxq 'keybind = ctrl+f15=csi:H' "$ghostty_config"
assert_success "Ghostty sends End for Ctrl+F16" grep -Fxq 'keybind = ctrl+f16=csi:F' "$ghostty_config"

# pi binds ctrl+home and ctrl+end to the transcript top/bottom jumps. A Ghostty
# `csi:H` / `csi:F` override sends the unmodified `home` / `end` sequence instead,
# so pi parses a plain home/end press and the binding never fires.
for key in ctrl+home ctrl+end; do
  overrides="$(grep -E '^[[:space:]]*keybind[[:space:]]*=' "$ghostty_config" | grep -F "$key=" || true)"
  if [[ -z "$overrides" ]]; then
    test_pass "config.ghostty sends ${key} through to the terminal"
  else
    test_fail "config.ghostty sends ${key} through to the terminal" "overridden by: $overrides"
  fi
done

test_summary
