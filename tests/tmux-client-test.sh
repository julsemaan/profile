#!/usr/bin/env bash
# Installed-image smoke check. Never uses a live tmux socket.
set -euo pipefail
scratch="$(mktemp -d /tmp/pi-tmux-client.XXXXXX)"
tmux_path="$(letee tmux-path)"
tmux_path="${tmux_path#LETEE_TMUX=}"
trap '"$tmux_path" -S "$scratch/sock" kill-server 2>/dev/null || true; rm -rf "$scratch"' EXIT
"$tmux_path" -S "$scratch/sock" -f /dev/null new-session -d -s check
version="$(tmux -S "$scratch/sock" display-message -p '#{version}')"
[[ "tmux $version" == "$("$tmux_path" -S "$scratch/sock" -V)" ]]
printf 'PASS: bundled client can query its server (%s)\n' "$version"
