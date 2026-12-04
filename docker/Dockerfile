# Neon: one image for every role (server, engines, workspace, sandbox, browser): the shell server, the three engine CLIs,
# ttyd + tmux for the terminal, Playwright's headless Chromium, and a toolchain for the workspace and the sandbox. Build from the repo root: docker compose build.
FROM node:22-bookworm-slim

ARG NEON_UID=1000
ARG CLAUDE_CODE_VERSION=2.1.329
ARG CODEX_VERSION=0.165.0
ARG OPENCODE_VERSION=2.4.2
ARG QWEN_VERSION=0.28.7
ARG CODEBASE_MEMORY_VERSION=0.11.0
ARG REA_AGENTS_VERSION=6.10.1
ARG TTYD_VERSION=1.7.7

# Tools Neon's commands and its sandbox rely on: util-linux (unshare, mount), git, tmux, python and a compiler for sandbox experiments.
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl git tmux util-linux procps less jq ripgrep file tree openssh-client \
      python3 python3-venv python3-pip build-essential tini locales \
      dbus gnome-keyring \
  && rm -rf /var/lib/apt/lists/* \
  && sed -i 's/^# *en_US.UTF-8/en_US.UTF-8/' /etc/locale.gen && locale-gen

# ttyd: a static release build (the Debian package is older and lacks UNIX-socket listening).
RUN arch="$(uname -m)" && case "$arch" in x86_64) t=x86_64 ;; aarch64) t=aarch64 ;; *) echo "unsupported arch $arch" && exit 1 ;; esac \
  && curl -fsSL -o /usr/local/bin/ttyd "https://github.com/tsl0922/ttyd/releases/download/${TTYD_VERSION}/ttyd.${t}" \
  && chmod 755 /usr/local/bin/ttyd && ttyd --version

# The engine CLIs live in the image (/opt/engines), not in the home volume, so rebuilding the image upgrades them.
ENV NPM_CONFIG_UPDATE_NOTIFIER=false
RUN npm install -g --prefix /opt/engines --no-audit --no-fund \
      "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" "@openai/codex@${CODEX_VERSION}" "@opencode/cli@${OPENCODE_VERSION}" \
      "@qwen-code/qwen-code@${QWEN_VERSION}" "codebase-memory-mcp@${CODEBASE_MEMORY_VERSION}" "rea-agents@${REA_AGENTS_VERSION}" \
  && npm cache clean --force

# The Antigravity CLI (agy): a standalone binary with no npm package. Google's own installer fetches the latest release from its manifest and
# checks its SHA-512 (it has no version pin). Its shell-profile step writes into a throwaway HOME. Runs keep it from self-updating
# (AGY_CLI_DISABLE_AUTO_UPDATE, set by engines/agent.mjs), so a rebuild is what upgrades it. --build-arg AGY=0 leaves it out.
ARG AGY=1
RUN if [ "$AGY" = 1 ]; then curl -fsSL https://antigravity.google/cli/install.sh | HOME=/tmp/agy-home bash -s -- --dir /opt/engines/bin \
      && rm -rf /tmp/agy-home && chmod 755 /opt/engines/bin/agy && /opt/engines/bin/agy --version; fi

# The user Neon runs as. The node image's own uid-1000 user is removed so neon can take the uid of the person who owns ./workspace.
RUN userdel -r node 2>/dev/null || true \
  && useradd -m -u "${NEON_UID}" -s /bin/bash neon \
  && mkdir -p /sandbox /run/neon-term /run/neon-instructions /run/neon-signal /run/neon-docs && chown neon:neon /sandbox /run/neon-term /run/neon-instructions /run/neon-signal /run/neon-docs && chmod 700 /sandbox /run/neon-term && chmod 755 /run/neon-instructions

WORKDIR /opt/neon
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
# Chromium for the browser add-on (headless shell only; the full build needs desktop libraries).
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
RUN node node_modules/playwright-core/cli.js install --with-deps chromium-headless-shell && rm -rf /var/lib/apt/lists/*
# OCR for scanned PDFs and pictures (the `ocr` role only ever runs these): Poppler draws a page, Tesseract reads it. English is installed; to read more languages
# build with --build-arg OCR_LANGS="eng deu fra" (Debian's tesseract-ocr-<code> packages). A late layer, so the layers above stay cached.
ARG OCR_LANGS="eng"
RUN apt-get update && apt-get install -y --no-install-recommends zip unzip poppler-utils tesseract-ocr $(for l in ${OCR_LANGS}; do printf 'tesseract-ocr-%s ' "$l"; done) \
  && rm -rf /var/lib/apt/lists/*
COPY contract ./contract
COPY app ./app
COPY modules ./modules
COPY docker/entrypoint.sh /usr/local/bin/neon-entrypoint
COPY docker/link-instructions.sh /usr/local/bin/neon-link-instructions
RUN chmod 755 /usr/local/bin/neon-entrypoint && chown -R root:root /opt/neon && chmod -R a+rX,go-w /opt/neon \
  && ln -s /opt/neon/app/bin/ask-local /usr/local/bin/ask-local \
  && node /opt/neon/app/tools/mcp-catalogs.mjs /opt/neon/mcp-catalogs   # the tool lists of the workspace's local MCP servers (REA, Codebase Memory)

USER neon
ENV HOME=/home/neon LANG=en_US.UTF-8 \
    PATH=/opt/engines/bin:/usr/local/bin:/usr/bin:/bin \
    NEON_ENGINE_MODULES=/opt/engines/lib/node_modules \
    NEON_CONFIG=/home/neon/.config/neon NEON_DATA=/home/neon/.local/share/neon NEON_WORKSPACE=/home/neon/workspace
WORKDIR /home/neon
EXPOSE 8791
# NEON_ROLE picks what this container runs (docker/entrypoint.sh): server, engines, workspace, sandbox, browser, ocr.
ENV NEON_ROLE=server
ENTRYPOINT ["tini", "--", "neon-entrypoint"]
