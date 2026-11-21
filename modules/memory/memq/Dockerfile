# The memory module's write path: memq (propose -> review -> approve/reject, every change a git commit) behind a small MCP server.
# Engines may only propose and list; Neon's server also holds the curator token (review, chat archives, snapshots).
FROM python:3.13-alpine
RUN apk add --no-cache git
ARG NEON_UID=1000
RUN adduser -D -u "${NEON_UID}" memq && mkdir -p /vault /signal && chown memq:memq /vault /signal
COPY memq.py memq_mcp.py entrypoint.sh /app/
USER memq
ENV MEMQ_VAULT=/vault MEMQ_TOKEN_FILE=/run/secrets/memory/mcp_token MEMQ_CURATOR_TOKEN_FILE=/run/secrets/memory/curator_token \
    MEMQ_REINDEX="touch /signal/reindex" PYTHONUNBUFFERED=1
EXPOSE 8951
ENTRYPOINT ["sh", "/app/entrypoint.sh"]
