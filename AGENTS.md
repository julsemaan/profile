# Profile Concept

This repository (`julsemaan/profile`) is a **personal developer environment profile** that bootstraps
and manages shell, editor, tmux, and AI coding-agent tooling across machines. It is designed to be
installed on fresh systems (servers, workstations, containers) via a one-liner curl bootstrap.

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

### Install script (`install`)

The `install` script:

1. **Clones or uses the local copy** of the repository.
2. **Copies config files** to `/usr/local/etc/` (system-wide):
   - `.bashrc_append` → `/usr/local/etc/.bashrc_append`
   - `.inputrc` → `/usr/local/etc/.inputrc`
   - `.tmux.conf` → `/usr/local/etc/.tmux.conf`
   - `.vimrc` → `/usr/local/etc/.vimrc`
   - `.gitignore` → `/usr/local/etc/.gitignore`
   - `.blerc` → `/usr/local/etc/.blerc`
3. **Installs sandbox wrappers** to `/usr/local/bin/`:
   - `codex-unleashed-safely`
   - `opencode-unleashed-safely`
   - `pi-unleashed-safely`
4. **Installs opencode system config** from `.opencode/` to `/usr/local/etc/opencode/`.
5. **Installs tmuxifier layouts** from `tmuxifiers/` to `/usr/local/etc/tmuxifiers/`.
6. **Installs Neovim** from upstream tarball to `/opt/nvim-linux64`.
7. **Configures Vim** by sourcing `/usr/local/etc/.vimrc` from the system vimrc and installing
   Vundle plugins.
8. **Sets up git** with a system-level core.excludesfile pointing at the installed `.gitignore`.
9. **Iterates over all user home directories** and:
   - Symlinks/copies config files (`.tmux.conf`, `.inputrc`, `.blerc`)
   - Creates config dirs for Ghostty, kinto, direnv
   - Sources `.bashrc_append` into each user's `~/.bashrc`
   - Installs TPM (Tmux Plugin Manager)
   - Clones/updates the Neovim profile
   - Installs the pi agent configuration (`install_pi_global_config`): copies `.pi/.*` files
     into `~/.pi/agent/`
10. **Installs supporting tools**:
    - Tmuxifier (session/window manager for tmux)
    - ble.sh (bash-line-editor, syntax highlighting and completion)
    - fzf (fuzzy finder)
    - complete_alias (bash completion for aliases)
11. **Installs cron jobs**:
    - `/etc/cron.d/jprofile` — hourly cleanup of ble.sh cache
    - `/etc/cron.daily/jprofile` — daily re-install of the profile

## The Sandbox Pattern: "unleashed-safely"

All three AI coding agents (pi, opencode, codex) are wrapped in a **Docker-based sandbox** pattern:

- Each wrapper script builds (or reuses) a Docker image on top of `julsemaan/code-sandbox-img:latest`.
- The container runs the AI agent with **read/write access only to the mounted working directory**.
- The container has **no access to the host system** beyond the mounted paths — no ability to modify
  system config or install packages globally. Sensitive host-file access is blocked apart from two
  exceptions: the opt-in read-only SSH key mount, the read-write `~/.claude` mount used by
  `pi-claude-bridge`, and the read-only registry config mount when BuildKit is enabled.
- The agent's home directory is a **tmpfs** (ephemeral), so no state persists on the host.
- Selected host paths are explicitly bind-mounted for persistence (e.g., pi's `~/.pi`, opencode's
  config/cache/data). `pi-unleashed-safely` can opt into read-only SSH file mounts only when
  `PI_SSH_KEY_PATH` is set to a host private-key file. In that case it also mounts `~/.ssh/known_hosts`
  and `~/.ssh/config` read-only when present. It does not forward an SSH agent or socket. It also
  joins the Docker network named `kind` when that network exists, so kind cluster containers
  resolve inside the sandbox.
- **Clipboard integration** is achieved by forwarding terminal environment variables and mounting
  tmux/X11/Wayland sockets when available.
- **Go module cache** is mounted from the host (read-only by default) to reuse downloaded modules.
- API keys for AI providers are forwarded from the host environment.
- `pi-unleashed-safely.sh --docker-host` starts a companion Docker-in-Docker
  container (`pi-dind`) on a private network. Pi container gets `DOCKER_HOST` pointing
  at it. This companion is privileged, not rootless. No host socket is mounted.
