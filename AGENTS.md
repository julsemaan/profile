# Profile Concept

This repository (`julsemaan/profile`) is a **personal developer environment profile** that bootstraps
and manages shell, editor, tmux, and AI coding-agent tooling across machines. It is designed to be
installed on fresh systems (servers, workstations, containers) via a one-liner curl bootstrap.

## Development Workflow

Working in the profile should be done on the `master` branch unless you are already working in a different branch.

**You will always be running in a sandboxed environment, do not assume that the filesystem is the same as the local machine.**

## High-Level Architecture

The profile consists of several layers:

1. **Bootstrap & install** — `setup` curls and runs `install`, which is the main provisioning script.
2. **Shell configuration** — `.bashrc_append`, `.inputrc`, `.blerc`, `.fzf` sourced into the user's
   `~/.bashrc`. Provides a rich prompt with git status, history preservation, tmux integration, and
   shell completion improvements (ble.sh, fzf, complete_alias).
3. **Editor configuration** — `.vimrc` (vim with Vundle plugins), Neovim profile (cloned from
   `julsemaan/nvim-profile`), and common `.gitignore`.
4. **Tmux configuration** — `.tmux.conf` with TPM plugins (catppuccin theme, vim-tmux-navigator,
   tmux-yank, tmux-sensible), custom keybindings, and tmuxifier for window/session layouts.
5. **AI coding agents (sandboxed)** — Shell wrappers (`pi-unleashed-safely`, `opencode-unleashed-safely`,
   `codex-unleashed-safely`) that run each agent inside a Docker container based on a shared base
   image (`julsemaan/code-sandbox-img`).
6. **Pi coding agent configuration** — `.pi/` directory containing agent definitions, extensions,
   prompts, modes, MCP servers, and model settings.
7. **Tmuxifier session layouts** — `tmuxifiers/` directory with predefined tmux session/window
   layouts for common workflows (coding, kpp, kubex).
8. **Utilities** — `utils/` with kinto config for macOS key remapping, Ghostty config,
   port-forwarding scripts, and more.
9. **Self-updating** — A system cron job (`cron`) and daily cron script (`cron.daily`) that
   periodically re-runs the install to stay up to date.

## How Installation Works

### Bootstrap (`setup`)

```
curl -L -s https://semaan.ca/jsemaan-profile | bash
```

This downloads the latest `install` script from the repository's master branch and runs it.

## The Sandbox Pattern: "unleashed-safely"

All three AI coding agents (pi, opencode, codex) are wrapped in a **Docker-based sandbox** pattern:

- Selected host paths are explicitly bind-mounted for persistence (e.g., pi's `~/.pi`, opencode's
  config/cache/data). `pi-unleashed-safely` can opt into read-only SSH file mounts only when
  `PI_SSH_KEY_PATH` is set to a host private-key file. In that case it also mounts `~/.ssh/known_hosts`
  and `~/.ssh/config` read-only when present. It does not forward an SSH agent or socket. It also
  joins the Docker network named `kind` when that network exists, so kind cluster containers
  resolve inside the sandbox.
- **Clipboard integration** is achieved by forwarding terminal environment variables and mounting
  tmux/X11/Wayland sockets when available.
- API keys for AI providers are forwarded from the host environment.

### Important

When modifying pi extensions or configuration, always edit the files under `.pi/` in this repository.
During install, these are copied to each user's `~/.pi/agent/`. Never apply changes directly to
`~/.pi/` on a live system or to node_modules.

## Sandbox Awareness

Since the AI coding agents run inside Docker containers:
- The filesystem is **not** the same as the host machine.
- The agent sees only the mounted working directory and its own ephemeral home.
- System commands (apt, systemctl, etc.) are either unavailable or run inside the sandbox.
- Most tools (git, curl, vim, tmux, go, kubectl, helm, rg, python, shellcheck, shfmt) are present inside the container.
- Do not assume access to host-specific paths, services, or credentials.

## Cron & Self-Updating

- **`cron`** — Installed as `/etc/cron.d/jprofile`. Runs hourly to clear ble.sh cache (which can leak).
  Content:
  ```
  0 * * * * root /bin/bash -c "rm -fr /run/user/*/blesh/*"
  ```
- **`cron.daily`** — Installed as `/etc/cron.daily/jprofile`. Re-runs the install script daily.
  Content:
  ```bash
  curl -L -s https://semaan.ca/jsemaan-profile | bash > /dev/null
  ```

## Summary of Key Directories

| Path | Purpose |
|---|---|
| `profile/` | Shell config files (.bashrc_append, .vimrc, .tmux.conf, .inputrc, .blerc, .gitignore) |
| `profile/pi-unleashed-safely.sh` | Pi coding agent sandbox wrapper |
| `profile/opencode-unleashed-safely.sh` | OpenCode coding agent sandbox wrapper |
| `profile/codex-unleashed-safely.sh` | Codex CLI sandbox wrapper |
| `code-sandbox/` | Dockerfile + README for the shared base image |
| `.pi/` | Pi agent config (agents, extensions, prompts, modes, settings, MCP, models) |
| `.opencode/` | OpenCode system config (opencode.json, tui.json, agent dir, plugins) |
| `tmuxifiers/` | Tmuxifier session/window layouts |
| `utils/` | Utility scripts (Ghostty config, kinto, port-forwarding, etc.) |
| `cron` | Hourly cron job (ble.sh cache cleanup) |
| `cron.daily` | Daily re-install bootstrap |
| `install` | Main provisioning script |
| `setup` | One-liner bootstrap that curls and runs install |


