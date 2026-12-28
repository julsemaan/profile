#!/usr/bin/env bash
# tests/pi-config-test.sh - Regression test for Pi settings deployment
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# shellcheck source=tests/lib/assert.sh
source "$SCRIPT_DIR/lib/assert.sh"

settings_json="$REPO_ROOT/.pi/settings.json"
models_json="$REPO_ROOT/.pi/models.json"
mcp_json="$REPO_ROOT/.pi/mcp.json"
legacy_global_json="$REPO_ROOT/.pi/settings.global.json"
install_file="$REPO_ROOT/install"

# 1. The single settings file exists
if [[ -f "$settings_json" ]]; then
  test_pass ".pi/settings.json exists"
else
  test_fail ".pi/settings.json exists" "file not found: $settings_json"
fi

# 2. The abandoned split file must not come back
if [[ -e "$legacy_global_json" ]]; then
  test_fail ".pi/settings.global.json is removed" "found legacy file: $legacy_global_json"
else
  test_pass ".pi/settings.global.json is removed"
fi

# 3. install deploys .pi/settings.json to ~/.pi/agent/settings.json
if grep -q 'exact_sync_files=.*settings\.json' "$install_file"; then
  test_pass "install syncs settings.json to ~/.pi/agent"
else
  test_fail "install syncs settings.json to ~/.pi/agent" "settings.json not in exact_sync_files"
fi

assert_success "install syncs keybindings.json to ~/.pi/agent" \
  grep -Eq '^[[:space:]]*exact_sync_files="([^" ]+ )*keybindings\.json([ "])' "$install_file"

assert_success "install syncs usage.json to ~/.pi/agent" \
  grep -Eq '^[[:space:]]*exact_sync_files="([^" ]+ )*usage\.json([ "])' "$install_file"

if node - "$REPO_ROOT/.pi/keybindings.json" <<'NODE'; then
const assert = require('node:assert/strict');
const fs = require('node:fs');
const bindings = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
assert.deepEqual(bindings['tui.altScreen.bottom'], ['ctrl+r', 'ctrl+end']);
NODE
  test_pass ".pi/keybindings.json jumps to the transcript end with Ctrl+R or Ctrl+End"
else
  test_fail ".pi/keybindings.json jumps to the transcript end with Ctrl+R or Ctrl+End" "missing or incorrect tui.altScreen.bottom binding"
fi

# 4. Model default and managed packages live in settings.json
if grep -q '"defaultModel": "gpt-6-luna"' "$settings_json"; then
  test_pass ".pi/settings.json defaults to gpt-6-luna"
else
  test_fail ".pi/settings.json defaults to gpt-6-luna" "defaultModel is not gpt-6-luna"
fi

for pkg in "npm:pi-web-access" "npm:@earendil-works/pi-tui" "npm:pi-mcp-adapter" "npm:mux15-pi@0.5.0" "npm:pi-claude-bridge" "npm:@patrick-lindemann/pi-usage@0.5.3" "./packages/ssh-paste-image" "npm:@tintinweb/pi-subagents@0.26.3" "https://github.com/DietrichGebert/ponytail@v4.7.0"; do
  if grep -qF "\"$pkg\"" "$settings_json"; then
    test_pass ".pi/settings.json contains $pkg"
  else
    test_fail ".pi/settings.json contains $pkg" "missing: $pkg"
  fi
done

if node - "$REPO_ROOT/.pi/usage.json" <<'NODE'; then
const assert = require('node:assert/strict');
const fs = require('node:fs');
const usage = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
assert.deepEqual(usage.providerOrder, ['openai-codex', 'claude-bridge']);
assert.deepEqual(usage.windows, ['fiveHour', 'weekly']);
assert.match(usage.display.format, /\{remaining\}/);
assert.match(usage.display.format, /\{reset\}/);
NODE
  test_pass ".pi/usage.json configures both providers and displays remaining quotas with resets"
else
  test_fail ".pi/usage.json configures both providers and displays remaining quotas with resets" "missing file, invalid JSON, or incorrect settings"
fi

if [[ -f "$REPO_ROOT/.pi/extensions/subagent-profiles.ts" && ! -e "$REPO_ROOT/.pi/extensions/subagent" ]]; then
  test_pass "native subagents replaces the legacy extension"
else
  test_fail "native subagents replaces the legacy extension" "missing profile integration or legacy extension remains"
fi

# Configured children must not load parent-only lifecycle handlers.
for agent in "$REPO_ROOT"/.pi/agents/*.md; do
  if awk '
    NR == 1 { next }
    /^---$/ { exit }
    /^exclude_extensions:/ {
      sub(/^exclude_extensions:[[:space:]]*/, "")
      count = split($0, exclusions, ",")
      for (i = 1; i <= count; i++) {
        gsub(/^[[:space:]]+|[[:space:]]+$/, "", exclusions[i])
        excluded[exclusions[i]] = 1
      }
    }
    END { exit !(excluded["build-plan-mode"] && excluded["mux15-pi"]) }
  ' "$agent"; then
    test_pass "${agent##*/} excludes build-plan-mode and mux15-pi"
  else
    test_fail "${agent##*/} excludes build-plan-mode and mux15-pi" "missing required extension exclusion"
  fi
