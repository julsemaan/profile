#!/usr/bin/env bash
# Regression coverage for CSV files with and without a trailing newline.
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

cat >"$tmp/kubectl" <<'MOCK'
#!/usr/bin/env bash
printf '%s\n' "$@" > "$CALLS"
exec sleep 60
MOCK
chmod +x "$tmp/kubectl"
export PATH="$tmp:$PATH"
export CALLS="$tmp/calls"

for ending in newline no-newline optional-fields; do
  if [[ "$ending" == optional-fields ]]; then
    printf ',,svc/api,8080,80,,' >"$tmp/config.csv"
    printf '%s\n' port-forward svc/api 8080:80 >"$tmp/expected"
  else
    printf 'api,dev,svc/api,8080,80,local,/tmp/kubeconfig' >"$tmp/config.csv"
    printf '%s\n' --kubeconfig /tmp/kubeconfig --context local -n dev port-forward svc/api 8080:80 >"$tmp/expected"
  fi
  if [[ "$ending" == newline ]]; then
    printf '\n' >>"$tmp/config.csv"
  fi
  rm -f "$CALLS"
  status=0
  timeout --kill-after=2s 1s bash "$REPO_ROOT/utils/port-forward.sh" "$tmp/config.csv" >"$tmp/output" 2>&1 || status=$?
  if [[ "$status" != 124 ]]; then
    printf 'FAIL: %s config, expected running forward, got status %s\n' "$ending" "$status" >&2
    cat "$tmp/output" >&2
    exit 1
  fi
  diff -u "$tmp/expected" "$CALLS"
  printf 'PASS: %s config forwards the final row\n' "$ending"
done
