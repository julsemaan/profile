# code-sandbox-img

A development **base image** intended for installing coding agents and sandboxed developer tools on top of it.

## What this image includes

This image starts from `node:25-bookworm` and installs common tooling used by coding-agent workflows:

- Node.js (from base image)
- `curl`, `ca-certificates`, `clang-format`
- `gh` 2.107.0 from `cli/cli` and `bkt` 0.42.8 from `avivsinai/bitbucket-cli`, official release archives with pinned SHA-256 checksums for amd64 and arm64
- Python 3 + `python` alias + pip + venv (Debian Bookworm's default Python 3.11)
- PlatformIO Core (latest stable at build time, `pio` and `platformio` in `/opt/platformio` venv)
- `shellcheck` (Debian package)
- `shfmt` v3.10.0 (pinned binary, matches CI)
- Docker CLI 29.6.2, with amd64 and arm64 support
- `buildctl` v0.20.2, matching Pi's rootless BuildKit companion
- Vim, with `EDITOR=vim`
- Go (latest stable at build time)
- `kubectl` (latest stable at build time)
- Helm (latest stable at build time)
- `rg` / ripgrep (latest release at build time)
- [letee](https://github.com/julsemaan/letee) and `agent-status` (latest release at build time, installed under `/opt/letee`; rebuild the image to pick up newer releases). Its bundled tmux is also the default sandbox client, so Pi can query newer host tmux servers.
- Headless Chromium for agent browser tooling: `@playwright/mcp` (global `playwright-mcp`) with browsers in `/opt/ms-playwright`

Browsers live outside `$HOME` because agent sandboxes mount an ephemeral home directory. Run MCP browser servers with `--headless --no-sandbox --browser chromium`: `--browser` defaults to system Google Chrome, which this image does not install.

## Publishing

GitHub Actions builds and publishes `julsemaan/code-sandbox-img` when sandbox-related files change:

- **Push to `main`/`master`** — image is built and pushed to Docker Hub.
- **Version tag (`v*.*.*`)** — image is built and pushed to Docker Hub regardless of changed files.
- **Pull request** — image is built (but not pushed) for validation.
- **Manual dispatch** — always available via `workflow_dispatch`.

The workflow only triggers on changes to:
- `code-sandbox/`
- `.github/workflows/docker.yml`

Required repository secrets:

- `DOCKERHUB_USERNAME`
- `DOCKERHUB_TOKEN`

Publish the updated base image before deploying the Pi wrapper that inherits these tools. Then run `pi-unleashed-safely --rebuild` once to pull and consume it. The wrapper still installs Pi and its npm packages, so `--rebuild` updates them and `PI_NPM_PACKAGE` overrides remain supported.

## Pi forge authentication and rollout

Pi uses `gh` for GitHub and `bkt` for Bitbucket. Jira and Confluence retain filtered Atlassian MCP access. OpenCode configuration is unchanged.

GitHub's MCP-only on-demand local secret scanning has no plain `gh` equivalent. The Atlassian allowlist excludes cross-product semantic search, but retains Jira JQL and Confluence CQL search. It limits callable tools, not the credential's underlying permissions.

- GitHub requires `GH_TOKEN` or `GITHUB_TOKEN`, in that order. No host CLI config mount or interactive login is required. `GH_MCP_TOKEN` is not a `gh` credential variable.
- The Pi wrapper accepts optional `BB_MCP_TOKEN`, base64-encoded `username:token`. It derives `BKT_USERNAME`, `BKT_TOKEN`, `BKT_HOST=https://bitbucket.org`, and `BKT_AUTH_METHOD=basic` once. Passwords may contain colons. The original value remains available to Atlassian MCP. Invalid base64, empty components, and decoded control bytes fail without printing the value. Unset credentials do not prevent unrelated Pi work.
- Bitbucket Cloud must accept the underlying Basic credential. User API tokens require the account identity accepted by Cloud and scopes for the requested repositories, pull requests, and CI reads. Write operations need corresponding write scopes. Atlassian MCP authentication alone does not prove Cloud access.

After merge, wait for the base-image workflow to publish `julsemaan/code-sandbox-img:latest`. Then deploy the profile and run `pi-unleashed-safely --rebuild`. Existing Pi images do not acquire `bkt` automatically. If a forge command is missing, stop and rebuild after publication, never fall back to forge MCP.

Inside the rebuilt Pi sandbox, check `gh --version` and `bkt --version`, then verify authentication with read-only requests:

```bash
gh api user --jq .login
bkt api /user
# With the intended repository's scope, also check its open PRs:
bkt pr list --workspace WORKSPACE --repo REPOSITORY --state OPEN --limit 0 --json
```

A failed request must be investigated as an authentication, scope, or API failure, not treated as an empty list. Confirm Jira and Confluence read access separately through Atlassian MCP. Do not test PR creation or comment writes outside explicitly authorized disposable PRs.

## Example usage

Use this image as the base in your own Dockerfile, then install the coding agent you want to run:

```Dockerfile
FROM julsemaan/code-sandbox-img:latest

RUN npm i -g @openai/codex

ENTRYPOINT ["codex", "--dangerously-bypass-approvals-and-sandbox"]
```

Herdr compatibility:

- Forward `HERDR_ENV`, `HERDR_SOCKET_PATH`, `HERDR_PANE_ID`, `HERDR_TAB_ID`, `HERDR_WORKSPACE_ID` into container when present.
- Bind-mount `HERDR_SOCKET_PATH` parent dir into same path inside container so Unix socket remains reachable without path rewrite.

Reference implementations:

- [`codex-unleashed-safely.sh`](https://github.com/julsemaan/profile/blob/master/profile/codex-unleashed-safely.sh)
- [`pi-unleashed-safely.sh`](https://github.com/julsemaan/profile/blob/master/profile/pi-unleashed-safely.sh)
- [`opencode-unleashed-safely.sh`](https://github.com/julsemaan/profile/blob/master/profile/opencode-unleashed-safely.sh)
