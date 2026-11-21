# The maintenance channel: Omnigent (server + host, Apache-2.0, by Databricks) with its own Claude Code, Codex and OpenCode.
# Deliberately NOT built on neon:local, so a broken Neon image cannot take the way in for repairs down with it.
# Omnigent 0.20 supports OpenCode >=1.17.7,<1.19.0 and its native terminals need tmux 3.3+ (bookworm has 3.3a).
# Keep the CLI versions here in step with docker/Dockerfile.
FROM ghcr.io/astral-sh/uv:0.13.6 AS uv

FROM node:22-bookworm-slim
ARG NEON_UID=1000
ARG CLAUDE_CODE_VERSION=2.1.329
ARG CODEX_VERSION=0.165.0
ARG OPENCODE_VERSION=1.18.35
ARG OMNIGENT_VERSION=0.20.0

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl git tini python3 less jq ripgrep procps openssh-client tree file tmux \
  && rm -rf /var/lib/apt/lists/*
COPY --from=uv /uv /usr/local/bin/uv

ENV NPM_CONFIG_UPDATE_NOTIFIER=false
RUN npm install -g --prefix /opt/engines --no-audit --no-fund \
      "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" "@openai/codex@${CODEX_VERSION}" "opencode-ai@${OPENCODE_VERSION}" \
  && npm cache clean --force

# Omnigent needs Python 3.12+ (Debian's is 3.11): uv brings its own interpreter, kept in the image.
ENV UV_PYTHON_INSTALL_DIR=/opt/uv-python UV_TOOL_DIR=/opt/uv-tools UV_TOOL_BIN_DIR=/usr/local/bin
RUN uv tool install --python 3.13 "omnigent==${OMNIGENT_VERSION}" && omnigent --version && rm -rf /root/.cache

RUN userdel -r node 2>/dev/null || true && useradd -m -u "${NEON_UID}" -s /bin/bash maint
COPY neon-maint /usr/local/bin/neon-maint
COPY AGENTS.md /opt/maintenance/AGENTS.md
COPY entrypoint.sh /usr/local/bin/maintenance-entrypoint
RUN chmod 755 /usr/local/bin/neon-maint /usr/local/bin/maintenance-entrypoint && chmod 644 /opt/maintenance/AGENTS.md

USER maint
ENV HOME=/home/maint LANG=C.UTF-8 PATH=/opt/engines/bin:/usr/local/bin:/usr/bin:/bin \
    OMNIGENT_ANALYTICS=0 DO_NOT_TRACK=1
WORKDIR /home/maint
EXPOSE 6767
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s CMD curl -fsS -o /dev/null http://127.0.0.1:6767/health || exit 1
ENTRYPOINT ["tini", "--", "maintenance-entrypoint"]