done

# 5. settings.json parses as valid JSON
if command -v node >/dev/null 2>&1; then
  if node -e "JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'))" "$settings_json" 2>/dev/null; then
    test_pass ".pi/settings.json parses as valid JSON (node)"
  else
    test_fail ".pi/settings.json parses as valid JSON (node)" "invalid JSON"
  fi
elif command -v python3 >/dev/null 2>&1; then
  if python3 -c "import json,sys; json.load(open(sys.argv[1]))" "$settings_json" 2>/dev/null; then
    test_pass ".pi/settings.json parses as valid JSON (python3)"
  else
    test_fail ".pi/settings.json parses as valid JSON (python3)" "invalid JSON"
  fi
elif command -v jq >/dev/null 2>&1; then
  if jq empty "$settings_json" 2>/dev/null; then
    test_pass ".pi/settings.json parses as valid JSON (jq)"
  else
    test_fail ".pi/settings.json parses as valid JSON (jq)" "invalid JSON"
  fi
else
  test_fail "JSON parsing check" "no parser available (node, python3, jq)"
fi

# 6. models.json parses as JSON and keeps a providers object (pi rejects {})
if command -v node >/dev/null 2>&1; then
  if node -e "const c=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); if(typeof c.providers!=='object'||c.providers===null||Array.isArray(c.providers)) process.exit(1)" "$models_json" 2>/dev/null; then
    test_pass ".pi/models.json has a providers object (node)"
  else
    test_fail ".pi/models.json has a providers object (node)" "missing providers or invalid JSON"
  fi
elif command -v python3 >/dev/null 2>&1; then
  if python3 -c "import json,sys; c=json.load(open(sys.argv[1])); assert isinstance(c.get('providers'), dict)" "$models_json" 2>/dev/null; then
    test_pass ".pi/models.json has a providers object (python3)"
  else
    test_fail ".pi/models.json has a providers object (python3)" "missing providers or invalid JSON"
  fi
elif command -v jq >/dev/null 2>&1; then
  if jq -e '.providers | type == "object"' "$models_json" >/dev/null 2>&1; then
    test_pass ".pi/models.json has a providers object (jq)"
  else
    test_fail ".pi/models.json has a providers object (jq)" "missing providers or invalid JSON"
  fi
else
  test_fail "models.json schema check" "no parser available (node, python3, jq)"
fi

# 7. Pi allows Jira/Confluence tools and Rovo search, not forge MCP.
if node - "$mcp_json" <<'NODE'; then
const assert = require('node:assert/strict');
const fs = require('node:fs');
const servers = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).mcpServers;
assert.deepEqual(Object.keys(servers).sort(), ['atlassian', 'playwright']);
const a = servers.atlassian;
assert.equal(a.url, 'https://mcp.atlassian.com/v2/mcp?tools=all');
assert.equal(a.headers.Authorization, 'Basic $env:BB_MCP_TOKEN');
assert.equal(a.lifecycle, 'lazy');
assert.deepEqual(a.includeTools, [
  '*Jira*', '*Confluence*', 'getAccessibleAtlassianResources',
  'atlassianUserInfo', 'getContentFormatGuide', 'search',
]);
const allowed = name => a.includeTools.some(pattern =>
  new RegExp('^' + pattern.split('*').join('.*') + '$').test(name));
for (const name of ['getJiraIssue', 'searchJiraIssuesUsingJql', 'getConfluencePage', 'searchConfluenceUsingCql', 'search']) assert.ok(allowed(name), name);
for (const name of ['discover', 'executeRead', 'executeWrite', 'executeDestructive',
  'listBitbucketRepoPullRequests', 'createBitbucketRepoPullRequest',
  'fetch', 'getTeamworkGraph', 'getLoomVideo']) assert.ok(!allowed(name), name);
NODE
  test_pass ".pi/mcp.json restricts Atlassian tools and allows Rovo search"
else
  test_fail ".pi/mcp.json restricts Atlassian tools and allows Rovo search" "invalid server or allowlist"
fi

# 8. Headless browser: the MCP entry and the image browsers must stay paired
if grep -q '"command": "playwright-mcp"' "$mcp_json" && grep -q '"--headless"' "$mcp_json" && grep -q '"--browser"' "$mcp_json"; then
  test_pass ".pi/mcp.json runs the Playwright MCP headless"
else
  test_fail ".pi/mcp.json runs the Playwright MCP headless" "playwright entry missing headless/browser flags"
fi