- `pi-unleashed-safely.sh --buildkit` enables a reusable rootless BuildKit companion per
  resolved host UID. It uses dedicated state and Unix-socket volumes, no TCP endpoint,
  and no host Docker socket. First use requires `--rebuild` for matching `buildctl`.
  Enabling BuildKit also mounts the resolved host user's `~/.docker/config.json` read-only
  when present. `PI_DOCKER_CONFIG_DIR` overrides that directory. Only standalone `auths`
  are supported, not credential helpers. The agent can read credentials and push for the session.
  Rootless BuildKit requires relaxed container security settings and shares the host kernel,
  builder state, and cache across enabled sessions for the same user. No privileged fallback
  or host sysctl changes are applied. See `profile/pi-buildkit.md` for usage and cleanup.
  On enabled AppArmor 4 hosts, `install` deploys and loads `/etc/apparmor.d/pi-buildkit`;
  the wrapper selects it automatically to allow user namespaces without changing global
  restrictions. Old companions must be recreated to pick up the policy, retaining cache.
  Real build, cache, archive, and authenticated-push checks passed on an AppArmor-enabled host.

### Shared Base Image: `julsemaan/code-sandbox-img`

From `code-sandbox/Dockerfile`:
- Based on `node:25-bookworm`
- Includes: Go, kubectl, Helm, ripgrep, Python 3 (with `python` alias via `python-is-python3`),
  `shellcheck`, `shfmt` (pinned), vim, tmux, clipboard utilities (xclip, xsel, wl-clipboard),
  headless Chromium with Playwright MCP (browsers in `/opt/ms-playwright`, outside the ephemeral home)
- Published via GitHub Actions on push (see `.github/workflows/docker.yml`)

### Wrapper Scripts

| Script | Agent | Image | Entrypoint |
|---|---|---|---|
| `pi-unleashed-safely.sh` | `@earendil-works/pi-coding-agent` | `pi-unleashed-safely:latest` | `pi` |
| `opencode-unleashed-safely.sh` | `opencode-ai` | `opencode-unleashed-safely:latest` | `opencode` |
| `codex-unleashed-safely.sh` | `@openai/codex` | `codex-unleashed-safely:latest` | `codex --dangerously-bypass-approvals-and-sandbox` |

Each script accepts `--mount`, `--mount2`, `--workdir`, `--rebuild`, `--no-tty` flags and passes remaining
arguments through to the agent. `--mount2 HOST CONTAINER` uses Docker `--mount` (bind) instead
of `-v`, so host paths containing `:` (e.g. gvfs sftp mounts) work correctly.

## Pi Coding Agent Configuration (`.pi/`)

Located at the repository root, the `.pi/` directory configures the pi coding agent:

