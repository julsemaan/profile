#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
mkdir -p "$fixture"/{bin,fresh,editable,download-failure,installer-failure,next}
cp profile/install-letee.sh "$fixture/install-letee.sh"
helper="$fixture/install-letee.sh"

cat >"$fixture/bin/curl" <<'STUB'
#!/bin/sh
set -eu
[ "$#" -eq 2 ] && [ "$1" = -LsSf ] &&
  [ "$2" = https://raw.githubusercontent.com/julsemaan/letee/main/install.sh ] || exit 1
[ -z "${LETEE_VERSION-}${UV_TOOL_DIR-}${XDG_DATA_HOME-}" ] && [ "$SHELL" = /bin/zsh ] || exit 1
printf 'download\n' >> "$HOME/downloads"
if [ -f "$HOME/fail-download" ]; then
  printf 'curl: download failed\n' >&2
  exit 22
fi
cat <<'INSTALLER'
set -eu
[ "$#" -eq 0 ] || exit 1
printf 'Letee installer progress\n'
if [ -f "$HOME/fail-install" ]; then
  printf 'uv: install failed\n' >&2
  exit 42
fi
printf 'uv: install progress\n' >&2
bin="$HOME/.local/bin"
tool="$HOME/.local/share/letee/tools/letee"
if [ -f "$HOME/installs" ]; then
  [ "$(readlink "$bin/letee")" = "$tool/bin/letee" ]
  [ "$(readlink "$bin/agent-status")" = "$tool/bin/agent-status" ]
else
  mkdir -p "$bin" "$tool/bin"
  touch "$tool/bin/letee" "$tool/bin/agent-status"
  printf '[tool]\nrequirements = [{ name = "letee", directory = "/tmp/source" }]\n' > "$tool/uv-receipt.toml"
  ln -s "$tool/bin/letee" "$bin/letee"
  ln -s "$tool/bin/agent-status" "$bin/agent-status"
fi
printf 'installed\n' >> "$HOME/installs"
INSTALLER
STUB
chmod +x "$fixture/bin/curl"

# Exercise the production wrapper without requiring root or real user accounts.
# shellcheck disable=SC1090
source <(awk '/^function (route_stderr_on_failure|install_letee_for_user) / { emit=1 } emit { print } /^}/ { emit=0 }' install)
function runuser {
  local user="$2"
  [[ "$1" == -u && "$3" == -- ]] || return 1
  shift 3
  [[ "$1" == /usr/bin/env && "$2" == -i && "$3" == "HOME=$fixture/$user" && "$4" == SHELL=/bin/zsh && "$5" == PATH=* && "$6" == /bin/bash ]] || return 1
  "$1" "$2" "$3" "$4" "PATH=$fixture/bin:${5#PATH=}" "$6"
}

export LETEE_VERSION=wrong UV_TOOL_DIR="$fixture/wrong" XDG_DATA_HOME="$fixture/wrong" SHELL=/bin/bash
printf 'exit 99\n' >"$fixture/startup"
export BASH_ENV="$fixture/startup"

install_letee_for_user "$fixture/fresh" fresh "$helper" /bin/zsh >"$fixture/output" 2>"$fixture/errors"
[[ $(<"$fixture/output") == $'Letee installer progress\nuv: install progress' ]]
[[ ! -s "$fixture/errors" ]]
[[ $(<"$fixture/fresh/installs") == installed ]]
install_letee_for_user "$fixture/fresh" fresh "$helper" /bin/zsh
[[ $(<"$fixture/fresh/installs") == $'installed\ninstalled' ]]

home="$fixture/editable"
mkdir -p "$home/.local/bin" "$home/custom tools/letee/bin" "$home/checkout"
touch "$home/custom tools/letee/bin/letee" "$home/custom tools/letee/bin/agent-status" "$home/checkout/keep"
cat >"$home/custom tools/letee/uv-receipt.toml" <<EOF
[tool]
requirements = [{ name = "letee", editable = "$home/checkout" }]
EOF
ln -s '../../custom tools/letee/bin/letee' "$home/.local/bin/letee"
ln -s '../../custom tools/letee/bin/agent-status' "$home/.local/bin/agent-status"
[[ $(install_letee_for_user "$home" editable "$helper" /bin/zsh) == *'editable uv install'* ]]
[[ ! -e "$home/downloads" && -L "$home/.local/bin/letee" && -L "$home/.local/bin/agent-status" && -f "$home/checkout/keep" ]]

# A failed curl leaves sh with an empty script and a successful exit, so this also tests pipefail.
touch "$fixture/download-failure/fail-download" "$fixture/installer-failure/fail-install"
for user in download-failure installer-failure next; do
  install_letee_for_user "$fixture/$user" "$user" "$helper" /bin/zsh
done >"$fixture/output" 2>"$fixture/errors"
[[ $(<"$fixture/output") == $'Letee installer progress\nLetee installer progress\nuv: install progress' ]]
[[ $(<"$fixture/errors") == $'curl: download failed\nLetee installation failed for download-failure\nuv: install failed\nLetee installation failed for installer-failure' ]]
[[ $(<"$fixture/next/installs") == installed ]]

status=0
route_stderr_on_failure sh -c 'echo "stdout only"; exit 42' >"$fixture/output" 2>"$fixture/errors" || status=$?
[[ "$status" -eq 42 && $(<"$fixture/output") == 'stdout only' && ! -s "$fixture/errors" ]]
printf 'Letee installer tests passed\n'