if grep -q 'npm i -g "@playwright/mcp' "$REPO_ROOT/code-sandbox/Dockerfile" &&
  grep -q 'PLAYWRIGHT_BROWSERS_PATH' "$REPO_ROOT/code-sandbox/Dockerfile" &&
  grep -q 'install-browser .*chromium' "$REPO_ROOT/code-sandbox/Dockerfile"; then
  test_pass "code-sandbox image installs Playwright browsers"
else
  test_fail "code-sandbox image installs Playwright browsers" "missing playwright install in code-sandbox/Dockerfile"
fi

# Exercise just the installer function against a fake host, without provisioning this machine.
apparmor_test_root="$(mktemp -d)"
trap 'rm -rf "$apparmor_test_root"' EXIT
mkdir -p "$apparmor_test_root/bin" "$apparmor_test_root/etc/apparmor.d/abi" "$apparmor_test_root/sys/module/apparmor/parameters"
printf 'Y\n' >"$apparmor_test_root/sys/module/apparmor/parameters/enabled"
printf '# ABI placeholder\n' >"$apparmor_test_root/etc/apparmor.d/abi/4.0"
cat >"$apparmor_test_root/bin/install" <<'STUB'
#!/bin/bash
set -eu
printf '%s\n' "$@" >>"$APPARMOR_INSTALL_LOG"
cp "${@: -2}"
STUB
cat >"$apparmor_test_root/bin/apparmor_parser" <<'STUB'
#!/bin/bash
printf '%s\n' "$@" >>"$APPARMOR_PARSER_LOG"
exit "${APPARMOR_PARSER_EXIT:-0}"
STUB
chmod +x "$apparmor_test_root/bin/"*
# Rewrite only host paths in the extracted function so the checks and writes stay in the fixture.
# shellcheck disable=SC1090
source <(awk -v root="$apparmor_test_root" '
  /^function install_pi_buildkit_apparmor / { emit=1 }
  emit { gsub(/\/etc\/apparmor\.d/, root "/etc/apparmor.d"); gsub(/\/sys\//, root "/sys/"); print }
  emit && /^}/ { exit }
' "$install_file")
function run_apparmor_install {
  PATH="$apparmor_test_root/bin:$PATH" \
    APPARMOR_INSTALL_LOG="$apparmor_test_root/install.log" \
    APPARMOR_PARSER_LOG="$apparmor_test_root/parser.log" \
    install_pi_buildkit_apparmor "$REPO_ROOT"
}
assert_success "enabled AppArmor 4 installs and loads BuildKit policy" run_apparmor_install
assert_success "installed AppArmor policy matches repository" cmp "$REPO_ROOT/profile/apparmor/pi-buildkit" "$apparmor_test_root/etc/apparmor.d/pi-buildkit"
assert_contains "policy installation sets root ownership and read permissions" "$(<"$apparmor_test_root/install.log")" $'-o\nroot\n-g\nroot\n-m\n0644'
assert_contains "policy is loaded without restarting AppArmor" "$(<"$apparmor_test_root/parser.log")" $'-r\n'
APPARMOR_PARSER_EXIT=1 assert_fail "policy load failure is reported" run_apparmor_install
rm -f "$apparmor_test_root/install.log" "$apparmor_test_root/parser.log"
printf 'N\n' >"$apparmor_test_root/sys/module/apparmor/parameters/enabled"
assert_success "disabled AppArmor skips policy setup" run_apparmor_install
if [[ ! -e "$apparmor_test_root/install.log" && ! -e "$apparmor_test_root/parser.log" ]]; then
  test_pass "disabled AppArmor does not install or load a policy"
else
  test_fail "disabled AppArmor does not install or load a policy" "unexpected command"
fi
printf 'Y\n' >"$apparmor_test_root/sys/module/apparmor/parameters/enabled"
rm "$apparmor_test_root/etc/apparmor.d/abi/4.0"
assert_success "older AppArmor skips policy setup" run_apparmor_install
if [[ ! -e "$apparmor_test_root/install.log" && ! -e "$apparmor_test_root/parser.log" ]]; then
  test_pass "older AppArmor does not install or load a policy"
else
  test_fail "older AppArmor does not install or load a policy" "unexpected command"
fi
assert_contains "profile install invokes policy deployment" "$(<"$install_file")" "install_pi_buildkit_apparmor \"\$d\""

# OpenCode keeps its existing Atlassian connection and auth interpolation.
if node - "$REPO_ROOT" <<'NODE'; then
const fs = require('fs');
const root = process.argv[2];
const server = JSON.parse(fs.readFileSync(root + '/.opencode/opencode.json', 'utf8')).mcp.bitbucket;
if (server.url !== 'https://mcp.atlassian.com/v2/mcp' ||
    server.headers.Authorization !== 'Basic {env:BB_MCP_TOKEN}') process.exit(1);
NODE
  test_pass "OpenCode preserves Atlassian v2 and Basic auth"
else
  test_fail "OpenCode preserves Atlassian v2 and Basic auth" "endpoint or auth changed"
fi

test_summary
