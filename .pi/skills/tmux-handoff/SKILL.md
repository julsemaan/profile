---
name: tmux-handoff
description: Hand off the current task or plan to a fresh interactive Pi session in a new tmux coding window. Use when asked to hand off to another window.
---

# Tmux handoff

Prepare an isolated task worktree and a self-contained handoff, open the worktree with `tnc`, and start interactive `puss` in build mode with the originating session's current model profile in its empty shell pane. Keep the user's current window and pane focused throughout creation and launch. Do not implement the handed-off task in the originating session.

## Prepare

1. Read the project's safety instructions and load the `gwt` skill. Every handoff, including read-only tasks, must run in a dedicated task worktree, never the main checkout or an unrelated task's workspace. Reuse a worktree only when it was explicitly designated for this task; otherwise create one with `gwt create <base-ref> <task-name>` and capture its returned path. Use the requested base ref, or resolve the repository's default branch rather than assuming `origin/main`. Check the source checkout for uncommitted changes. If the task needs them, ask how to carry them over; never silently omit, move, stash, or discard them. Verify the resulting branch and working directory. If creation fails or the sandbox mount excludes sibling worktrees, stop and report the blocker. Never fall back to the current checkout or raw worktree commands.
2. Carry approved changes before launching. For a move, apply a path-scoped patch in the task worktree, verify it matches the source changes, then reverse only that patch in the source checkout. Do not use a blanket restore or stash. Check both working trees afterward. Copy any required untracked files separately. Copy useful scratch scripts and results into the shared handoff directory; `/tmp` files and installed tools in the originating sandbox will not survive into the receiver. Remove hardcoded scratch paths or document the exact setup needed to rerun them.
3. Write a uniquely named handoff under the project's `julsemaan-tmp/` using `write_tmp_document`. Include the goal, decisions, relevant files, implementation steps, validation commands, safety restrictions, and known blockers. State that workspace setup and window creation are already handled so the receiver does not repeat the handoff. Include any uncommitted changes the receiver must preserve. Do not include credentials or the entire conversation.
4. Confirm the handoff is readable through the task worktree and both paths are visible on the host and inside the `puss` mount. `gwt` may symlink `julsemaan-tmp` from the main checkout; verify its target is mounted too. Record the task worktree path and branch in the handoff, and instruct the receiver to work only there. Do not assume sandbox paths exist on the host.

## Preserve the current model profile

Before launching, capture the originating session's effective profile and all three model aliases with their thinking levels. Read only the relevant `build-plan-mode` state from the current session identified by `PI_SESSION_FILE`, or use the extension's current-profile output. Resolve missing state from the extension's runtime state or profile override using its actual precedence rules. An empty `PI_BUILD_PLAN_MODEL_PROFILE` does not mean the default is active, and a concrete `PI_MODEL` does not identify the whole profile. If the effective profile cannot be determined, ask rather than guess.

For a built-in profile, launch `puss --model-profile <captured-profile>`. For a custom profile, launch `puss` without a task, then restore the captured mappings through `/large-model <provider/model> <thinking>`, `/medium-model <provider/model> <thinking>`, and `/small-model <provider/model> <thinking>` in the receiving session. Never replace custom mappings with a built-in profile or change a shared `julsemaan-tmp/model-profile` file to configure one handoff. Record the captured configuration in the handoff.

## Use the host helpers

Read the current definitions before launching. The source is `~/src/profile/`:

- `profile/bashrc.d/10-tmux.bash`: `tnc` aliases `tmux-new-coding` and accepts `--background <directory>`, not a command. Worktree windows are named after their branch.
- `tmuxifiers/coding.window.sh`: the coding layout starts Neovim and devbox panes and leaves an empty shell pane. Inspect the layout rather than hardcoding pane numbers.
- `profile/bashrc.d/30-ai.bash`: `puss` launches sandboxed Pi with `~/src` mounted.

`tnc`, `tmuxifier`, and `puss` may be absent from the agent container. This is expected. Sourcing profile files or running `bash -lic` inside the container does not grant host execution.

Run every tmux CLI call as `letee tmux <args>`, never bare `tmux`. This includes read-only queries, `run-shell`, `send-keys`, and pane capture. Never use `select-window`, `select-pane`, or `switch-client` for a handoff, even followed by a switch back. `letee tmux` passes arguments unchanged, so keep the explicit `-S <socket>` and `-t <target>` on every call. If `letee tmux -V` fails, stop and report it rather than falling back to bare `tmux`.

Before invoking helpers, check whether repository restrictions also prohibit bare tmux calls inside `tnc` or tmuxifier. If so, ask for a narrow handoff-only exception. Without that exception, stop and provide manual instructions. Permission to create a window does not permit restarting or reconfiguring a server.

