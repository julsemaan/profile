#!/usr/bin/env bash
# Equalize widths in the selected row, or every row in its window.
# Usage: tmux-equalize-row.sh [--all] pane_id

set -euo pipefail

all_rows=false
if [[ "${1:-}" == --all ]]; then
  all_rows=true
  shift
fi
pane_target="${1:?pane target required}"
window_target=$(tmux display-message -p -t "$pane_target" '#{window_id}')
current_top=$(tmux display-message -p -t "$pane_target" '#{pane_top}')
panes=$(tmux list-panes -t "$window_target" -F '#{pane_id} #{pane_top} #{pane_width}')

row_tops=("$current_top")
if $all_rows; then
  mapfile -t row_tops < <(awk '{print $2}' <<<"$panes" | sort -nu)
fi

for row_top in "${row_tops[@]}"; do
  panes_in_row=()
  total_width=0
  while IFS=' ' read -r pane_id pane_top pane_width; do
    if [[ "$pane_top" == "$row_top" ]]; then
      panes_in_row+=("$pane_id")
      total_width=$((total_width + pane_width))
    fi
  done <<<"$panes"

  count=${#panes_in_row[@]}
  if ((count <= 1)); then
    continue
  fi

  equal_width=$(((total_width + count - 1) / count))
  for pane_id in "${panes_in_row[@]}"; do
    tmux resize-pane -t "$pane_id" -x "$equal_width"
  done
done