- **`settings.json`** — Default provider/model (`openai-codex/gpt-6-luna`), enabled models, compaction, and `packages` array for managed pi packages. `install` deploys this file to `~/.pi/agent/settings.json`.
- **`models.json`** — Provider overrides; keep the file shaped as `{"providers": {}}` because pi rejects an empty object. The context window cap lives in the extension below.
- **`mcp.json`** — Playwright and filtered `atlassian` MCP for Jira/Confluence tools plus exact `search`. Rovo search also covers connected third-party content and may consume up to 10 Rovo credits per call. GitHub uses `gh`; Bitbucket Cloud uses `bkt` from `avivsinai/bitbucket-cli`, directly through shell tools. The Pi wrapper derives `bkt` credentials from `BB_MCP_TOKEN` while retaining that token for Atlassian. No forge MCP fallback is available. Publish the updated base image, then run `pi-unleashed-safely --rebuild` before using migrated workflows. OpenCode is unchanged.
- Atlassian diagnostics with the current credential returned only `atlassianUserInfo`, `getAccessibleAtlassianResources`, `getContentFormatGuide`, and `search`, with no next cursor. Direct Jira search succeeded, but named issue/page reads remain unavailable upstream. The [flat-catalog endpoint](https://support.atlassian.com/atlassian-ai-gateway/docs/how-to-upgrade-from-atlassian-mcp-v1-to-atlassian-mcp-v2/) is documented correctly. Check the token's [required scopes](https://support.atlassian.com/atlassian-ai-gateway/docs/supported-tools/), especially `read:jira:agent-interface`, `search:jira:agent-interface`, `read:confluence:agent-interface`, and `search:confluence:agent-interface`, and organization MCP permissions. Missing scopes are not yet confirmed. After normal config deployment, `/reload` and reconnect Atlassian; verify search discovery and actual issue/page reads separately. Keep generic execution and forge tools blocked.
- **`extensions/`** — Custom pi extensions (todo tracking,
  build-plan mode, question asking, model-profile integration, modes switcher,
  context window cap). The cap clamps every model's context window to 272K so
  requests stay in the standard-context pricing tier; that is why a 1M model
  reports 272K in the footer and `/model`.
- **`agents/`** — Custom agent definitions (`code-reviewer`, `security-auditor`,
  `test-engineer`, `web-performance-auditor`, `worker`, `pr-feedback-analyzer`,
  `pr-feedback-reviewer`, `pr-feedback-worker`, `model-test-orchestrator`,
  `model-test-worker`).
- **`prompts/`** — Prompt templates (`pr-feedback`, `fix-lint`, `model-test`).
- **Subagents** use `@tintinweb/pi-subagents@0.26.3` and its native `Agent` tool.
  Call with `subagent_type`, `prompt`, `description`, and `run_in_background: false`
  for dependent workflows. Wait for each full result before the next step. If handed
  to the background, retrieve the completed result with `get_subagent_result` first.
  Agent definitions use `profile_model` for `custom/large` or `custom/medium`
  aliases instead of upstream `model` pins, `prompt_mode: append` for inherited
  context, and `exclude_extensions: build-plan-mode` to avoid child UI enforcement.
  Explicit `ext:` selectors restrict extension tools. Keep the MCP adapter selectors
  alongside native `mcp__<server>__*` selectors for each server an agent needs.
  Adapter calls also pass through native tool scope checks. Native selectors admit
  `codemode` and `tool_search` automatically; other tool restrictions stay unchanged.
  Only `model-test-orchestrator` sets `allowed_subagents`, to `model-test-worker`.
- **`modes/`** — Custom modes (brainstorm).
- **`AGENTS.md`** — Global agent context, synced to `~/.pi/agent/AGENTS.md`.

The PR feedback automation surface is now one command and three agents:
- `/pr-feedback [<PR-URL>]` — one-pass orchestration
- `pr-feedback-analyzer` — fetches PR state, CI, reviewer summary, and actionable items
- `pr-feedback-reviewer` — skeptical per-item triage
- `pr-feedback-worker` — executes only the decision produced by pr-feedback-reviewer, mandatory in-thread reply, optional commit
- **`TODO.md`** — Known issues (e.g., multiline copy/paste in pi).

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

## Development Workflow

To extend the profile:
1. Edit files in this repository.
2. Commit and push (the daily cron will pick up changes on target systems).
3. For immediate testing, run `sudo ./install` locally.
4. For pi agent changes, edit `.pi/` files (never modify `~/.pi/` on a live system directly).
5. For sandbox changes, modify the relevant `*-unleashed-safely.sh` wrapper or `code-sandbox/Dockerfile`.
6. For bashrc changes, edit fragments in `profile/bashrc.d/` (never edit `~/.bashrc` or `~/.bashrc_append` on a live system directly).

## Bashrc Modular Architecture

`.bashrc_append` is a thin loader that sources fragments from `bashrc.d/` via `BASH_SOURCE[0]`.
Fragments are deployed to `/usr/local/etc/bashrc.d/` by `install`.

| Fragment | Scope |
|----------|-------|
| `00-core.bash` | Prompt, completions, ble.sh, fzf, base aliases, PATH, bashrc reload |
| `10-tmux.bash` | `joined-tmux`, `jointmuxifier`, `tmux-new-coding`, `fix-tmux-ssh` |
| `20-git.bash` | Git aliases, `gch`, `gchjira`, `gtagpush`, `gom`, `gacp` |
| `30-ai.bash` | `genCommitMsg`, `gcoto`, agent sandbox aliases |
| `40-kube-and-ux.bash` | kubectl completion, `k`, `klogs_deploy` |

**Constraints**: Never edit fragments on a live system — edit `profile/bashrc.d/`, let install deploy.
PROMPT_COMMAND must stay idempotent. Guard optional tools with `command -v`/file checks.
Run `bash tests/bashrc-smoke.sh` to validate.

**CI checks** (`.github/workflows/scripts.yml`): `bash -n` → function-syntax → smoke → shellcheck → shfmt.
Run `bash tests/run-ci-checks.sh` before pushing bash changes.
When adding a new function, register it in Scenario 2 of `tests/bashrc-smoke.sh`.
Guard optional tools with `command -v`/file checks — smoke test must pass with no tools on PATH.

**Function syntax**: All bash functions must use the `function name {` keyword form, never the `name() {` POSIX form. Example: `function my_func { ... }` not `my_func() { ... }`.

---

**You will always be running in a sandboxed environment, do not assume that the filesystem is the same as the local machine.**
