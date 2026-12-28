#!/usr/bin/env bash
set -euo pipefail

cd "$HOME"

# uv links commands to <tool>/bin/<command> and writes the receipt in <tool>.
link="$HOME/.local/bin/mux15"
if target=$(readlink "$link"); then
  [[ "$target" == /* ]] || target="${link%/*}/$target"
  receipt="${target%/*}/../uv-receipt.toml"
  if [[ -f "$receipt" ]] && grep -Eq '\{[[:space:]]*name[[:space:]]*=[[:space:]]*"mux15",[[:space:]]*editable[[:space:]]*=[[:space:]]*".+"[[:space:]]*\}' "$receipt"; then
    printf 'Skipping mux15 in %s: editable uv install\n' "$HOME"
    exit 0
  fi
fi

curl -LsSf https://raw.githubusercontent.com/julsemaan/mux15/main/install.sh | sh -s -- --branch main
