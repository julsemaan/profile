FROM moby/buildkit:v0.20.2-rootless AS buildkit
FROM node:25-bookworm

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    clang-format \
    ncurses-term \
    python-is-python3 \
    python3 \
    python3-pip \
    python3-venv \
    shellcheck \
    tmux \
    vim \
    wl-clipboard \
    xauth \
    xclip \
    xsel \
 && rm -rf /var/lib/apt/lists/*

# Official release archives. SHA-256 pins match each release checksum manifest:
# https://github.com/cli/cli/releases/tag/v2.107.0
# https://github.com/avivsinai/bitbucket-cli/releases/tag/v0.42.8
RUN /bin/bash -euo pipefail -c '\
GH_VERSION="2.107.0"; BKT_VERSION="0.42.8"; \
ARCH="$(dpkg --print-architecture)"; \
case "$ARCH" in \
  amd64) BKT_ARCH="x86_64"; \
    GH_SHA256="3ff57ee1d323cf8ccb836f8fa4e59b9490aec0ebf596478e90f2ddd796bbb270"; \
    BKT_SHA256="0a13240a716e2ece10ffdbf842143fee2a7b9f978e7c8d4bb389e7e495b88361" ;; \
  arm64) BKT_ARCH="arm64"; \
    GH_SHA256="2aa49071b5cc4665ae6f3af7d513f874fa9a648daf0aa4107f0630444ffbca1f"; \
    BKT_SHA256="49a5ff37bd486d9035d0027c5d2d98565c3b50b44500240b20b8a5a4e70aef8c" ;; \
  *) echo "Unsupported architecture for gh/bkt: $ARCH" >&2; exit 1 ;; \
esac; \
mkdir -p /tmp/forge-cli; \
curl -fsSL "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_${ARCH}.tar.gz" -o /tmp/forge-cli/gh.tar.gz; \
curl -fsSL "https://github.com/avivsinai/bitbucket-cli/releases/download/v${BKT_VERSION}/bkt_${BKT_VERSION}_linux_${BKT_ARCH}.tar.gz" -o /tmp/forge-cli/bkt.tar.gz; \
printf "%s  %s\n" "$GH_SHA256" /tmp/forge-cli/gh.tar.gz "$BKT_SHA256" /tmp/forge-cli/bkt.tar.gz | sha256sum -c -; \
tar -C /tmp/forge-cli -xzf /tmp/forge-cli/gh.tar.gz "gh_${GH_VERSION}_linux_${ARCH}/bin/gh"; \
tar -C /tmp/forge-cli -xzf /tmp/forge-cli/bkt.tar.gz bkt; \
install -m 0755 "/tmp/forge-cli/gh_${GH_VERSION}_linux_${ARCH}/bin/gh" /usr/local/bin/gh; \
install -m 0755 /tmp/forge-cli/bkt /usr/local/bin/bkt; \
gh --version; bkt --version; \
gh pr create --help | grep -- --head >/dev/null; \
gh api --help | grep -- --paginate >/dev/null; \
bkt pr list --help | grep -- --limit >/dev/null; \
bkt pr comment --help | grep -- --parent >/dev/null; \
rm -rf /tmp/forge-cli \
'

RUN python3 -m venv /opt/platformio \
 && /opt/platformio/bin/pip install --no-cache-dir platformio \
 && ln -s /opt/platformio/bin/pio /usr/local/bin/pio \
 && ln -s /opt/platformio/bin/platformio /usr/local/bin/platformio

COPY profile/.gitignore /usr/local/etc/.gitignore
RUN git config --system core.excludesfile /usr/local/etc/.gitignore

# ponytail: shfmt not in Debian bookworm, pin to match CI
RUN /bin/bash -euo pipefail -c '\
SHFMT_VERSION="v3.10.0"; \
ARCH="$(dpkg --print-architecture)"; \
case "$ARCH" in \
  amd64) SHFMT_ARCH="linux_amd64" ;; \
  arm64) SHFMT_ARCH="linux_arm64" ;; \
  *) echo "Unsupported architecture for shfmt: $ARCH" >&2; exit 1 ;; \
esac; \
curl -fsSL "https://github.com/mvdan/sh/releases/download/${SHFMT_VERSION}/shfmt_${SHFMT_VERSION}_${SHFMT_ARCH}" -o /usr/local/bin/shfmt; \
chmod +x /usr/local/bin/shfmt \
'

RUN /bin/bash -euo pipefail -c '\
GO_VERSION="$(curl -fsSL https://go.dev/VERSION?m=text | head -n1)"; \
ARCH="$(dpkg --print-architecture)"; \
case "$ARCH" in \
  amd64|arm64) GO_ARCH="$ARCH" ;; \
  *) echo "Unsupported architecture for Go: $ARCH" >&2; exit 1 ;; \
esac; \
curl -fsSL "https://go.dev/dl/${GO_VERSION}.linux-${GO_ARCH}.tar.gz" -o /tmp/go.tgz; \
rm -rf /usr/local/go; \
tar -C /usr/local -xzf /tmp/go.tgz; \
rm /tmp/go.tgz; \
ln -sf /usr/local/go/bin/go /usr/local/bin/go; \
ln -sf /usr/local/go/bin/gofmt /usr/local/bin/gofmt \
'

# Headless Chromium for agent browser tooling (Playwright MCP). Browsers live
# outside $HOME because the sandbox mounts an ephemeral home directory, and the
# headless shell is skipped because MCP launches the Chrome for Testing build.
ARG PLAYWRIGHT_MCP_VERSION=0.0.84
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
RUN /bin/bash -euo pipefail -c '\
npm i -g "@playwright/mcp@${PLAYWRIGHT_MCP_VERSION}"; \
mkdir -p "$PLAYWRIGHT_BROWSERS_PATH"; \
chmod 777 "$PLAYWRIGHT_BROWSERS_PATH"; \
playwright-mcp install-browser --with-deps --no-shell chromium; \
rm -rf /var/lib/apt/lists/* \
'

RUN /bin/bash -euo pipefail -c '\
ARCH="$(dpkg --print-architecture)"; \
case "$ARCH" in \
  amd64) KUBE_ARCH="amd64"; HELM_ARCH="amd64"; RG_ARCH="x86_64-unknown-linux-musl" ;; \
  arm64) KUBE_ARCH="arm64"; HELM_ARCH="arm64"; RG_ARCH="aarch64-unknown-linux-gnu" ;; \
  *) echo "Unsupported architecture for kubectl/helm/rg: $ARCH" >&2; exit 1 ;; \
esac; \
KUBE_VERSION="$(curl -fsSL https://dl.k8s.io/release/stable.txt)"; \
curl -fsSL "https://dl.k8s.io/release/${KUBE_VERSION}/bin/linux/${KUBE_ARCH}/kubectl" -o /usr/local/bin/kubectl; \
chmod +x /usr/local/bin/kubectl; \
HELM_VERSION="$(curl -fsSL -o /dev/null -w "%{url_effective}" https://github.com/helm/helm/releases/latest | sed -n "s#.*/tag/##p")"; \
curl -fsSL "https://get.helm.sh/helm-${HELM_VERSION}-linux-${HELM_ARCH}.tar.gz" -o /tmp/helm.tgz; \
tar -C /tmp -xzf /tmp/helm.tgz; \
rm /tmp/helm.tgz; \
install -m 0755 "/tmp/linux-${HELM_ARCH}/helm" /usr/local/bin/helm; \
rm -rf "/tmp/linux-${HELM_ARCH}"; \
RG_VERSION="$(curl -fsSL -o /dev/null -w "%{url_effective}" https://github.com/BurntSushi/ripgrep/releases/latest | sed -n "s#.*/tag/##p")"; \
curl -fsSL "https://github.com/BurntSushi/ripgrep/releases/download/${RG_VERSION}/ripgrep-${RG_VERSION#v}-${RG_ARCH}.tar.gz" -o /tmp/rg.tgz; \
tar -C /tmp -xzf /tmp/rg.tgz; \
rm /tmp/rg.tgz; \
RG_DIR="/tmp/ripgrep-${RG_VERSION#v}-${RG_ARCH}"; \
install -m 0755 "${RG_DIR}/rg" /usr/local/bin/rg; \
rm -rf "${RG_DIR}" \
'