## Launch

1. Discover the current tmux socket and session from the actual environment. Resolve stable session/window/pane IDs with read-only queries. Never hardcode a username, UID, socket, or session ID from another task. Use an explicit socket and session/pane targets for every `letee tmux` command. Record existing window IDs server-wide with `list-windows -a` before calling the helper.
2. Run the helper from this skill's directory in the sandbox. Use shell-quoted absolute paths and a shared log directory under `julsemaan-tmp/` that both the host and sandbox can access.

   ```sh
   python3 prepare-window.py "$socket" "$source_pane" "$worktree" "$handoff" "$shared_log_dir"
   ```

   The helper checks the host aliases, tmuxifier, and path access before calling `tnc --background` once. It prints only the validated shell pane ID on stdout. Diagnostics and the unique shared result directory are reported on stderr. The `.log`, `.status`, and `.done` files contain structured results, not host startup output. If preflight fails, stop and report the blocker.
3. Identify the new window by the difference from the server-wide snapshot. Require exactly one new window and confirm its `#{session_id}` matches the source pane's session ID. Do not identify it by name alone. If creation fails, is uncertain, or lands in another session, stop. Inspect the existing windows and structured logs, report the actual session and window IDs you can verify, and do not rerun the helper. Record the new window's stable pane IDs and inspect the layout. Reject the originating pane as a launch target.
4. Poll the new window's panes once per second for up to 30 seconds using `letee tmux -S <socket> list-panes -t <new-window-id> -F '#{pane_id} #{pane_current_path}'`. Split each row only at the first space so directory paths containing spaces remain intact. Require a nonempty pane list with the recorded IDs and every pane directory equal to the absolute task worktree path before launching Pi. Compare canonical host paths if symlinks are involved. Do not treat an initial mismatch as failure or assume asynchronous startup is the cause. On timeout, report each pane ID and its actual directory together with captured host errors. Stop without recreating the window, sending corrective `cd` commands, or weakening the all-pane check.
5. Identify the empty shell pane without selecting it. Cross-check the pane ID returned by the helper against the new window's recorded pane IDs and layout. Inspect `pane_current_command` and `capture-pane -p -t <new-shell-pane-id>` through `letee tmux -S <socket>` to verify an idle shell before sending anything. Never send commands to the originating agent, Neovim, a running devbox startup, or an existing user process.
6. Target every `send-keys` and `capture-pane` call explicitly at `<new-shell-pane-id>` with `letee tmux -S <socket>`. Never rely on the active pane or window. In that background shell, launch `puss --model-profile <captured-profile>` for a built-in profile, or `puss` for a custom profile. Shell-quote arguments. Do not pass the handoff as an initial prompt: new sessions default to plan mode. The shell must have loaded the aliases. Prefer sending the launch command to the new interactive shell rather than replacing its shell process, so launch errors remain visible. Do not substitute bare `pi`, use print mode, redirect Pi's stdin or stdout, or pipe the prompt into Pi.
7. Wait for Pi's input editor. Restore custom mappings if needed, then submit `/build` and wait for confirmation. Submit `/model-profile` and verify all alias models and thinking levels match the captured configuration. Verify the status shows build mode. Do not use `PI_SUBAGENT=1` as a mode workaround or invent a `--build` flag. If configuration differs or a command fails, stop before sending the task.
8. Only after mode and profile verification, submit a normal Pi prompt telling the receiver to read and execute the handoff at its absolute path in the task worktree. Treat the path as prompt text, not a shell command. Check the pane output to confirm the handoff was read. A successful window-creation exit code is not evidence that Pi launched. If startup is still underway, report that instead of claiming completion. If it exits, capture the actual error from the pane before retrying. Do not repeat a launch merely because the original window did not visibly change.

## Safety and completion

- Respect repository tmux restrictions unless the user explicitly grants a narrow handoff-only exception. Otherwise, provide manual instructions when restrictions prevent using `tnc`. Do not restart, kill, or reconfigure servers, modify shell configuration, install tools, or bypass sandbox restrictions to make the handoff work.
- If host execution or helper access is unavailable, save the handoff and provide a shell-quoted host command using `tnc --background` and interactive `puss` without focus-changing commands. Report the exact blocker and any captured error. Do not invent an error when none was captured.
- Do not run a live handoff merely to test this skill. Validate commands with stubs or inspect definitions unless the user requests a launch.
- Finish with the workspace, branch, new window/pane IDs, handoff path, verified build mode, inherited profile, and launch status. Leave the user's original focus untouched. Report the target IDs so the user can switch when ready. Do not wait for the receiver to complete the implementation unless asked.
