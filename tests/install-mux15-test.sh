#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
mkdir -p "$fixture"/{bin,fresh,editable,download-failure,installer-failure,next}
cp profile/install-mux15.sh "$fixture/install-mux15.sh"
helper="$fixture/install-mux15.sh"

cat >"$fixture/bin/curl" <<'STUB'
#!/bin/sh
set -eu
[ "$#" -eq 2 ] && [ "$1" = -LsSf ] &&
  [ "$2" = https://raw.githubusercontent.com/julsemaan/mux15/main/install.sh ] || exit 1
[ -z "${MUX15_VERSION-}${UV_TOOL_DIR-}${XDG_DATA_HOME-}" ] && [ "$SHELL" = /bin/zsh ] || exit 1
printf 'download\n' >> "$HOME/downloads"
if [ -f "$HOME/fail-download" ]; then
  printf 'curl: download failed\n' >&2
  exit 22
fi
cat <<'INSTALLER'
set -eu
[ "$#" -eq 2 ] && [ "$1" = --branch ] && [ "$2" = main ] || exit 1
printf 'mux15 installer progress\n'
if [ -f "$HOME/fail-install" ]; then
  printf 'uv: install failed\n' >&2
  exit 42
fi
printf 'uv: install progress\n' >&2
bin="$HOME/.local/bin"
tool="$HOME/.local/share/mux15/tools/mux15"
if [ -f "$HOME/installs" ]; then
  [ "$(readlink "$bin/mux15")" = "$tool/bin/mux15" ]
else
  mkdir -p "$bin" "$tool/bin"
  touch "$tool/bin/mux15"
  printf '[tool]\nrequirements = [{ name = "mux15", directory = "/tmp/source" }]\n' > "$tool/uv-receipt.toml"
  ln -s "$tool/bin/mux15" "$bin/mux15"
fi
printf 'installed\n' >> "$HOME/installs"
INSTALLER
STUB
chmod +x "$fixture/bin/curl"

# Exercise the production wrapper without requiring root or real user accounts.
# shellcheck disable=SC1090
source <(awk '/^function (route_stderr_on_failure|install_mux15_for_user) / { emit=1 } emit { print } /^}/ { emit=0 }' install)
function runuser {
  local user="$2"
  [[ "$1" == -u && "$3" == -- ]] || return 1
  shift 3
  [[ "$1" == /usr/bin/env && "$2" == -i && "$3" == "HOME=$fixture/$user" && "$4" == SHELL=/bin/zsh && "$5" == PATH=* && "$6" == /bin/bash ]] || return 1
  "$1" "$2" "$3" "$4" "PATH=$fixture/bin:${5#PATH=}" "$6"
}

export MUX15_VERSION=wrong UV_TOOL_DIR="$fixture/wrong" XDG_DATA_HOME="$fixture/wrong" SHELL=/bin/bash
printf 'exit 99\n' >"$fixture/startup"
export BASH_ENV="$fixture/startup"

install_mux15_for_user "$fixture/fresh" fresh "$helper" /bin/zsh >"$fixture/output" 2>"$fixture/errors"
[[ $(<"$fixture/output") == $'mux15 installer progress\nuv: install progress' ]]
[[ ! -s "$fixture/errors" ]]
[[ $(<"$fixture/fresh/installs") == installed ]]
install_mux15_for_user "$fixture/fresh" fresh "$helper" /bin/zsh
[[ $(<"$fixture/fresh/installs") == $'installed\ninstalled' ]]

home="$fixture/editable"
mkdir -p "$home/.local/bin" "$home/custom tools/mux15/bin" "$home/checkout"
touch "$home/custom tools/mux15/bin/mux15" "$home/checkout/keep"
cat >"$home/custom tools/mux15/uv-receipt.toml" <<EOF
[tool]
requirements = [{ name = "mux15", editable = "$home/checkout" }]
EOF
ln -s '../../custom tools/mux15/bin/mux15' "$home/.local/bin/mux15"
[[ $(install_mux15_for_user "$home" editable "$helper" /bin/zsh) == *'editable uv install'* ]]
[[ ! -e "$home/downloads" && -L "$home/.local/bin/mux15" && -f "$home/checkout/keep" ]]

# A failed curl leaves sh with an empty script and a successful exit, so this also tests pipefail.
touch "$fixture/download-failure/fail-download" "$fixture/installer-failure/fail-install"
for user in download-failure installer-failure next; do
  install_mux15_for_user "$fixture/$user" "$user" "$helper" /bin/zsh
done >"$fixture/output" 2>"$fixture/errors"
[[ $(<"$fixture/output") == $'mux15 installer progress\nmux15 installer progress\nuv: install progress' ]]
[[ $(<"$fixture/errors") == $'curl: download failed\nmux15 installation failed for download-failure\nuv: install failed\nmux15 installation failed for installer-failure' ]]
[[ $(<"$fixture/next/installs") == installed ]]

status=0
route_stderr_on_failure sh -c 'echo "stdout only"; exit 42' >"$fixture/output" 2>"$fixture/errors" || status=$?
[[ "$status" -eq 42 && $(<"$fixture/output") == 'stdout only' && ! -s "$fixture/errors" ]]
printf 'mux15 installer tests passed\n'