# mux15 installs into ${XDG_DATA_HOME}/mux15; keep it out of the ephemeral $HOME.
# Unpinned on purpose: each image build picks up the latest release.
RUN curl -LsSf https://raw.githubusercontent.com/julsemaan/mux15/main/install.sh \
  | XDG_DATA_HOME=/opt MUX15_BIN_DIR=/usr/local/bin sh \
 && mux15 version \
 && tmux_path="$(mux15 tmux-path | sed -n 's/^MUX15_TMUX=//p')" \
 && ln -sf "$tmux_path" /usr/local/bin/tmux \
 && tmux -V

COPY --from=buildkit /usr/bin/buildctl /usr/local/bin/buildctl

# ponytail: pin to match docker:dind-rootless major; bump together
RUN set -eux; \
  ARCH="$(dpkg --print-architecture)"; \
  case "$ARCH" in \
    amd64) DOCKER_ARCH="x86_64" ;; \
    arm64) DOCKER_ARCH="aarch64" ;; \
    *) echo "Unsupported arch for docker CLI: $ARCH" >&2; exit 1 ;; \
  esac; \
  DOCKER_VERSION="29.6.2"; \
  curl -fsSL "https://download.docker.com/linux/static/stable/${DOCKER_ARCH}/docker-${DOCKER_VERSION}.tgz" -o /tmp/docker.tgz; \
  tar --extract --file /tmp/docker.tgz --strip-components 1 --directory /usr/local/bin/ docker/docker; \
  rm /tmp/docker.tgz; \
  docker --version

ENV EDITOR=vim
