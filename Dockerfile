# Codeflare Container - Multi-session terminal server with rclone sync
# Uses node-pty for PTY management and rclone for R2 storage sync

# ---- Stage 1: Builder (compile native addons + TypeScript) ----
# Use the digest-verified Google mirror of Docker Hub. Public ECR throttled
# both pinned Node bases on shared GitHub Actions runners (HTTP 429).
FROM mirror.gcr.io/library/node:26-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS builder

RUN apt-get update && apt-get install -y --no-install-recommends make gcc g++ python3 && rm -rf /var/lib/apt/lists/*

COPY host/package.json host/package-lock.json /app/host/
WORKDIR /app/host
# Install all deps (including devDependencies for TypeScript compilation)
RUN npm ci
# Copy TypeScript source and config, then compile
COPY host/tsconfig.json /app/host/
COPY host/src/ /app/host/src/
RUN npm run build
# Remove development dependencies and foreign native prebuilds before runtime COPY.
COPY scripts/ci/prune-npm-platform-artifacts.mjs /tmp/prune-npm-platform-artifacts.mjs
RUN npm prune --omit=dev && \
    node /tmp/prune-npm-platform-artifacts.mjs node_modules

# Stock pi-web uses Codeflare's selected Pi SDK, not a second runtime.
ARG CODEFLARE_CODING_AGENTS=claude-code,codex,copilot,antigravity,opencode,pi
COPY scripts/ci/coding-agent-selection-core.mjs scripts/ci/coding-agent-selection.mjs /tmp/
COPY image/pi-web/package.json image/pi-web/package-lock.json image/pi-web/prepare-client.mjs image/pi-web/static-client.mjs /opt/codeflare/pi-web/
COPY image/pi-web/codeflare-chrome/browser/footer.css /opt/codeflare/pi-web/codeflare-chrome/browser/
RUN if node /tmp/coding-agent-selection.mjs has "$CODEFLARE_CODING_AGENTS" pi; then \
      cd /opt/codeflare/pi-web && npm ci --omit=dev --omit=peer --no-audit --no-fund && \
      node prepare-client.mjs && node static-client.mjs && \
      node /tmp/prune-npm-platform-artifacts.mjs node_modules; \
    fi

# ---- Pinned rclone with verified per-side bisync bookkeeping ----
FROM mirror.gcr.io/library/node:26-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS rclone-builder
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl python3 && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL https://go.dev/dl/go1.27.5.linux-amd64.tar.gz -o /tmp/go.tar.gz \
    && echo "174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91  /tmp/go.tar.gz" | sha256sum -c - \
    && tar -C /usr/local -xzf /tmp/go.tar.gz && rm /tmp/go.tar.gz
ENV PATH="/usr/local/go/bin:${PATH}" CGO_ENABLED=0 GOTOOLCHAIN=local
WORKDIR /src/rclone
RUN curl -fsSL https://codeload.github.com/rclone/rclone/tar.gz/refs/tags/v1.76.1 -o /tmp/rclone.tar.gz \
    && echo "5fc4291ed3323bf39ea073b030b02afecf0b016d9e465b66d59f03781877cdaf  /tmp/rclone.tar.gz" | sha256sum -c - \
    && tar --strip-components=1 -xzf /tmp/rclone.tar.gz && rm /tmp/rclone.tar.gz \
    && go mod edit -require=google.golang.org/grpc@v1.86.0 -require=github.com/klauspost/compress@v1.21.0 -require=golang.org/x/net@v0.65.0 \
    && go mod tidy
COPY scripts/patch-rclone-bisync.py /tmp/patch-rclone-bisync.py
COPY scripts/prepare-rclone-s3-fixture.py /tmp/prepare-rclone-s3-fixture.py
COPY scripts/ci/rclone-bookkeeping_test.go /tmp/rclone-bookkeeping_test.go
COPY scripts/ci/rclone-hermes-empty_test.go /tmp/rclone-hermes-empty_test.go
# Only the CI server binary receives S3-compatible lexical pagination.
# Restore upstream server code before building the shipped client.
RUN mkdir -p /out \
    && python3 /tmp/prepare-rclone-s3-fixture.py prepare /src/rclone 1.76.1 /tmp/rclone-pager.go \
    && go build -trimpath -o /out/rclone-unpatched . \
    && python3 /tmp/prepare-rclone-s3-fixture.py restore /src/rclone 1.76.1 /tmp/rclone-pager.go \
    && python3 /tmp/patch-rclone-bisync.py /src/rclone 1.76.1 \
    && cp /tmp/rclone-bookkeeping_test.go cmd/bisync/codeflare_bookkeeping_test.go \
    && cp /tmp/rclone-hermes-empty_test.go backend/s3/codeflare_hermes_empty_test.go \
    && gofmt -w cmd/bisync/codeflare_bookkeeping_test.go backend/s3/codeflare_hermes_empty_test.go \
    && go test ./cmd/bisync ./backend/s3 -run '^TestCodeflare' -count=1 \
    && go build -trimpath -ldflags '-s -w -X github.com/rclone/rclone/fs.Version=v1.76.1-codeflare-bisync1' -o /out/rclone . \
    && for binary in /out/rclone-unpatched /out/rclone; do \
         go version -m "$binary" | grep -E 'dep[[:space:]]+golang.org/x/net[[:space:]]+v0\.65\.0([[:space:]]|$)' || exit 1; \
       done

# ---- Same gh release with the fixed HTML parser dependency (CVE-2026-78661) ----
FROM rclone-builder AS gh-builder
WORKDIR /src/gh
RUN curl -fsSL "https://codeload.github.com/cli/cli/tar.gz/2f28d66fec4786d7e0fe6e549407932b73435b81" -o /tmp/gh-src.tar.gz && \
    echo "9acde209b1dbde4d69fd249c58443906e02f45ac116a405ba61ff53e43774433  /tmp/gh-src.tar.gz" | sha256sum -c - && \
    tar --strip-components=1 -xzf /tmp/gh-src.tar.gz && rm /tmp/gh-src.tar.gz && \
    go mod edit -require=golang.org/x/net@v0.65.0 && go mod tidy && \
    GH_VERSION=2.108.0-codeflare-xnet1 SOURCE_DATE_EPOCH=1797453297 GO_LDFLAGS="-s -w" go run script/build.go bin/gh && \
    cp bin/gh /out/gh && \
    go version -m /out/gh | grep -E '^/out/gh: go1\.27\.5$' && \
    go version -m /out/gh | grep -E 'dep[[:space:]]+golang.org/x/net[[:space:]]+v0\.65\.0([[:space:]]|$)' && \
    /out/gh --version

# ---- Unchanged lazygit release rebuilt with the pinned, fixed Go toolchain ----
FROM rclone-builder AS lazygit-builder
WORKDIR /src/lazygit
RUN LAZYGIT_VERSION="0.69.0" && \
    LAZYGIT_COMMIT="2edbc5edcdf0fe93cdb046454191a621ed71dcbb" && \
    LAZYGIT_SHA256="1d0764c58cc03d1a4ee90df143080728d5a9eb32f393fc5b52ff6ca14ee0bf1f" && \
    curl -fsSL "https://codeload.github.com/jesseduffield/lazygit/tar.gz/${LAZYGIT_COMMIT}" -o /tmp/lazygit-src.tar.gz && \
    echo "${LAZYGIT_SHA256}  /tmp/lazygit-src.tar.gz" | sha256sum -c - && \
    tar --strip-components=1 -xzf /tmp/lazygit-src.tar.gz && rm /tmp/lazygit-src.tar.gz && \
    go build -mod=vendor -trimpath \
      -ldflags "-s -w -X main.version=${LAZYGIT_VERSION} -X main.commit=${LAZYGIT_COMMIT} -X main.buildSource=codeflare" \
      -o /out/lazygit . && \
    go version -m /out/lazygit | grep -E '^/out/lazygit: go1\.27\.5$' && \
    /out/lazygit --version

# ---- Offline local lint tools: use the CI actionlint version with our patched Go ----
FROM rclone-builder AS local-linters
WORKDIR /src/local-linters
COPY .github/workflow-tool-pins.json .github/workflow-tool-pins.json
COPY scripts/ci/workflow-tool-pins.mjs scripts/ci/workflow-tool-pins.mjs
RUN version=$(node scripts/ci/workflow-tool-pins.mjs get actionlint version) && \
    GOBIN=/out go install -trimpath -ldflags='-s -w' "github.com/rhysd/actionlint/cmd/actionlint@v${version}" && \
    /out/actionlint -version 2>&1 | grep -F "$version"
RUN curl -fsSL --retry 3 https://github.com/koalaman/shellcheck/releases/download/v0.12.0/shellcheck-v0.12.0.linux.x86_64.tar.xz -o /tmp/shellcheck.tar.xz && \
    echo "28827970d4166f58329182a0593f506ea54b40e34f18414ff43392baff9dc754  /tmp/shellcheck.tar.xz" | sha256sum -c - && \
    python3 -m tarfile -e /tmp/shellcheck.tar.xz /tmp && \
    install -m 0755 /tmp/shellcheck-v0.12.0/shellcheck /out/shellcheck && \
    /out/shellcheck --version | grep -F 'version: 0.12.0'

# ---- Image-owned Impeccable engine with configured question idle grace ----
FROM mirror.gcr.io/library/node:26-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS impeccable-builder
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl xz-utils build-essential pkg-config libssl-dev python3 && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL https://static.rust-lang.org/dist/2026-12-24/rust-1.101.0-x86_64-unknown-linux-gnu.tar.xz -o /tmp/rust.tar.xz \
    && echo "1ca5a637c974ee38f38baf6d2bc697d87dc9c221579982d00b44a179f67a8858  /tmp/rust.tar.xz" | sha256sum -c - \
    && tar -xJf /tmp/rust.tar.xz -C /tmp \
    && /tmp/rust-1.101.0-x86_64-unknown-linux-gnu/install.sh --prefix=/usr/local --components=rustc,cargo,rust-std-x86_64-unknown-linux-gnu --disable-ldconfig \
    && rm -rf /tmp/rust.tar.xz /tmp/rust-1.101.0-x86_64-unknown-linux-gnu
COPY image/impeccable-engine-4.10.0.json image/impeccable-engine.json image/impeccable-engine-4.8.2.json image/impeccable-engine-4.8.0.json image/impeccable-engine-4.7.0.json image/impeccable-engine-4.6.0.json image/impeccable-engine-4.5.0.json image/impeccable-engine-4.4.0.json image/impeccable-engine-legacy.json /tmp/
COPY scripts/patch-impeccable-engine.py scripts/ci/impeccable-engine.py /tmp/
WORKDIR /src/impeccable
RUN <<'IMPECCABLE'
set -eu
export CARGO_TARGET_DIR=/tmp/impeccable-target
for PIN in /tmp/impeccable-engine-legacy.json /tmp/impeccable-engine-4.4.0.json /tmp/impeccable-engine-4.5.0.json /tmp/impeccable-engine-4.6.0.json /tmp/impeccable-engine-4.7.0.json /tmp/impeccable-engine-4.8.0.json /tmp/impeccable-engine-4.8.2.json /tmp/impeccable-engine.json /tmp/impeccable-engine-4.10.0.json; do
  node -e 'const p=require(process.argv[1]); if(!["0.1.5","0.1.10","0.1.11","0.1.15","0.1.16","0.1.18","0.1.21","0.1.24","0.1.27"].includes(p.version) || !/^[a-f0-9]{40}$/.test(p.commit) || !/^[a-f0-9]{64}$/.test(p.sha256) || (p.version === "0.1.21" && (p.commit !== "fe45455d36ed14c85ece25c9b868344e55713352" || p.sha256 !== "36ebd8da4a2c6117202c9816634a05de6bcc3a55e6bba84d49e247bb7f06892b")) || (p.version === "0.1.24" && (p.commit !== "6418f185eeceddda2cdb6ea93c5c58c7f319416e" || p.sha256 !== "8d3ee6b14fb5f19224825893b88288166ed732b378347098b8edcd818c6d6c2b")) || (p.version === "0.1.27" && (p.commit !== "b49177d32788f2dc585c42831d845dacf1ebed2c" || p.sha256 !== "518c9f7e69ca32d80221b3cd7e1a5f5755762e5e6d748137da101454caac0f44"))) throw new Error("Invalid Impeccable engine pin")' "$PIN"
  VERSION=$(node -p 'require(process.argv[1]).version' "$PIN")
  COMMIT=$(node -p 'require(process.argv[1]).commit' "$PIN")
  SHA256=$(node -p 'require(process.argv[1]).sha256' "$PIN")
  mkdir -p "/src/impeccable/$VERSION"
  cd "/src/impeccable/$VERSION"
  curl -fsSL "https://codeload.github.com/pbakaus/impeccable/tar.gz/$COMMIT" -o /tmp/impeccable.tar.gz
  echo "$SHA256  /tmp/impeccable.tar.gz" | sha256sum -c -
  tar --strip-components=1 -xzf /tmp/impeccable.tar.gz
  rm /tmp/impeccable.tar.gz
  python3 -c 'import sys,tomllib; actual=tomllib.load(open("Cargo.toml", "rb"))["workspace"]["package"]["version"]; sys.exit(0 if actual == sys.argv[1] else "Impeccable source version differs from image pin")' "$VERSION"
  cargo build --locked --release -p impeccable
  python3 /tmp/impeccable-engine.py "$CARGO_TARGET_DIR/release/impeccable" --expect-idle-bug "--engine-version=$VERSION"
  python3 /tmp/patch-impeccable-engine.py "/src/impeccable/$VERSION"
  cargo build --locked --release -p impeccable
  python3 /tmp/impeccable-engine.py "$CARGO_TARGET_DIR/release/impeccable" "--engine-version=$VERSION"
  mkdir -p "/out/$VERSION"
  cp "$CARGO_TARGET_DIR/release/impeccable" "/out/$VERSION/impeccable"
  cp LICENSE "/out/$VERSION/LICENSE"
  if [ -f NOTICE.md ]; then cp NOTICE.md "/out/$VERSION/NOTICE.md"; fi
done
IMPECCABLE

# ---- Extension dependency installation honors its exact Node 22 engine ----
FROM mirror.gcr.io/library/node:22.21.1-bookworm-slim@sha256:25b3eb23a00590b7499f2a2ce939322727fcce1b15fdd69754fcd09536a3ae2c AS openvscode-agent-sidebar-dependencies
WORKDIR /app/openvscode/agent-sidebar
COPY openvscode/agent-sidebar/package.json openvscode/agent-sidebar/package-lock.json ./
RUN node -e 'require("node:assert/strict").equal(process.versions.node, "22.21.1")' && npm ci

# ---- Node 26 compiler host; emitted extensions still target Node 22 ----
# Only build tools cross this boundary. No node_modules ship with the extension.
FROM mirror.gcr.io/library/node:26.15.0-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS openvscode-agent-sidebar-builder
WORKDIR /app/openvscode/agent-sidebar
COPY --from=openvscode-agent-sidebar-dependencies /app/openvscode/agent-sidebar/ ./
COPY openvscode/agent-sidebar/tsconfig.json openvscode/agent-sidebar/esbuild.mjs openvscode/agent-sidebar/official-claude.json openvscode/agent-sidebar/welcome-package.json ./
COPY openvscode/extension-persistence-policy.json ../extension-persistence-policy.json
COPY openvscode/claude/managed-settings.mjs openvscode/claude/managed-settings.d.mts ../claude/
COPY openvscode/agent-sidebar/src/ ./src/
RUN node -e 'require("node:assert/strict").equal(process.versions.node, "26.15.0", "Browser IDE artifact tooling requires Node 26.15.0")' && \
    npm run typecheck && NODE_ENV=production npm run build

RUN mkdir -p /out/extension /out/welcome/dist && \
    cp package.json /out/extension/package.json && \
    cp -a dist /out/extension/dist && \
    rm /out/extension/dist/welcome-extension.cjs && \
    cp welcome-package.json /out/welcome/package.json && \
    cp dist/welcome-extension.cjs /out/welcome/dist/welcome-extension.cjs
COPY openvscode/agent-sidebar/media/ /out/extension/media/
COPY openvscode/agent-sidebar/media/ /out/welcome/media/

# ---- Official Claude Code Open VSX extension ----
# Owner-accepted license risk: install Anthropic's pinned linux-x64 extension
# without patching its files. The nested voice VSIX installs a separate desktop
# companion. Exclude only that installer; any other staged VSIX fails the build.
FROM mirror.gcr.io/library/node:26.15.0-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS openvscode-official-claude-extension

ARG CODEFLARE_CODING_AGENTS=claude-code,codex,copilot,antigravity,opencode,pi
COPY scripts/ci/coding-agent-selection-core.mjs scripts/ci/coding-agent-selection.mjs /tmp/
COPY openvscode/agent-sidebar/official-claude.json /tmp/official-claude.json
RUN selection="$(node /tmp/coding-agent-selection.mjs resolve "$CODEFLARE_CODING_AGENTS")" && \
    if ! node /tmp/coding-agent-selection.mjs has "$selection" claude-code; then mkdir /out && exit 0; fi && \
    apt-get update && apt-get install -y --no-install-recommends ca-certificates curl unzip && rm -rf /var/lib/apt/lists/* && \
    node -e 'require("node:assert/strict").equal(process.versions.node, "26.15.0", "Browser IDE artifact tooling requires Node 26.15.0")' && \
    CLAUDE_VSCODE_NAMESPACE="$(node -p 'require("/tmp/official-claude.json").namespace')" && \
    CLAUDE_VSCODE_NAME="$(node -p 'require("/tmp/official-claude.json").name')" && \
    CLAUDE_VSCODE_VERSION="$(node -p 'require("/tmp/official-claude.json").version')" && \
    CLAUDE_VSCODE_PLATFORM="$(node -p 'require("/tmp/official-claude.json").targetPlatform')" && \
    CLAUDE_VSCODE_SHA256="$(node -p 'require("/tmp/official-claude.json").sha256')" && \
    export CLAUDE_VSCODE_VERSION && \
    curl -fsSL --retry 3 --retry-delay 5 --connect-timeout 30 --max-time 600 \
      "https://open-vsx.org/api/${CLAUDE_VSCODE_NAMESPACE}/${CLAUDE_VSCODE_NAME}/${CLAUDE_VSCODE_PLATFORM}/${CLAUDE_VSCODE_VERSION}/file/${CLAUDE_VSCODE_NAMESPACE}.${CLAUDE_VSCODE_NAME}-${CLAUDE_VSCODE_VERSION}@${CLAUDE_VSCODE_PLATFORM}.vsix" \
      -o /tmp/anthropic.claude-code.vsix && \
    echo "${CLAUDE_VSCODE_SHA256}  /tmp/anthropic.claude-code.vsix" | sha256sum -c - && \
    mkdir -p /tmp/anthropic-claude && \
    unzip -q /tmp/anthropic.claude-code.vsix 'extension/*' \
      -x 'extension/resources/claude-code-voice.vsix' -d /tmp/anthropic-claude && \
    mv /tmp/anthropic-claude/extension /out && \
    node -e 'const pin=require("/tmp/official-claude.json"),p=require("/out/package.json"); if(p.name!==pin.name||p.publisher!==pin.namespace||p.version!==pin.version||p.main!==pin.main||p.engines?.vscode!==pin.vscodeEngine) process.exit(1)' && \
    test -x /out/resources/native-binary/claude && \
    test -z "$(find /out -type l -print -quit)" && \
    test -z "$(find /out -iname '*.vsix' -print -quit)" && \
    DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
      /out/resources/native-binary/claude --version | grep -F "${CLAUDE_VSCODE_VERSION}" && \
    rm -rf /tmp/anthropic.claude-code.vsix /tmp/anthropic-claude && \
    find /out -type d -exec chmod 0555 {} + && \
    find /out -type f -perm /111 -exec chmod 0555 {} + && \
    find /out -type f ! -perm /111 -exec chmod 0444 {} +

# ---- Assemble immutable agent inventories once, before the runtime image ----
FROM mirror.gcr.io/library/node:26.15.0-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS openvscode-agent-inventories

COPY --from=openvscode-agent-sidebar-builder /out/extension /tmp/codeflare-sidebar-extension
COPY --from=openvscode-official-claude-extension /out /tmp/official-claude-extension
RUN /usr/local/bin/node -e 'require("node:assert/strict").equal(process.versions.node, "26.15.0", "Browser IDE artifact tooling requires Node 26.15.0")' && \
    /usr/local/bin/node --input-type=module -e \
      'import { existsSync } from "node:fs"; const { stageSidebarExtension } = await import("file:///tmp/codeflare-sidebar-extension/dist/package-extension.mjs"); const claude = "/tmp/official-claude-extension"; await stageSidebarExtension({ sourceDirectory: "/tmp/codeflare-sidebar-extension", claudeSourceDirectory: existsSync(claude + "/package.json") ? claude : undefined, rootDirectory: "/out/openvscode" });' && \
    rm -rf /tmp/codeflare-sidebar-extension /tmp/official-claude-extension && \
    test -f /out/openvscode/extensions/pi/codeflare-agent-sidebar/dist/extension.cjs && \
    test -z "$(find /out/openvscode/extensions/none -mindepth 1 -print -quit)" && \
    test -z "$(find /out/openvscode -iname '*.vsix' -print -quit)" && \
    rm -rf /out/openvscode/extensions/claude

# ---- Stage 2: Runtime ----
FROM mirror.gcr.io/library/node:26-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f

# Suppress npm update nag; configure Claude Code for non-interactive container use
ENV NPM_CONFIG_UPDATE_NOTIFIER=false
ENV IS_SANDBOX=1
ENV DISABLE_INSTALLATION_CHECKS=1
ENV DISABLE_AUTOUPDATER=1
ENV NODE_COMPILE_CACHE=/root/.cache/node-compile-cache

# Upgrade base packages + install runtime packages (single apt-get update layer).
# Disable download retries only while bootstrapping the CVE-2026-109518-fixed APT.
RUN apt-get -o Acquire::Retries=0 update && apt-get -o Acquire::Retries=0 upgrade -y \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' apt)" ge '2.6.2' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libapt-pkg6.0)" ge '2.6.2' \
    && apt-get install -y --no-install-recommends \
    # System essentials
    ca-certificates \
    bash \
    # ECC continuous learning v2.1 observe hooks and common `python` CLI alias
    python3 \
    python-is-python3 \
    # graphify (uv tool install) needs venv module for isolated tool envs
    python3-venv \
    # Offline image creation and conversion (Debian-maintained runtime packages)
    python3-pip \
    python3-pil \
    librsvg2-bin \
    imagemagick \
    fonts-dejavu-core \
    # Version control
    git \
    # Editors
    nano \
    neovim \
    ncurses-bin \
    ncurses-base \
    ncurses-term \
    # Network tools
    curl \
    openssh-client \
    # Require Debian's fixed compression, regex, media and event builds before publication.
    libbrotli1 \
    libzstd1 \
    libpcre2-8-0 \
    libexpat1 \
    libde265-0 \
    libheif1 \
    libtiff6 \
    libevent-core-2.1-7 \
    # Process utilities
    procps \
    util-linux \
    # Utilities
    jq \
    ripgrep \
    fd-find \
    tree \
    htop \
    tmux \
    fzf \
    # Yazi preview dependencies
    file \
    bat \
    unzip \
    # Sandbox for OpenAI Codex
    bubblewrap \
    slirp4netns \
    iptables \
    # REQ-SEC-011: require fixed Debian security builds and invalidate stale apt layers.
    # CVE-2026-87766: require the Bookworm security backport for the sandbox.
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' bubblewrap)" ge '0.12.0-1~deb12u1' \
    # CVE-2026-150246: Debian Bookworm shadow utilities (DLA-4990-1).
    && for pkg in login passwd; do \
         dpkg --compare-versions "$(dpkg-query -W -f='${Version}' "$pkg")" ge '1:4.13.1+dfsg1-0+deb12u1' || exit 1; \
       done \
    # CVE-2026-53613: Bookworm security's fixed util-linux binaries (DLA-4976-1).
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' bsdutils)" ge '1:2.38.1-5+deb12u4' \
    && for pkg in libblkid1 libmount1 libsmartcols1 libuuid1 mount util-linux util-linux-extra; do \
         dpkg --compare-versions "$(dpkg-query -W -f='${Version}' "$pkg")" ge '2.38.1-5+deb12u4' || exit 1; \
       done \
    # CVE-2025-6020: check all four installed binary packages from Debian's PAM source package.
    && for pkg in libpam-modules libpam-modules-bin libpam-runtime libpam0g; do \
         dpkg --compare-versions "$(dpkg-query -W -f='${Version}' "$pkg")" ge '1.5.2-6+deb12u3' || exit 1; \
       done \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' librsvg2-2)" ge '2.54.7+dfsg-1~deb12u2' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' librsvg2-bin)" ge '2.54.7+dfsg-1~deb12u2' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libbrotli1)" ge '1.0.9-2+deb12u1' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libzstd1)" ge '1.5.4+dfsg2-5+deb12u1' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libpcre2-8-0)" ge '10.42-1+deb12u2' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libexpat1)" ge '2.5.0-1+deb12u5' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libssh2-1)" ge '1.10.0-3+deb12u1' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libgit2-1.5)" ge '1.5.1+ds-1+deb12u2' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libde265-0)" ge '1.0.11-1+deb12u3' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libheif1)" ge '1.15.1-1+deb12u2' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libtiff6)" ge '4.5.0-6+deb12u5' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libevent-core-2.1-7)" ge '2.1.12-stable-8+deb12u1' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' imagemagick)" ge '8:6.9.11.60+dfsg-1.6+deb12u17' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' imagemagick-6-common)" ge '8:6.9.11.60+dfsg-1.6+deb12u17' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' imagemagick-6.q16)" ge '8:6.9.11.60+dfsg-1.6+deb12u17' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libmagickcore-6.q16-6)" ge '8:6.9.11.60+dfsg-1.6+deb12u17' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libmagickwand-6.q16-6)" ge '8:6.9.11.60+dfsg-1.6+deb12u17' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libssl3)" ge '3.0.22-1~deb12u2' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' openssl)" ge '3.0.22-1~deb12u2' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libperl5.36)" ge '5.36.0-7+deb12u4' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' perl)" ge '5.36.0-7+deb12u4' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' perl-base)" ge '5.36.0-7+deb12u4' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' perl-modules-5.36)" ge '5.36.0-7+deb12u4' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libpython3.11-minimal)" ge '3.11.2-6+deb12u9' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libpython3.11-stdlib)" ge '3.11.2-6+deb12u9' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' python3.11)" ge '3.11.2-6+deb12u9' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' python3.11-minimal)" ge '3.11.2-6+deb12u9' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' python3.11-venv)" ge '3.11.2-6+deb12u9' \
    && rm -rf /var/lib/apt/lists/* \
    # Symlinks for Debian-renamed binaries
    && ln -s "$(which fdfind)" /usr/local/bin/fd \
    && ln -s "$(which batcat)" /usr/local/bin/bat \
    # Symlink vim → neovim so both `vim` and `nvim` commands work
    && ln -s "$(which nvim)" /usr/local/bin/vim \
    # Remove yarn shipped by Node base image (unused, 5MB)
    && rm -rf /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg

# APT_HTTPS_SOURCES: runtime installs use approved HTTPS egress, not direct HTTP.
# CA certificates are installed above; retain signature and TLS verification.
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources

# Install coder/code-server as the Browser IDE runtime. It runs per session
# behind the authenticated /api/vscode/:sid/ proxy, lazy-started on loopback by
# entrypoint.sh (REQ-IDE-001, AD119). The retained `openvscode` source and
# inventory names below are private migration identifiers, not runtime binaries.
#
# The release archive, code-server commit, embedded Code package version, and
# immutable upstream VS Code gitlink are all pinned. The artifact embeds the
# code-server commit in package.json and product.json; the build verifies both
# plus the real lib/vscode package version. Shadow Pins derives the gitlink from
# the immutable release tag and owns the provenance and bundled dependency pins below.
# The pinned code-server archive supplies js-yaml 5.5.0 in its upstream 5.x
# range; do not downgrade it with the former 4.x overlay. Retain the independent
# tar and pacote overlays pending their separate runtime verification.
# Replace the IDE's tar and both code-server and embedded Code copies of ws.
# npm's tar is pinned separately because its consumers use the 7.x stream API.
# The Node image's bundled npm also carries pacote
# 21.5.0 affected by CVE-2026-9496; an integrity-pinned 21.5.2 artifact replaces
# that runtime copy. code-server's basic-ftp 6.2.3 is replaced with 6.2.5 for
# GHSA-5pm8-86m8-9m6r, preserving its CommonJS API for the get-uri consumer.
# follow-redirects 1.16.2 fixes CVE-2026-111755/111756/116689 in its upstream 1.x API.
# Drop each overlay after its upstream artifact contains at least the pinned
# fixed version.
RUN CODE_SERVER_VERSION="4.151.0" && \
    CODE_SERVER_SHA256="91df6a8166151ff511b353a9e6b55eb07ac510c72f22d1ec2b6283e97a3bdd1a" && \
    CODE_SERVER_COMMIT="65ea9ef6762a592e3cf1bf0d5ca810d8d86b86f4" && \
    CODE_SERVER_CODE_VERSION="1.151.0" && \
    CODE_SERVER_VSCODE_COMMIT="b0a88f1ae0e77a6c2f8c67a67ff4f514ab307a97" && \
    CODE_SERVER_JS_YAML_VERSION="5.5.0" && \
    CODE_SERVER_IDE_TAR_VERSION="7.5.24" && \
    NODE_TAR_VERSION="7.5.24" && \
    NODE_TAR_SHA512="b68fcec6e0a4e4379538d7238ce0d3eda7a846ae4d20f3e57cf734b4d30bfb02e59dfeaee41709cfded4ba4bf7a53de3ce8ae416151ebf296402206bf99995db" && \
    IDE_TAR_OVERLAY_VERSION="8.2.3" && \
    IDE_TAR_OVERLAY_SHA512="c1ef8a97d09ec16ed429f5b2b9c6c6d11693335f6902ba3257b9dbd7efe75b7f6bbf4e2b8f745ed3c20076c4800b11836d02d66f04c3b93a164f49d65491c179" && \
    CODE_SERVER_WS_VERSION="8.23.4" && \
    CODE_SERVER_WS_SHA512="7c2bc15bde74b023d0771b7d867c4cbc135f12ea155feca85f8ec07c557596b3641f65156b9d5e93d338e0c6cd62a27cc8be9a901dc935dcd26068de0efdc333" && \
    BRACE_EXPANSION_VERSION="5.1.6" && \
    BRACE_EXPANSION_SHA512="e6510543e974c9cc329d191cedff429f2df63dedad981bc4d86eeab655d1f9b168dbbd23f4dd2fe69503b89403cdbcc53f05631048a3b3bd0531e027bf86ec4b" && \
    UNDICI_NPM_VERSION="6.29.2" && \
    UNDICI_NPM_SHA512="0be5268f28485fa93d32daf756dc683d4e859b1578e0c4845ffcbf4d2246ebb3a400061dac253205ff55f561867a38a72a6ff1def8fd098093985e4d57472adb" && \
    UNDICI_IDE_VERSION="7.30.5" && \
    UNDICI_IDE_SHA512="8b743bcf2a95faa3b0552594b482ebd265d342dd2851ebc5a1b6f208a890d8c64a818b9f6de978f91b5d4dc7ef16df3d83490868b913cee62c35936b50d9f01c" && \
    PACOTE_VERSION="21.5.3" && \
    PACOTE_SHA512="5c01e7c51cc444f5bf637b0b68281f51575f3f90e2d4ad308945ac0da2b8adea1dbb6d0a974a5565cc3c31d7762da2ec529a2de982d538482622a3042fd4e3a2" && \
    BASIC_FTP_VERSION="6.2.6" && \
    BASIC_FTP_SHA512="d048d909aa1d3b3eb28a892fd8903557228635d1b150b67e18694f806f6d9b877e4ff6c7b57d6151c87c0ae9839de05fa486e249d9fb4da086c2933e830b0e97" && \
    FOLLOW_REDIRECTS_VERSION="1.16.3" && \
    FOLLOW_REDIRECTS_SHA512="b68392a2a37a779d568dfd5a38525872856fd5a343f6b8ff0b08cb534573e34a03b92a560dac8278a7b82692f934bd16745be838e088dc1468ebd1da8636d1d4" && \
    CROSS_SPAWN_VERSION="7.1.2" && \
    CROSS_SPAWN_SHA512="f013cadabfac2960bcb038a74702f0ac532ada55d3041c33618101f4b882ce77ccbab3a2e053af41f96add738b186f873dd3125697be93fb3debe02d0c43a03e" && \
    SHELL_QUOTE_VERSION="1.12.0" && \
    SHELL_QUOTE_SHA512="3dc072a8dc93ff7f05da40cd8b4d3a1c031125a50bb81ceafc53acc37a9d66f5ff180f56fe36a60da46c9201e3b9b1e27ed5cae6c205c4b364beb5d4c1ca1fe9" && \
    curl -fsSL --retry 3 --retry-delay 5 --connect-timeout 30 --max-time 600 \
      "https://github.com/coder/code-server/releases/download/v${CODE_SERVER_VERSION}/code-server-${CODE_SERVER_VERSION}-linux-amd64.tar.gz" \
      -o /tmp/code-server.tar.gz && \
    echo "${CODE_SERVER_SHA256}  /tmp/code-server.tar.gz" | sha256sum -c - && \
    curl -fsSL --retry 3 --retry-delay 5 --connect-timeout 30 --max-time 300 \
      "https://registry.npmjs.org/tar/-/tar-${NODE_TAR_VERSION}.tgz" \
      -o /tmp/node-tar.tgz && \
    echo "${NODE_TAR_SHA512}  /tmp/node-tar.tgz" | sha512sum -c - && \
    curl -fsSL --retry 3 --retry-delay 5 --connect-timeout 30 --max-time 300 \
      "https://registry.npmjs.org/pacote/-/pacote-${PACOTE_VERSION}.tgz" \
      -o /tmp/pacote.tgz && \
    echo "${PACOTE_SHA512}  /tmp/pacote.tgz" | sha512sum -c - && \
    mkdir -p /opt/code-server && \
    tar -xzf /tmp/code-server.tar.gz -C /opt/code-server --strip-components=1 && \
    test "$(jq -r .version /opt/code-server/node_modules/js-yaml/package.json)" = "$CODE_SERVER_JS_YAML_VERSION" && \
    test "$(jq -r .version /opt/code-server/lib/vscode/node_modules/tar/package.json)" = "$CODE_SERVER_IDE_TAR_VERSION" && \
    for NODE_TAR_DIR in /usr/local/lib/node_modules/npm/node_modules/tar; do \
      rm -rf "$NODE_TAR_DIR" && \
      mkdir -p "$NODE_TAR_DIR" && \
      tar -xzf /tmp/node-tar.tgz -C "$NODE_TAR_DIR" --strip-components=1 && \
      test "$(jq -r .version "$NODE_TAR_DIR/package.json")" = "$NODE_TAR_VERSION"; \
    done && \
    rm -rf /usr/local/lib/node_modules/npm/node_modules/pacote && \
    mkdir -p /usr/local/lib/node_modules/npm/node_modules/pacote && \
    tar -xzf /tmp/pacote.tgz -C /usr/local/lib/node_modules/npm/node_modules/pacote --strip-components=1 && \
    test "$(jq -r .version /usr/local/lib/node_modules/npm/node_modules/pacote/package.json)" = "$PACOTE_VERSION" && \
    curl -fsSL --retry 3 --retry-delay 5 --connect-timeout 30 --max-time 300 \
      "https://registry.npmjs.org/brace-expansion/-/brace-expansion-${BRACE_EXPANSION_VERSION}.tgz" -o /tmp/brace-expansion.tgz && \
    echo "${BRACE_EXPANSION_SHA512}  /tmp/brace-expansion.tgz" | sha512sum -c - && \
    mv /tmp/brace-expansion.tgz /usr/local/share/codeflare-brace-expansion.tgz && \
    curl -fsSL --retry 3 --retry-delay 5 --connect-timeout 30 --max-time 300 \
      "https://registry.npmjs.org/undici/-/undici-${UNDICI_NPM_VERSION}.tgz" -o /tmp/undici-npm.tgz && \
    echo "${UNDICI_NPM_SHA512}  /tmp/undici-npm.tgz" | sha512sum -c - && \
    curl -fsSL --retry 3 --retry-delay 5 --connect-timeout 30 --max-time 300 \
      "https://registry.npmjs.org/undici/-/undici-${UNDICI_IDE_VERSION}.tgz" -o /tmp/undici-ide.tgz && \
    echo "${UNDICI_IDE_SHA512}  /tmp/undici-ide.tgz" | sha512sum -c - && \
    curl -fsSL --retry 3 --retry-delay 5 --connect-timeout 30 --max-time 300 \
      "https://registry.npmjs.org/shell-quote/-/shell-quote-${SHELL_QUOTE_VERSION}.tgz" -o /tmp/shell-quote.tgz && \
    echo "${SHELL_QUOTE_SHA512}  /tmp/shell-quote.tgz" | sha512sum -c - && \
    curl -fsSL --retry 3 --retry-delay 5 --connect-timeout 30 --max-time 300 \
      "https://registry.npmjs.org/basic-ftp/-/basic-ftp-${BASIC_FTP_VERSION}.tgz" -o /tmp/basic-ftp.tgz && \
    echo "${BASIC_FTP_SHA512}  /tmp/basic-ftp.tgz" | sha512sum -c - && \
    curl -fsSL --retry 3 --retry-delay 5 --connect-timeout 30 --max-time 300 \
      "https://registry.npmjs.org/follow-redirects/-/follow-redirects-${FOLLOW_REDIRECTS_VERSION}.tgz" -o /tmp/follow-redirects.tgz && \
    echo "${FOLLOW_REDIRECTS_SHA512}  /tmp/follow-redirects.tgz" | sha512sum -c - && \
    curl -fsSL --retry 3 --retry-delay 5 --connect-timeout 30 --max-time 300 \
      "https://registry.npmjs.org/cross-spawn/-/cross-spawn-${CROSS_SPAWN_VERSION}.tgz" -o /tmp/cross-spawn.tgz && \
    echo "${CROSS_SPAWN_SHA512}  /tmp/cross-spawn.tgz" | sha512sum -c - && \
    curl -fsSL --retry 3 --retry-delay 5 --connect-timeout 30 --max-time 300 \
      "https://registry.npmjs.org/ws/-/ws-${CODE_SERVER_WS_VERSION}.tgz" -o /tmp/code-server-ws.tgz && \
    echo "${CODE_SERVER_WS_SHA512}  /tmp/code-server-ws.tgz" | sha512sum -c - && \
    curl -fsSL --retry 3 --retry-delay 5 --connect-timeout 30 --max-time 300 \
      "https://registry.npmjs.org/tar/-/tar-${IDE_TAR_OVERLAY_VERSION}.tgz" -o /tmp/code-server-tar.tgz && \
    echo "${IDE_TAR_OVERLAY_SHA512}  /tmp/code-server-tar.tgz" | sha512sum -c - && \
    for SECURITY_PAIR in \
      '/tmp/code-server-tar.tgz:/opt/code-server/lib/vscode/node_modules/tar' \
      '/tmp/code-server-ws.tgz:/opt/code-server/node_modules/ws' \
      '/tmp/code-server-ws.tgz:/opt/code-server/lib/vscode/node_modules/ws' \
      '/tmp/cross-spawn.tgz:/opt/code-server/node_modules/cross-spawn' \
      '/tmp/basic-ftp.tgz:/opt/code-server/node_modules/basic-ftp' \
      '/tmp/follow-redirects.tgz:/opt/code-server/node_modules/follow-redirects' \
      '/usr/local/share/codeflare-brace-expansion.tgz:/usr/local/lib/node_modules/npm/node_modules/brace-expansion' \
      '/tmp/undici-npm.tgz:/usr/local/lib/node_modules/npm/node_modules/undici' \
      '/tmp/undici-ide.tgz:/opt/code-server/lib/vscode/node_modules/undici' \
      '/tmp/shell-quote.tgz:/opt/code-server/lib/vscode/node_modules/shell-quote'; do \
      SECURITY_ARCHIVE="${SECURITY_PAIR%%:*}" && SECURITY_DIR="${SECURITY_PAIR#*:}" && \
      test -f "$SECURITY_DIR/package.json" && \
      rm -rf "$SECURITY_DIR" && mkdir -p "$SECURITY_DIR" && \
      tar -xzf "$SECURITY_ARCHIVE" -C "$SECURITY_DIR" --strip-components=1 || exit 1; \
    done && \
    test "$(jq -r .version /opt/code-server/node_modules/ws/package.json)" = "$CODE_SERVER_WS_VERSION" && \
    test "$(jq -r .version /opt/code-server/lib/vscode/node_modules/ws/package.json)" = "$CODE_SERVER_WS_VERSION" && \
    test "$(jq -r .version /opt/code-server/lib/vscode/node_modules/tar/package.json)" = "$IDE_TAR_OVERLAY_VERSION" && \
    rm -f /tmp/code-server-ws.tgz /tmp/code-server-tar.tgz && \
    test "$(jq -r .version /opt/code-server/node_modules/cross-spawn/package.json)" = "$CROSS_SPAWN_VERSION" && \
    rm -f /tmp/cross-spawn.tgz && \
    test "$(jq -r .version /opt/code-server/lib/vscode/node_modules/shell-quote/package.json)" = "$SHELL_QUOTE_VERSION" && \
    test "$(jq -r .version /opt/code-server/node_modules/basic-ftp/package.json)" = "$BASIC_FTP_VERSION" && \
    test "$(jq -r .version /opt/code-server/node_modules/follow-redirects/package.json)" = "$FOLLOW_REDIRECTS_VERSION" && \
    rm /tmp/shell-quote.tgz /tmp/basic-ftp.tgz /tmp/follow-redirects.tgz && \
    npm --version >/dev/null && \
    ln -sf /opt/code-server/bin/code-server /usr/local/bin/code-server && \
    test -x /opt/code-server/bin/code-server && \
    test "$(jq -r .version /opt/code-server/package.json)" = "$CODE_SERVER_VERSION" && \
    test "$(jq -r .commit /opt/code-server/package.json)" = "$CODE_SERVER_COMMIT" && \
    test "$(jq -r .version /opt/code-server/lib/vscode/package.json)" = "$CODE_SERVER_CODE_VERSION" && \
    test "$(jq -r .codeServerVersion /opt/code-server/lib/vscode/product.json)" = "$CODE_SERVER_VERSION" && \
    test "$(jq -r .commit /opt/code-server/lib/vscode/product.json)" = "$CODE_SERVER_COMMIT" && \
    jq -n \
      --arg codeServerVersion "$CODE_SERVER_VERSION" \
      --arg codeServerCommit "$CODE_SERVER_COMMIT" \
      --arg codeVersion "$CODE_SERVER_CODE_VERSION" \
      --arg vscodeCommit "$CODE_SERVER_VSCODE_COMMIT" \
      '{codeServerVersion:$codeServerVersion,codeServerCommit:$codeServerCommit,codeVersion:$codeVersion,vscodeCommit:$vscodeCommit}' \
      > /opt/code-server/codeflare-provenance.json && \
    test -d /opt/code-server/lib/vscode/extensions/copilot && \
    rm -rf /opt/code-server/lib/vscode/extensions/copilot && \
    test ! -e /opt/code-server/lib/vscode/extensions/copilot && \
    /usr/local/bin/code-server --version && \
    test ! -e /usr/local/bin/openvscode-server && \
    test ! -e /opt/openvscode-server && \
    rm -f /tmp/code-server.tar.gz /tmp/node-tar.tgz /tmp/pacote.tgz

# Keep fast server-modtime listings without copying source timestamps into remote state.
COPY --from=rclone-builder /out/rclone /usr/bin/rclone
COPY --from=impeccable-builder /out/ /opt/codeflare/impeccable/

# Install the official Herdr terminal runtime from one immutable stable release.
# Codeflare owns updates through image review; runtime checks and self-update are disabled.
RUN HERDR_VERSION="0.9.5" && \
    HERDR_COMMIT="2ecf19a92fc3a7fff75b6ce3655ef04f4625ec01" && \
    HERDR_SHA256="14d9e8bc8b4a9e0118d77c32266f76d461f09b40342eb23752960bd89f59929d" && \
    curl -fsSL --retry 3 --retry-delay 5 --connect-timeout 30 \
      "https://github.com/herdrdev/herdr/releases/download/v${HERDR_VERSION}/herdr-linux-x86_64" \
      -o /tmp/herdr && \
    echo "${HERDR_SHA256}  /tmp/herdr" | sha256sum -c - && \
    install -m 0755 /tmp/herdr /usr/local/bin/herdr && \
    test -n "${HERDR_COMMIT}" && \
    HERDR_DISABLE_SOUND=1 herdr --version | grep -F "${HERDR_VERSION}" && \
    rm /tmp/herdr

COPY image/herdr/config.toml /etc/codeflare/herdr/config.toml
COPY image/herdr/LICENSE image/herdr/provenance.json /usr/share/licenses/herdr/
COPY --chmod=0755 image/herdr/codeflare-herdr-terminal /usr/local/bin/codeflare-herdr-terminal
COPY --chmod=0755 image/herdr/codeflare-agent-event /usr/local/bin/codeflare-agent-event

# Install zoxide from GitHub releases (pinned version, not in Debian bookworm repos)
RUN ZOXIDE_VERSION="0.11.0" && \
    ZOXIDE_SHA256="566b8401ac2bf1bb8e3c7f823fc7061624b86ad330862ba99bcebd478dce19b0" && \
    curl -fsSL --retry 3 --retry-delay 5 --connect-timeout 30 "https://github.com/ajeetdsouza/zoxide/releases/download/v${ZOXIDE_VERSION}/zoxide-${ZOXIDE_VERSION}-x86_64-unknown-linux-musl.tar.gz" -o /tmp/zoxide.tar.gz && \
    echo "${ZOXIDE_SHA256}  /tmp/zoxide.tar.gz" | sha256sum -c - && \
    tar xzf /tmp/zoxide.tar.gz -C /usr/local/bin zoxide && \
    chmod +x /usr/local/bin/zoxide && \
    rm /tmp/zoxide.tar.gz

# Install the pinned yazi release and source-built lazygit.
RUN YAZI_VERSION="26.9.1" && \
    YAZI_SHA256="9b9c39decccf8cb0ff53a7d637d38f8a79d93bbd0099f4ea9c619ef6bb392f5d" && \
    curl -fsSL --retry 3 --retry-delay 5 --connect-timeout 30 "https://github.com/sxyazi/yazi/releases/download/v${YAZI_VERSION}/yazi-x86_64-unknown-linux-musl.zip" -o /tmp/yazi.zip && \
    echo "${YAZI_SHA256}  /tmp/yazi.zip" | sha256sum -c - && \
    unzip -o /tmp/yazi.zip -d /tmp/yazi && \
    mv /tmp/yazi/yazi-x86_64-unknown-linux-musl/yazi /usr/local/bin/yazi && \
    chmod +x /usr/local/bin/yazi && \
    rm -rf /tmp/yazi /tmp/yazi.zip
COPY --from=lazygit-builder /out/lazygit /usr/local/bin/lazygit
COPY --from=lazygit-builder /src/lazygit/LICENSE /usr/share/licenses/lazygit/LICENSE

# Install SilverBullet server (Deno-compiled single binary). Used by the
# codeflare-vault plugin as the in-browser markdown editor for the persistent
# vault at /home/user/Vault. Bound to localhost:3030 by the
# supervisor loop in entrypoint.sh; reached from the codeflare UI through the
# Worker proxy at /api/vault/:sid/.
#
# SilverBullet 2.x ships TWO binaries per release: `sb-...` (CLI client) and
# `silverbullet-server-...` (the actual server). We want the server.
RUN SILVERBULLET_VERSION="2.12.1" && \
    SILVERBULLET_SHA256="0ea5c0575021de354b79bf53fb85f170aca93e228b5593959869ff8841dbb1d3" && \
    curl -fsSL --retry 3 --retry-delay 5 --connect-timeout 30 "https://github.com/silverbulletmd/silverbullet/releases/download/${SILVERBULLET_VERSION}/silverbullet-server-linux-x86_64.zip" -o /tmp/silverbullet.zip && \
    echo "${SILVERBULLET_SHA256}  /tmp/silverbullet.zip" | sha256sum -c - && \
    unzip -o /tmp/silverbullet.zip -d /tmp/silverbullet && \
    mv /tmp/silverbullet/silverbullet /usr/local/bin/silverbullet && \
    chmod +x /usr/local/bin/silverbullet && \
    rm -rf /tmp/silverbullet /tmp/silverbullet.zip


# The verified code-server 4.141.0 archive supplies the fixed compression closure.
# Retire the separate overlay, but verify actual dependency resolution and middleware.
RUN node -e 'const assert = require("node:assert/strict"); const { createRequire } = require("node:module"); const requireCodeServer = createRequire("/opt/code-server/package.json"); const requireCompression = createRequire(requireCodeServer.resolve("compression")); assert.equal(requireCodeServer("compression/package.json").version, "1.8.2"); assert.equal(requireCompression("destroy/package.json").version, "1.2.0"); assert.equal(requireCompression("debug/package.json").version, "2.6.9"); assert.equal(typeof requireCompression("destroy"), "function"); assert.equal(typeof requireCompression("debug"), "function"); assert.equal(typeof requireCodeServer("compression")(), "function")'

# The verified brace archive is retained for shrinkwrapped Pi copies installed below.
# Install the selected shared coding-agent launchers. IS_SANDBOX=1 allows
# permissions bypass inside the container. .cache-bust invalidates this layer on
# requested fresh builds; exact versions come from the committed npm-tool lock or
# Antigravity checksum. Pi's separate prewarm/Jiti installation below is always
# retained and does not depend on the optional shared Pi launcher.
COPY .cache-bust /tmp/.cache-bust

# Preseed SilverBullet config + (best-effort) Atlas plug. entrypoint.sh copies
# these into /home/user/Vault/.silverbullet/ on first session boot.
# Atlas plug is optional; vault visualisation falls back to graphify-out/graph.html
# if atlas.plug.js is not present.
COPY preseed/silverbullet/ /opt/silverbullet-preseed/

# Install an integrity-pinned gh release built with Go 1.27.3 (CVE-2026-111943).
RUN GH_VERSION="2.108.0" && \
    GH_SHA256="76a64c047e63e296c7dc193ec56918dd852b6da8f1dbeeab5e60eb1faed01b7f" && \
    curl -fsSL --retry 3 --retry-delay 5 --connect-timeout 30 \
      "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_amd64.deb" \
      -o /tmp/gh.deb && \
    echo "${GH_SHA256}  /tmp/gh.deb" | sha256sum -c - && \
    dpkg -i /tmp/gh.deb && \
    gh --version | grep -F "gh version ${GH_VERSION}" && \
    rm /tmp/gh.deb /usr/bin/gh
# Retain official support files; replace only the dependency-rebuilt executable.
COPY --from=gh-builder /out/gh /usr/bin/gh
RUN gh --version | grep -F "gh version 2.108.0-codeflare-xnet1"

# Privileged npm tools execute user code, hold OAuth tokens, or participate in
# image builds. Install from one committed lock so exact package bytes and
# transitive dependencies remain reviewable. CODEFLARE_CODING_AGENTS selects
# only shared launchers; Pi prewarm/Jiti and native IDE assets remain below.
ARG CODEFLARE_CODING_AGENTS=claude-code,codex,copilot,antigravity,opencode,pi
ENV CODEFLARE_CODING_AGENTS=${CODEFLARE_CODING_AGENTS}
COPY preseed/npm-tools/package.json preseed/npm-tools/package-lock.json /opt/codeflare/npm-tools/
COPY image/oxlint/package.json image/oxlint/package-lock.json /opt/codeflare/oxlint/
COPY scripts/ci/coding-agent-selection-core.mjs scripts/ci/coding-agent-selection.mjs scripts/ci/prune-npm-platform-artifacts.mjs scripts/ci/prune-selected-npm-tools.sh scripts/patch-chrome-devtools-timeouts.mjs scripts/rclone-conflict-cleanup.sh scripts/browser-run-attach.mjs /opt/codeflare/scripts/
RUN cd /opt/codeflare/oxlint && \
    npm ci --omit=dev --ignore-scripts --no-audit --no-fund && \
    node /opt/codeflare/scripts/prune-npm-platform-artifacts.mjs node_modules && \
    for tool in oxlint biome prettier; do \
      [ -e "node_modules/.bin/$tool" ] || exit 1; \
      ln -sf "$(readlink -f "node_modules/.bin/$tool")" "/usr/local/bin/$tool"; \
      "$tool" --version || exit 1; \
    done && \
    node -e "require('yaml').parse('ready: true')"
COPY --from=local-linters /out/shellcheck /out/actionlint /opt/codeflare/oxlint/bin/
COPY --from=local-linters /src/local-linters/.github/workflow-tool-pins.json /opt/codeflare/oxlint/.github/workflow-tool-pins.json
COPY scripts/ci/actionlint-input.mjs scripts/ci/workflow-tool-pins.mjs /opt/codeflare/oxlint/scripts/ci/
COPY scripts/operator-package/ /opt/codeflare/operator-package/
# npm ci already installs the locked production tree for the full agent selection.
# For reduced selections, remove omitted agent roots without re-resolving the
# already integrity-checked tree; npm prune fails on the Pi-only image.
# Only the pinned official Claude payload belongs in this dependency layer;
# source-dependent sidebar assembly stays late. Sharing preserves both paths.
RUN --mount=from=openvscode-official-claude-extension,source=/out,target=/codeflare-claude,readonly \
    --mount=type=bind,source=scripts/ci/share-claude-native.mjs,target=/codeflare-share-claude.mjs,readonly \
    cd /opt/codeflare/npm-tools && \
    CODEFLARE_CODING_AGENTS="$(node /opt/codeflare/scripts/coding-agent-selection.mjs resolve "$CODEFLARE_CODING_AGENTS")" && \
    npm ci --omit=dev --no-audit --no-fund && \
    node /opt/codeflare/scripts/patch-chrome-devtools-timeouts.mjs node_modules/chrome-devtools-mcp && \
    cp package.json /tmp/npm-tools-package.json && \
    cp package-lock.json /tmp/npm-tools-package-lock.json && \
    node /opt/codeflare/scripts/coding-agent-selection.mjs select-manifest "$CODEFLARE_CODING_AGENTS" package.json && \
    sh /opt/codeflare/scripts/prune-selected-npm-tools.sh /tmp/npm-tools-package.json package.json "$CODEFLARE_CODING_AGENTS" && \
    mv /tmp/npm-tools-package.json package.json && \
    mv /tmp/npm-tools-package-lock.json package-lock.json && \
    for b in bun bunx context-mode chrome-devtools-mcp; do \
      [ -e "node_modules/.bin/$b" ] || { echo "ERROR: locked npm tool '$b' has no bin" >&2; exit 1; }; \
      ln -sf "$(readlink -f "node_modules/.bin/$b")" "/usr/local/bin/$b"; \
    done && \
    for entry in claude:claude-code codex:codex copilot:copilot opencode:opencode pi:pi; do \
      bin="${entry%%:*}"; agent="${entry#*:}"; \
      if node /opt/codeflare/scripts/coding-agent-selection.mjs has "$CODEFLARE_CODING_AGENTS" "$agent"; then \
        [ -e "node_modules/.bin/$bin" ] || { echo "ERROR: selected npm agent '$agent' has no '$bin' bin" >&2; exit 1; }; \
        ln -sf "$(readlink -f "node_modules/.bin/$bin")" "/usr/local/bin/$bin"; \
      else \
        [ ! -e "node_modules/.bin/$bin" ] || { echo "ERROR: omitted npm agent '$agent' remains installed" >&2; exit 1; }; \
      fi; \
    done && \
    mkdir -p /opt/codeflare/bin && \
    ln -sf /usr/local/bin/chrome-devtools-mcp /opt/codeflare/bin/chrome-devtools-mcp && \
    node /opt/codeflare/scripts/prune-npm-platform-artifacts.mjs node_modules && \
    if [ -d node_modules/@github/copilot/prebuilds ]; then \
      find node_modules/@github/copilot/prebuilds/ -maxdepth 1 -type d ! -name 'prebuilds' ! -name 'linux-x64' -exec rm -rf {} +; \
      rm -rf node_modules/@github/copilot/mxc-bin/arm64 node_modules/@github/copilot/ripgrep/ \
        node_modules/@github/copilot/clipboard/node_modules node_modules/@github/copilot/pvrecorder/node_modules \
        node_modules/@github/copilot/sharp/node_modules; \
    fi && \
    rm -rf node_modules/@oven && \
    bun --version && \
    node -e 'require("esbuild").transformSync("const value: number = 1", { loader: "ts" })' && \
    node -e 'import("vitest/node").then(({ createVitest }) => { if (typeof createVitest !== "function") process.exit(1); })' && \
    chrome-devtools-mcp --help >/dev/null && \
    rm -f /tmp/.cache-bust && \
    npm cache clean --force && \
    mkdir -p /opt/codeflare/openvscode/extensions/claude && \
    if node /opt/codeflare/scripts/coding-agent-selection.mjs has "$CODEFLARE_CODING_AGENTS" claude-code; then \
      cp -a /codeflare-claude /opt/codeflare/openvscode/extensions/claude/anthropic.claude-code && \
      node /codeflare-share-claude.mjs /usr/local/bin/claude \
        /opt/codeflare/openvscode/extensions/claude/anthropic.claude-code/resources/native-binary/claude; \
    fi && \
    rm -rf /tmp/* /root/.npm

# Antigravity native linux-x64 release. The vendor manifest authorizes updates
# only in bump-shadow-pins.yml; image builds consume this committed identity,
# never the mutable manifest or installer. Verify before reading archive members.
# The 512 MiB extraction ceiling is a resource bound, not a per-release size pin.
ARG ANTIGRAVITY_VERSION=1.6.7
ARG ANTIGRAVITY_URL=https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.7-6098544143237120/linux-x64/cli_linux_x64.tar.gz
ARG ANTIGRAVITY_SHA512=2de21550d8eebf98b21e7c5bbb430dadece3dc66a1ae021cab3feeab2fe42b76fc5729f446f4d7158f645225034b78465dcbdbcda4b7cab20500744de58fba6b
RUN if node /opt/codeflare/scripts/coding-agent-selection.mjs has "$CODEFLARE_CODING_AGENTS" antigravity; then \
      curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --connect-timeout 30 --max-time 300 --max-filesize 268435456 "$ANTIGRAVITY_URL" -o /tmp/agy.tar.gz && \
      printf '%s  %s\n' "$ANTIGRAVITY_SHA512" /tmp/agy.tar.gz | sha512sum -c - && \
      python3 -c 'import shutil, sys, tarfile; archive = tarfile.open("/tmp/agy.tar.gz", "r:gz"); members = archive.getmembers(); (len(members) == 1 and members[0].name == "antigravity" and members[0].isfile() and 0 < members[0].size <= 536870912) or sys.exit("unexpected Antigravity archive members"); source = archive.extractfile(members[0]); target = open("/tmp/agy", "wb"); shutil.copyfileobj(source, target); target.close(); archive.close()' && \
      install -m 0755 /tmp/agy /usr/local/bin/agy && \
      /usr/local/bin/agy --version; \
    else \
      echo "Antigravity omitted by CODEFLARE_CODING_AGENTS"; \
    fi && \
    rm -f /tmp/agy.tar.gz /tmp/agy

# Preinstall Pi extension npm dependencies into an image-local seed cache.
# ~/.pi/agent/npm/node_modules is excluded from R2 sync, so without this Pi
# would run a slow npm install on first launch (~90s on mobile). Entrypoint
# symlinks node_modules to this cache (instant, zero-copy).
COPY preseed/agents/pi/package.json preseed/agents/pi/package-lock.json /opt/codeflare/pi-agent/npm/
COPY scripts/patch-pi-hermes-live-index.mjs scripts/hermes-live-index.mjs scripts/hermes-live-index-worker.mjs scripts/patch-pi-smart-compact-repair.mjs /opt/codeflare/scripts/
COPY scripts/verify-pi-lockstep.mjs scripts/patch-pi-goal-review-control.mjs scripts/patch-pi-plan-mode-tool-policy.mjs scripts/patch-pi-todo-loop-default-pause.mjs scripts/patch-pi-native-model-display.mjs scripts/pi-session-preview.mjs scripts/patch-pi-tool-priority.mjs scripts/patch-pi-subagents-notifications.mjs scripts/patch-rpiv-host-peers.mjs scripts/patch-rpiv-todo-completion.mjs scripts/patch-rpiv-advisor-picker.mjs scripts/patch-rpiv-question-timeout.mjs scripts/rpiv-question-timeout.mjs /opt/codeflare/scripts/
# bufferutil / utf-8-validate are native (node-gyp) modules. Their
# prebuilt-binary fetch is best-effort and falls back to a source compile, which needs
# make + a C/C++ toolchain. stage-1 ships python3 but not make/gcc/g++ (those live only
# in the discarded builder), so a prebuilt-fetch miss fails with "not found: make".
# Install the toolchain just for this install and purge it in the same layer (mirroring
# the graphify-build pattern below) so the runtime image stays lean.
#
# Keep prewarm Pi in lockstep with the runtime agent while preserving committed
# package integrity. The image fails closed on manifest drift.
RUN cd /opt/codeflare/pi-agent/npm && \
    node /opt/codeflare/scripts/verify-pi-lockstep.mjs \
      /opt/codeflare/npm-tools/package.json ./package.json && \
    apt-get update && \
    apt-get install -y --no-install-recommends make gcc g++ && \
    npm ci --omit=dev --no-audit --no-fund && \
    node /opt/codeflare/scripts/patch-pi-hermes-live-index.mjs ./node_modules/pi-hermes-memory && \
    SMART_COMPACT_VERSION="$(node -p 'require("./package.json").dependencies["pi-smart-compact"]')" && \
    node /opt/codeflare/scripts/patch-pi-smart-compact-repair.mjs \
      "$SMART_COMPACT_VERSION" ./node_modules/pi-smart-compact && \
    node /opt/codeflare/scripts/patch-pi-todo-loop-default-pause.mjs ./node_modules/@dumbmice/pi-todo-loop && \
    node /opt/codeflare/scripts/patch-pi-subagents-notifications.mjs ./node_modules/@gotgenes/pi-subagents && \
    GOAL_VERSION="$(node -p 'require("./package.json").dependencies["@narumitw/pi-goal"]')" && \
    node /opt/codeflare/scripts/patch-pi-goal-review-control.mjs \
      "$GOAL_VERSION" ./node_modules/@narumitw/pi-goal && \
    PLAN_MODE_VERSION="$(node -p 'require("./package.json").dependencies["@narumitw/pi-plan-mode"]')" && \
    node /opt/codeflare/scripts/patch-pi-plan-mode-tool-policy.mjs \
      "$PLAN_MODE_VERSION" ./node_modules/@narumitw/pi-plan-mode && \
    node /opt/codeflare/scripts/verify-pi-lockstep.mjs \
      /opt/codeflare/npm-tools/package.json ./package.json \
      ./node_modules/@earendil-works/pi-coding-agent/package.json && \
    node /opt/codeflare/scripts/patch-pi-tool-priority.mjs ./node_modules/@earendil-works/pi-coding-agent && \
    node /opt/codeflare/scripts/patch-rpiv-host-peers.mjs ./node_modules && \
    node /opt/codeflare/scripts/patch-rpiv-todo-completion.mjs ./node_modules/@juicesharp/rpiv-todo && \
    node /opt/codeflare/scripts/patch-rpiv-advisor-picker.mjs ./node_modules/@juicesharp/rpiv-advisor && \
    node /opt/codeflare/scripts/patch-rpiv-question-timeout.mjs ./node_modules/@juicesharp/rpiv-ask-user-question && \
    if [ -f /opt/codeflare/npm-tools/node_modules/@earendil-works/pi-coding-agent/package.json ]; then \
      node /opt/codeflare/scripts/patch-pi-tool-priority.mjs /opt/codeflare/npm-tools/node_modules/@earendil-works/pi-coding-agent && \
      node /opt/codeflare/scripts/verify-pi-lockstep.mjs --verify-runtime \
        /opt/codeflare/npm-tools/node_modules/@earendil-works/pi-coding-agent/package.json; \
    fi && \
    node /opt/codeflare/scripts/verify-pi-lockstep.mjs --verify-runtime \
      /opt/codeflare/pi-agent/npm/node_modules/@earendil-works/pi-coding-agent/package.json && \
    node /opt/codeflare/scripts/prune-npm-platform-artifacts.mjs node_modules && \
    apt-get purge -y make gcc g++ && \
    apt-get autoremove -y && \
    npm cache clean --force && \
    rm -rf /root/.npm /var/lib/apt/lists/*

# REQ-MEM-035: qualify SQLite and FTS5 on the shipped Node runtime.
RUN cd /opt/codeflare/pi-agent/npm && node <<'NODE'
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(':memory:');
try {
  db.exec('CREATE VIRTUAL TABLE facts USING fts5(content)');
  db.prepare('INSERT INTO facts (content) VALUES (?)').run('Hermes memory qualification');
  assert.equal(db.prepare('SELECT content FROM facts WHERE facts MATCH ?').get('Hermes').content, 'Hermes memory qualification');
} finally { db.close(); }
console.log('Hermes SQLite ready', { node: process.version });
NODE

# Validate both lock-installed context-mode v2 copies against the plugin pin,
# retain ESM compatibility / update-probe suppression (REQ-AGENT-076 AC5),
# then exercise the published CLI/MCP and built-in SQLite without setup/upgrade.
# Node 26 satisfies upstream's >=24.15.0 floor; Pi v2 is in-process, not a bridge.
# npm registry bytes are installed through committed locks; only installed bundles
# are transformed, never redistributed as preseed source (AD49 / ELv2).
COPY preseed/agents/claude/plugins/context-mode/.claude-plugin/plugin.json /tmp/context-mode-plugin.json
# Pi's published shrinkwrap can retain nested dependencies despite outer overrides.
# Replace both nested runtime copies from the already integrity-verified archive.
RUN for BRACE_DIR in \
      /opt/codeflare/npm-tools/node_modules/@earendil-works/pi-coding-agent/node_modules/brace-expansion \
      /opt/codeflare/pi-agent/npm/node_modules/@earendil-works/pi-coding-agent/node_modules/brace-expansion; do \
      if test -d "$BRACE_DIR"; then \
        rm -rf "$BRACE_DIR" && mkdir -p "$BRACE_DIR" && \
        tar -xzf /usr/local/share/codeflare-brace-expansion.tgz -C "$BRACE_DIR" --strip-components=1 || exit 1; \
      fi; \
    done && rm -f /usr/local/share/codeflare-brace-expansion.tgz /tmp/undici-npm.tgz /tmp/undici-ide.tgz

COPY scripts/patch-context-mode-bundles.mjs /tmp/patch-context-mode-bundles.mjs
COPY scripts/qualify-context-mode.mjs /tmp/qualify-context-mode.mjs
RUN <<'EOF'
set -e
VER=$(jq -r '.version // empty' /tmp/context-mode-plugin.json)
if [ -z "$VER" ]; then
  echo "[Dockerfile] FATAL: plugin.json has no .version field; build cannot proceed" >&2
  exit 1
fi
# Pi loads a separate prewarm copy, so the shared executable validates both
# installed versions against plugin.json before patching either installation.
CTX_DIR="/opt/codeflare/npm-tools/node_modules/context-mode"
PI_CTX_DIR="/opt/codeflare/pi-agent/npm/node_modules/context-mode"
node /tmp/patch-context-mode-bundles.mjs "$VER" "$CTX_DIR" "$PI_CTX_DIR"
# Smoke-test BOTH bundles in BOTH installs so a regression in server.mjs surfaces
# at build time. cli.mjs is exercised by `--version`.
context-mode --version
node -e "import('/opt/codeflare/npm-tools/node_modules/context-mode/server.mjs').catch(e => { console.error('[Dockerfile] FATAL: server.mjs import failed:', e.message); process.exit(1); }).then(() => console.log('[Dockerfile] server.mjs imports cleanly'))"
node -e "import('/opt/codeflare/pi-agent/npm/node_modules/context-mode/server.mjs').catch(e => { console.error('[Dockerfile] FATAL: Pi server.mjs import failed:', e.message); process.exit(1); }).then(() => console.log('[Dockerfile] Pi server.mjs imports cleanly'))"
node /tmp/qualify-context-mode.mjs "$CTX_DIR"
node /tmp/qualify-context-mode.mjs "$PI_CTX_DIR"
rm -f /tmp/context-mode-plugin.json /tmp/patch-context-mode-bundles.mjs /tmp/qualify-context-mode.mjs
npm cache clean --force
rm -rf /root/.npm
EOF

ENV CHROME_DEVTOOLS_MCP_BIN=/opt/codeflare/bin/chrome-devtools-mcp

# ---------------------------------------------------------------------------
# Claude-side Browser Run MCP server (REQ-BROWSER-005). The analog of Pi's
# native browser-run.ts extension: exposes the Cloudflare Browser Run REST Quick
# Actions (markdown / content / scrape) as MCP tools so Claude has the same cheap
# one-shot page-read surface Pi has. chrome-devtools-mcp gives Claude the
# interactive surface; this gives it the clean HTML->Markdown / scrape surface.
# Registered in ~/.claude.json by entrypoint.sh under the same advanced + CF-token
# gate. The @modelcontextprotocol/sdk version in package.json is pinned (exact)
# and shadow-pinned (the `browser-run-mcp` job in bump-shadow-pins.yml bumps it
# weekly; its committed lock preserves registry integrity). Built here so the
# runtime invokes `node /opt/codeflare/browser-run-mcp/index.mjs` with no fetch.
COPY preseed/agents/claude/browser-run-mcp/package.json preseed/agents/claude/browser-run-mcp/package-lock.json /opt/codeflare/browser-run-mcp/
RUN cd /opt/codeflare/browser-run-mcp && \
    npm ci --omit=dev --no-audit --no-fund && \
    npm cache clean --force && \
    rm -rf /root/.npm
COPY preseed/agents/claude/browser-run-mcp/core.d.mts preseed/agents/claude/browser-run-mcp/core.mjs preseed/agents/claude/browser-run-mcp/index.mjs /opt/codeflare/browser-run-mcp/
RUN node -e "import('/opt/codeflare/browser-run-mcp/index.mjs').then(() => console.log('[Dockerfile] browser-run-mcp imports cleanly')).catch(e => { console.error('[Dockerfile] FATAL: browser-run-mcp import failed:', e.message); process.exit(1); })"

# ---------------------------------------------------------------------------
# Install graphify (Python knowledge-graph tool) globally via uv.
# Implements REQ-AGENT-023.
#
# Version is read from preseed/agents/claude/plugins/graphify/.claude-plugin/
# plugin.json so a Dependabot bump to that file rebuilds the image with the
# new graphify version in lockstep (same pattern as context-mode above).
#
# Extras: [mcp,sql,pdf]
#   - mcp: the MCP stdio server (python -m graphify.serve)
#   - sql: tree-sitter-sql for SQL schema extraction
#   - pdf: pypdf + markdownify for PDF docs
# Omitted: provider/backend extras such as [gemini], plus [office] [google]
# [video] [neo4j] [ollama] [bedrock]. Interactive semantic extraction and
# community labels are produced by the active agent session, not Graphify
# provider backends.
#
# Layer cost: ~220MB (Python + 30 tree-sitter wheels). One-time at build, not
# per-session. The `graphify` shim lands at /root/.local/bin/graphify and the
# isolated venv lives at /root/.local/share/uv/tools/graphifyy/.
#
# License posture (Apache-2.0): we install from the public PyPI registry at
# build time. No redistribution. Friendlier license than context-mode's ELv2.
# ---------------------------------------------------------------------------
# Upstream 0.9.72+ auto-refresh must not replace signed managed skills.
ENV GRAPHIFY_NO_AUTO_REFRESH=1
ARG UV_VERSION=0.14.0
ARG UV_X86_64_LINUX_SHA256=5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9
COPY preseed/agents/claude/plugins/graphify/.claude-plugin/plugin.json /tmp/graphify-plugin.json
RUN <<'EOF'
set -e
# Install uv from an immutable GitHub release artifact. The committed digest is
# verified before extraction; no network-fetched installer script executes.
UV_ARCHIVE=/tmp/uv-x86_64-unknown-linux-gnu.tar.gz
curl -fsSL "https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-x86_64-unknown-linux-gnu.tar.gz" -o "$UV_ARCHIVE"
echo "${UV_X86_64_LINUX_SHA256}  $UV_ARCHIVE" | sha256sum -c -
tar -xzf "$UV_ARCHIVE" -C /tmp
install -m 0755 /tmp/uv-x86_64-unknown-linux-gnu/uv /usr/local/bin/uv
rm -rf "$UV_ARCHIVE" /tmp/uv-x86_64-unknown-linux-gnu
test "$(command -v uv)" = /usr/local/bin/uv
test "$(uv --version | cut -d ' ' -f 2)" = "$UV_VERSION"

VER=$(jq -r '.version // empty' /tmp/graphify-plugin.json)
if [ -z "$VER" ]; then
  echo "[Dockerfile] FATAL: graphify plugin.json has no .version field; build cannot proceed" >&2
  exit 1
fi
echo "[Dockerfile] installing graphifyy==$VER with [mcp,sql,pdf] extras"
# graphifyy 0.8.25+ pulls tree-sitter-dm, an sdist-only grammar (no manylinux
# wheel), which uv compiles from source. tree-sitter-dm builds a CPython
# extension module, so it needs both a C compiler AND the Python dev headers
# (Python.h). This final runtime stage has neither (gcc lives only in the
# discarded `builder` stage, and the base ships python3 runtime without -dev),
# so install gcc/g++/python3-dev just for this build and purge them in the same
# layer: the runtime image stays lean and free of an extra toolchain attack
# surface. Without this the build fails with "Python.h: No such file or
# directory" (and, before that, "x86_64-linux-gnu-gcc: No such file or directory").
apt-get update
apt-get install -y --no-install-recommends gcc g++ python3-dev
# CVE-2026-126190: patched Soup Sieve requires a newer 3.11 patch than Bookworm.
# Keep this interpreter isolated to Graphify; leave the system Python unchanged.
uv tool install --python 3.11.18 --with "soupsieve==4.1" "graphifyy[mcp,sql,pdf]==$VER"
# CVE-2025-47273: pip 26.3 vendors setuptools 70.3.0. Graphify uses uv,
# not pip. Remove pip and its bootstrap wheel only from this private Python.
GRAPHIFY_PYTHON=$(uv python find --managed-python 3.11.18)
GRAPHIFY_STDLIB=$("$GRAPHIFY_PYTHON" -c 'import sysconfig; print(sysconfig.get_path("stdlib"))')
uv pip uninstall --break-system-packages --python "$GRAPHIFY_PYTHON" pip
rm -f "$GRAPHIFY_STDLIB"/ensurepip/_bundled/pip-*.whl
apt-get purge -y gcc g++ python3-dev
apt-get autoremove -y
rm -rf /var/lib/apt/lists/*
# Drop installation cache in this layer, preserving the installed tool environment.
uv cache clean

# Make Graphify available for explicit queries and repository builds.
ln -sf /root/.local/share/uv/tools/graphifyy/bin/graphify /usr/local/bin/graphify

# Smoke-test: ensure the CLI works and the MCP server module imports cleanly.
# A regression in either (e.g. missing tree-sitter wheel, broken entry-point)
# surfaces at build time rather than at first user invocation.
graphify --version
"$GRAPHIFY_PYTHON" -c "from importlib.util import find_spec; assert find_spec('pip') is None, 'Private Python still ships pip'"
PIP_BOOTSTRAP_WHEEL=$(find "$GRAPHIFY_STDLIB/ensurepip/_bundled" -name 'pip-*.whl' -print -quit)
test -z "$PIP_BOOTSTRAP_WHEEL"
uv tool run --from graphifyy python3 -c "import graphify.serve; from importlib.metadata import version; assert version('soupsieve') == '4.1', 'Graphify Soup Sieve security pin differs'" \
  || (echo "[Dockerfile] FATAL: Graphify MCP import or security pin verification failed" >&2 && exit 1)

rm -f /tmp/graphify-plugin.json

EOF

# V8 compile cache warm-up: Pre-populate Node.js V8 compile cache at Docker build time.
# Running --version triggers V8 to compile and cache bytecode for each CLI's JavaScript.
# This speeds up first-launch of Node.js CLIs inside containers by avoiding the
# compilation overhead on every container start.
# Note: Go binaries (like opencode and antigravity) don't need this — they're already natively compiled.
#
# Owner decision (image-size): the codex + copilot compile-cache warm-ups are
# DEACTIVATED so their bytecode is not baked into the image (build-space saving);
# their first launch pays the compile cost instead. Selected Claude Code is
# verified in the packaged-image smoke. Pi's dedicated prewarm binary below runs
# regardless of shared launcher selection so its Jiti cache remains complete.
# Re-enable by restoring the two commented lines into the RUN.
#   codex --version 2>&1 || true && \
#   copilot --version 2>&1 || true && \
COPY image/pi-classic-theme.mjs /opt/codeflare/pi-agent/pi-classic-theme.mjs
RUN node /opt/codeflare/pi-agent/pi-classic-theme.mjs && \
    /opt/codeflare/pi-agent/npm/node_modules/.bin/pi --version

# Package only the digest-checked, Codeflare-transformed Goal installation.
# Keep src/index.ts on Pi's host loader and the normal warm/replay gate below.
RUN --network=none --mount=type=bind,source=image/scripts,target=/goal-packaging,readonly \
    node /goal-packaging/precompile-pi-goal.mjs /opt/codeflare/pi-agent/npm/node_modules/@narumitw/pi-goal && \
    NODE_DISABLE_COMPILE_CACHE=1 node --test /goal-packaging/precompile-pi-goal.test.mjs

# Local Pi extensions are copied only after dependency/tool installation, so an
# extension-only edit invalidates Jiti prewarm and later assembly rather than the
# expensive Pi npm/toolchain and unrelated runtime layers. They reach user
# containers through the R2 seed verbatim, preserving warm-cache content keys.
COPY preseed/agents/pi/extensions/ /opt/codeflare/pi-agent/extensions/

# Qualify the unmodified stock client/tool owner against synthetic MCP and OAuth.
COPY scripts/qualify-pi-mcp.mjs /opt/codeflare/mcp-qualification/scripts/
COPY preseed/agents/pi/package.json preseed/agents/pi/package-lock.json /opt/codeflare/mcp-qualification/preseed/agents/pi/
COPY preseed/agents/pi/test/adapter-proxy.test.mjs /opt/codeflare/mcp-qualification/preseed/agents/pi/test/
COPY host/__tests__/pi-mcp-stock.test.js /opt/codeflare/mcp-qualification/host/__tests__/
COPY host/__fixtures__/pi-mcp-extension-server.mjs /opt/codeflare/mcp-qualification/host/__fixtures__/
RUN ln -s /opt/codeflare/pi-agent/npm/node_modules /opt/codeflare/mcp-qualification/preseed/agents/pi/node_modules && \
    ln -s /opt/codeflare/pi-agent/extensions /opt/codeflare/mcp-qualification/preseed/agents/pi/extensions && \
    ln -s /opt/codeflare/npm-tools/node_modules /opt/codeflare/mcp-qualification/node_modules && \
    node /opt/codeflare/mcp-qualification/scripts/qualify-pi-mcp.mjs && \
    rm -rf /opt/codeflare/mcp-qualification
COPY scripts/merge-pi-mcp-portals.mjs /opt/codeflare/merge-pi-mcp-portals.mjs

# Pi extension warm-up: pre-transpile the full Pi extension set (npm packages +
# local preseed extensions) into a baked jiti cache + the V8 compile cache.
# The dedicated Pi `--version` above does NOT load extensions; without this layer every fresh
# container paid ~9s of cold jiti transpile before Pi's first PTY output,
# pushing the host's pre-warm past its 20s hard cap (session startup 15s ->
# 30-35s after the 6-package preseed bundle shipped). Mechanics, all validated
# against the live container:
# - jiti caches transpiles under $TMPDIR/jiti (its path-valued JITI_FS_CACHE
#   env is ignored by this build), so the warm run redirects TMPDIR and the
#   result is moved to /opt/codeflare/jiti-cache; the entrypoint symlinks
#   $TMPDIR/jiti -> there under a stable /run root before the terminal host starts.
# - jiti's cache key is PATH-SENSITIVE, not just content: its async cache filename
#   is <parent>-<base>.<hash(realpath)>.mjs, while the compiled output carries the
#   source/version marker used to reject stale content. So the warm run MUST
#   transpile each extension at the EXACT path Pi loads it from
#   at runtime (/home/user/.pi/agent/extensions/<x>.ts); a different warm path
#   (the old /tmp/pi-warm) hashes differently and the entry NEVER hits — which is
#   why every advanced session cold-transpiled its extensions. npm packages hit
#   regardless because both warm and runtime resolve them through a symlink to the
#   same realpath /opt/codeflare/pi-agent/npm; extensions are real files, so their
#   path must match — hence PI_CODING_AGENT_DIR/HOME are the real runtime values
#   here, not a throwaway tmpdir. (Content must ALSO match at runtime; the
#   entrypoint relay of the managed extensions guarantees that half.)
# - The agent dir mirrors the runtime layout (npm symlinked to the image preseed
#   cache, exactly like the entrypoint does); the package list is DERIVED from the
#   preseed package.json so a version bump there warms the right set automatically.
#   The warm artifacts under /home/user/.pi are removed after the cache is moved
#   out, so nothing is baked into /home/user.
# - Use only --list-models resource loading, never a completion prompt. The
#   explicit pass below includes local and npm entrypoints, including nested Validator;
#   no preliminary discovery/prompt pass is needed. Loader errors fail the build
#   even when Pi itself exits zero.
# - Fail-closed completeness check: explicitly load all managed entrypoints and
#   local files at their runtime paths, then require actual cache hits and no
#   misses (including dependencies) in a second fresh Pi process. Native JS uses
#   Node's compile cache; require its native-import trace, not a JITI artifact.
#   Verify exact local path hashes before deleting the temporary warm home.
# - Context-mode is warmed explicitly. Leave its managed adapter disabled in
#   this build-only profile so it does not register the same tools twice.
# - An empty build-only store exercises the admitted Hermes import through its
#   managed adapter, not as a second top-level extension.
COPY --chmod=0444 image/pi-web/handoff-extension.ts image/pi-web/enterprise-pi-startup.ts image/pi-web/classic-session-state.mjs /opt/codeflare/pi-web/
RUN --network=none mkdir -p /opt/codeflare/jiti-warm-tmp /home/user/.pi/agent && \
    ln -s /opt/codeflare/pi-agent/npm /home/user/.pi/agent/npm && \
    cp -r /opt/codeflare/pi-agent/extensions /home/user/.pi/agent/extensions && \
    PI_WARM_PACKAGES="$(node -e 'const d=require("/opt/codeflare/pi-agent/npm/package.json").dependencies;process.stdout.write(JSON.stringify({packages:Object.entries(d).map(([n,v])=>{const source=`npm:${n}@${v}`;if(n==="context-mode")return {source,extensions:[],skills:[]};if(n==="pi-open-tui")return {source,extensions:[]};return source;})}))')" && \
    printf '%s' "$PI_WARM_PACKAGES" > /home/user/.pi/agent/settings.json && \
    todo_loop_source="/opt/codeflare/pi-agent/npm/node_modules/@dumbmice/pi-todo-loop/src/index.ts" && \
    goal_source="/opt/codeflare/pi-agent/npm/node_modules/@narumitw/pi-goal/src/index.ts" && \
    plan_source="/opt/codeflare/pi-agent/npm/node_modules/@narumitw/pi-plan-mode/dist/index.ts" && \
    open_tui_source="/opt/codeflare/pi-agent/npm/node_modules/pi-open-tui/extensions/open-tui/index.ts" && \
    evaluate_source="/opt/codeflare/pi-agent/npm/node_modules/pi-evaluate/extensions/evaluate.ts" && \
    codex_fast_source="/opt/codeflare/pi-agent/npm/node_modules/@calesennett/pi-codex-fast/extensions/codex-fast.ts" && \
    subagents_source="/opt/codeflare/pi-agent/npm/node_modules/@gotgenes/pi-subagents/src/index.ts" && \
    mcp_source="/opt/codeflare/pi-agent/npm/node_modules/pi-mcp-adapter/index.ts" && \
    advisor_source="/opt/codeflare/pi-agent/npm/node_modules/@juicesharp/rpiv-advisor/index.ts" && \
    ask_user_source="/opt/codeflare/pi-agent/npm/node_modules/@juicesharp/rpiv-ask-user-question/index.ts" && \
    todo_source="/opt/codeflare/pi-agent/npm/node_modules/@juicesharp/rpiv-todo/index.ts" && \
    todo_completion_source="${todo_source%/*}/completion.ts" && \
    validator_dir=/home/user/.pi/agent/extensions/todo-validator && \
    web_source="/opt/codeflare/pi-agent/npm/node_modules/pi-web-access/dist/index.js" && \
    smart_memory_source="/opt/codeflare/pi-agent/npm/node_modules/pi-smart-memory/dist/extension.js" && \
    smart_session_source="/opt/codeflare/pi-agent/npm/node_modules/pi-smart-session/dist/extension.js" && \
    smart_compact_source="/opt/codeflare/pi-agent/npm/node_modules/pi-smart-compact/dist/index.js" && \
    context_source="/opt/codeflare/pi-agent/npm/node_modules/context-mode/pi/index.js" && \
    hermes_source="/opt/codeflare/pi-agent/npm/node_modules/pi-hermes-memory/src/index.ts" && \
    set -- "$todo_loop_source" "$goal_source" "$plan_source" "$open_tui_source" "$evaluate_source" "$codex_fast_source" "$subagents_source" "$mcp_source" \
      "$advisor_source" "$ask_user_source" "$todo_source" "$web_source" "$smart_compact_source" "$smart_session_source" "$smart_memory_source" "$context_source" && \
    HOME=/home/user PI_OFFLINE=1 node /opt/codeflare/scripts/verify-pi-lockstep.mjs --verify-jiti-inventory \
      /opt/codeflare/pi-agent/npm/node_modules/@earendil-works/pi-coding-agent/dist/index.js /home/user/.pi/agent "$@" "$hermes_source" && \
    pi_warm=/opt/codeflare/pi-agent/npm/node_modules/.bin/pi && \
    if [ -x /usr/local/bin/pi ]; then pi_warm=/usr/local/bin/pi; fi && \
    hermes_session=hermeswarmer && \
    hermes_store="/home/user/Vault/Memory/Sessions/$hermes_session" && \
    hermes_cache=/home/user/.cache/pi-hermes-memory && \
    hermes_run=/opt/codeflare/jiti-warm-tmp/run && \
    mkdir -p /home/user/.cache && mkdir /home/user/Vault "$hermes_cache" && \
    mkdir -p "$hermes_store/global" "$hermes_store/Projects/workspace" "$hermes_cache/owners" "$hermes_cache/consolidation-locks" "$hermes_run/sync" && \
    touch "$hermes_store/global/USER.md" "$hermes_store/global/MEMORY.md" "$hermes_store/global/failures.md" "$hermes_store/Projects/workspace/MEMORY.md" && \
    ln -s "$hermes_store/Projects" /home/user/.pi/agent/hermes-project-memory && \
    printf '%s\n' "$hermes_session" > "$hermes_store/session-id" && \
    printf 'direct:%s\n' "$hermes_session" > "$hermes_run/sync/hermes-ready" && \
    printf '{"memoryMode":"policy-only","lazyInitialization":true,"memoryDir":"%s/global","projectsMemoryDir":"hermes-project-memory"}\n' "$hermes_store" > /home/user/.pi/agent/hermes-memory-config.json && \
    TMPDIR=/opt/codeflare/jiti-warm-tmp HOME=/home/user PI_CODING_AGENT_DIR=/home/user/.pi/agent PI_OFFLINE=1 PI_SKIP_VERSION_CHECK=1 \
      SESSION_ID="$hermes_session" CODEFLARE_RUNTIME_ROOT="$hermes_run" CODEFLARE_HERMES_PERSISTENCE=new \
      node /opt/codeflare/scripts/verify-pi-lockstep.mjs --warm-jiti-entrypoints \
      "$pi_warm" /opt/codeflare/jiti-warm-tmp/jiti "$@" /home/user/.pi/agent/extensions/*.ts \
      "$validator_dir/index.ts" /opt/codeflare/pi-web/handoff-extension.ts \
      --dependencies /home/user/.pi/agent/extensions/transcript-trim/engine.mjs "$hermes_source" "$todo_completion_source" \
      "$validator_dir/packet.ts" && \
    mv /opt/codeflare/jiti-warm-tmp/jiti /opt/codeflare/jiti-cache && \
    test -n "$(ls -A /opt/codeflare/jiti-cache)" && \
    for ext in /home/user/.pi/agent/extensions/*.ts "$validator_dir/index.ts" "$validator_dir/packet.ts" /opt/codeflare/pi-web/handoff-extension.ts; do \
        node /opt/codeflare/scripts/verify-pi-lockstep.mjs --verify-jiti-cache "$ext" /opt/codeflare/jiti-cache || exit 1; \
    done && \
    todo_loop_hit="$(node /opt/codeflare/scripts/verify-pi-lockstep.mjs --verify-jiti-cache "$todo_loop_source" /opt/codeflare/jiti-cache)" && \
    goal_hit="$(node /opt/codeflare/scripts/verify-pi-lockstep.mjs --verify-jiti-cache "$goal_source" /opt/codeflare/jiti-cache)" && \
    plan_hit="$(node /opt/codeflare/scripts/verify-pi-lockstep.mjs --verify-jiti-cache "$plan_source" /opt/codeflare/jiti-cache)" && \
    open_tui_hit="$(node /opt/codeflare/scripts/verify-pi-lockstep.mjs --verify-jiti-cache "$open_tui_source" /opt/codeflare/jiti-cache)" && \
    evaluate_hit="$(node /opt/codeflare/scripts/verify-pi-lockstep.mjs --verify-jiti-cache "$evaluate_source" /opt/codeflare/jiti-cache)" && \
    codex_fast_hit="$(node /opt/codeflare/scripts/verify-pi-lockstep.mjs --verify-jiti-cache "$codex_fast_source" /opt/codeflare/jiti-cache)" && \
    subagents_hit="$(node /opt/codeflare/scripts/verify-pi-lockstep.mjs --verify-jiti-cache "$subagents_source" /opt/codeflare/jiti-cache)" && \
    mcp_hit="$(node /opt/codeflare/scripts/verify-pi-lockstep.mjs --verify-jiti-cache "$mcp_source" /opt/codeflare/jiti-cache)" && \
    rm -rf /opt/codeflare/jiti-warm-tmp /home/user/.pi /home/user/Vault "$hermes_cache" && \
    echo "[Dockerfile] JITI cache reuse verified: local extensions, managed TypeScript packages, and admitted Hermes; context-mode imports natively"

# Hermes launches this worker only when a transcript needs indexing; Pi's
# extension replay does not boot it. Reuse the same image cache and Node worker.
RUN --network=none set -eu; \
    worker_tmp=$(mktemp -d); trap 'rm -rf "$worker_tmp"' EXIT; \
    ln -s /opt/codeflare/jiti-cache "$worker_tmp/jiti"; \
    TMPDIR="$worker_tmp" node /opt/codeflare/scripts/verify-pi-lockstep.mjs --warm-hermes-worker \
      /opt/codeflare/pi-agent/npm/node_modules/pi-hermes-memory/src/handlers/codeflare-live-index-worker.mjs

# Pre-initialize OpenCode's SQLite database to skip Goose migrations on first launch.
# OpenCode stores its DB at ~/.local/share/opencode/opencode.db (XDG data dir) and runs
# schema migrations on every startup. Running `opencode run` at build time triggers the
# migration ("Performing one time database migration") so first interactive launch is fast.
# Unset all provider keys so the migration runs without making an actual LLM call.
# GitHub Actions injects GITHUB_TOKEN which OpenCode would use for GitHub Models.
# Owner decision (image-size): DEACTIVATED — this warm-up baked ~147MB of opencode
# data into the image. OpenCode now runs its one-time DB migration on first launch
# instead. Re-enable by uncommenting the RUN below.
# RUN ANTHROPIC_API_KEY="" OPENAI_API_KEY="" GEMINI_API_KEY="" GITHUB_TOKEN="" \
#     timeout 30 opencode run "hello" 2>&1 || true

# Verify critical tools are installed (including vim→nvim symlink)
RUN git --version && gh --version && rclone --version && node --version && \
    vim --version && \
    which yazi && which lazygit

# Browser shims: force CLI tools to fall back to displaying auth URLs as text.
# Claude Code checks BROWSER env var; OpenCode/Bun use xdg-open directly.
# When these shims exit 1, the CLIs print the URL as plain text in the PTY,
# where the xterm.js link provider detects and makes it clickable.
# (OSC 8 hyperlinks don't work here because CLIs spawn BROWSER/xdg-open as a
# child process and capture stdout -- the output never reaches the PTY.)
RUN printf '#!/bin/bash\nexit 1\n' > /usr/local/bin/open-url && \
    chmod +x /usr/local/bin/open-url && \
    printf '#!/bin/bash\nexit 1\n' > /usr/local/bin/xdg-open-shim && \
    chmod +x /usr/local/bin/xdg-open-shim && \
    ln -sf /usr/local/bin/xdg-open-shim /usr/bin/xdg-open
ENV BROWSER=/usr/local/bin/open-url

# Codeflare's non-agent welcome surface is available for every fixed inventory.
# It is packaged as owned extension code without modifying code-server or Code OSS.
COPY --from=openvscode-agent-sidebar-builder /out/welcome /opt/code-server/lib/vscode/extensions/codeflare-welcome
RUN test -f /opt/code-server/lib/vscode/extensions/codeflare-welcome/dist/welcome-extension.cjs && \
    chmod -R a-w /opt/code-server/lib/vscode/extensions/codeflare-welcome

# Merge only the source-dependent sidebar, Pi/empty inventories and pin metadata.
# The Claude payload was installed/shared earlier and is absent from this output.
COPY --from=openvscode-agent-inventories /out/openvscode /opt/codeflare/openvscode

# Official Claude sessions use an isolated config projection. Managed settings
# and hooks remain root-owned; terminal history and runtime state are never
# copied into the projection.
COPY openvscode/claude/managed-settings.mjs \
     openvscode/claude/prepare-sidebar-config.mjs \
     openvscode/claude/prepare-sidebar-config.sh \
     openvscode/claude/sidebar-settings.json \
     /opt/codeflare/openvscode/claude/
RUN mkdir -p /etc/codeflare/claude-sidebar && \
    cp /opt/codeflare/openvscode/claude/sidebar-settings.json /etc/codeflare/claude-sidebar/settings.json && \
    chmod 0555 /opt/codeflare/openvscode/claude/prepare-sidebar-config.sh && \
    find /opt/codeflare/openvscode/claude -type f ! -name prepare-sidebar-config.sh -exec chmod 0444 {} + && \
    chmod 0555 /opt/codeflare/openvscode/claude /etc/codeflare/claude-sidebar && \
    chmod 0444 /etc/codeflare/claude-sidebar/settings.json && \
    cmp /opt/codeflare/openvscode/claude/sidebar-settings.json /etc/codeflare/claude-sidebar/settings.json

COPY scripts/ci/smoke-openvscode-sidebar-image.mjs /opt/codeflare/openvscode/smoke-openvscode-sidebar-image.mjs
COPY scripts/browser-ide-ui-state.py scripts/browser-ide-extensions.py /opt/codeflare/openvscode/
COPY openvscode/extension-persistence-policy.json /opt/codeflare/openvscode/extension-persistence-policy.json
RUN chmod 0444 /opt/codeflare/openvscode/smoke-openvscode-sidebar-image.mjs \
        /opt/codeflare/openvscode/extension-persistence-policy.json && \
    chmod 0555 /opt/codeflare/openvscode/browser-ide-ui-state.py \
        /opt/codeflare/openvscode/browser-ide-extensions.py

# REQ-STOR-017 / AD90: bake the agent-config seed tree into the image so a Governed Mode
# (R2 SSE-C disabled) container can lay it down locally BEFORE the initial R2 sync — the
# `--checksum` sync then skips the unchanged seed files and transfers only user deltas.
# Derived in-image from the COMMITTED, freshness-enforced src/lib/agent-seed.generated.ts
# (single source of truth), so this needs no host build ordering and never drifts. Kept
# after expensive runtime dependency/prewarm layers so seed edits retain those caches.
COPY src/lib/agent-seed.generated.ts /opt/codeflare/seed-src/agent-seed.generated.ts
COPY scripts/materialize-agent-seed.mjs /opt/codeflare/seed-src/materialize-agent-seed.mjs
RUN node /opt/codeflare/seed-src/materialize-agent-seed.mjs \
        --seed /opt/codeflare/seed-src/agent-seed.generated.ts \
        --out /opt/codeflare/agent-seed-bake \
    && echo "[Dockerfile] agent-seed bake materialized for default + advanced modes"

# Create workspace directory structure
RUN mkdir -p /app/host

# Copy pre-compiled host server from builder stage
COPY --from=builder /app/host/node_modules /app/host/node_modules
COPY --from=builder /app/host/dist /app/host/dist
COPY host/package.json /app/host/
COPY --from=builder /opt/codeflare/pi-web /opt/codeflare/pi-web
COPY --chmod=0555 image/pi-web/codeflare-chrome/ /opt/codeflare/pi-web/codeflare-chrome/
COPY --chmod=0555 image/pi-web/codeflare-pi /usr/local/bin/codeflare-terminal-writer
COPY --chmod=0444 image/pi-web/interactive-priority.sh image/pi-web/native-preflight.mjs image/pi-web/warm-compile-cache.mjs scripts/ci/smoke-pi-web-handoff.mjs /opt/codeflare/pi-web/
# The read-only file COPY above also sets the destination directory mode.
# Restore directory traversal without changing any installed file's permissions.
# Bake the installed stock services at their runtime paths, without a user profile or writer.
RUN --network=none chmod 0755 /opt/codeflare/pi-web && \
    if node /opt/codeflare/scripts/coding-agent-selection.mjs has "$CODEFLARE_CODING_AGENTS" pi; then \
      chrome=/opt/codeflare/pi-web/codeflare-chrome/browser && \
      /opt/codeflare/npm-tools/node_modules/.bin/esbuild "$chrome/index.js" --bundle --format=esm --outfile=/tmp/codeflare-chrome.js && \
      install -m 0555 /tmp/codeflare-chrome.js "$chrome/index.js" && rm /tmp/codeflare-chrome.js && \
      node /opt/codeflare/pi-web/warm-compile-cache.mjs; \
    fi

# Copy entrypoint script and its phase-oriented Vault compaction helper.
COPY entrypoint.sh /entrypoint.sh
COPY --chmod=0444 image/r2-restore-quarantine.mjs /opt/codeflare/scripts/
COPY --chmod=0555 scripts/restore-operator-attachments.mjs scripts/materialize-operator-inputs.mjs /opt/codeflare/scripts/
# Host-only fixed packet script and its adjacent evidence module; never sourced from a candidate checkout.
COPY --chmod=0555 preseed/agents/claude/skills/review-scope/scripts/build-review-packet.mjs preseed/agents/claude/skills/review-scope/scripts/lane-evidence.mjs /opt/codeflare/operator-approved-packet/
COPY transcript-retention.mjs /transcript-retention.mjs
COPY --chmod=0555 scripts/query_graph.py /opt/codeflare/scripts/
COPY --chmod=0755 scripts/compact-session-captures.mjs /opt/codeflare/scripts/compact-session-captures.mjs
RUN chmod +x /entrypoint.sh /transcript-retention.mjs && echo "Build timestamp $(date)" > /build-timestamp.txt

# Qualify the Node 26-produced bundle on its declared Node 22 baseline.
# The mounted interpreter is not installed into or shipped by the runtime image.
RUN --mount=from=openvscode-agent-sidebar-dependencies,source=/usr/local/bin/node,target=/tmp/codeflare-sidebar-node22,ro \
    /tmp/codeflare-sidebar-node22 /opt/codeflare/openvscode/smoke-openvscode-sidebar-image.mjs --verify-sidebar-runtime

# Reset working directory
WORKDIR /

# Expose port 8080: Terminal server (handles WebSocket + health/metrics)
EXPOSE 8080

# Graceful shutdown
STOPSIGNAL SIGINT

# Run as root by design. SAST-false-positive: rclone FUSE mount, runtime tool
# installation (locked agent CLIs), and user workspace access all
# require root throughout the container lifetime, not just during init. The
# security boundary is network isolation via the Durable Object proxy: only
# the DO can reach port 8080, and the per-DO container auth token validates
# every proxied request.
ENTRYPOINT ["/entrypoint.sh"]
