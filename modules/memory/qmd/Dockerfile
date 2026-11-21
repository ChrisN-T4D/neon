# The memory module's search: qmd (keyword + vector search over the vault, served as MCP). Pinned like the lab's.
# Its embedding models (about 2 GB) are downloaded into the data volume the first time it indexes.
FROM node:24-slim
RUN npm install -g @tobilu/qmd@2.8.3 && npm cache clean --force
ARG NEON_UID=1000
RUN userdel -r node 2>/dev/null || true; useradd -m -u "${NEON_UID}" qmd && mkdir -p /data /signal /docs && chown qmd:qmd /data /signal /docs
COPY entrypoint.sh /usr/local/bin/qmd-entrypoint
USER qmd
ENV HOME=/data/home
EXPOSE 8995
ENTRYPOINT ["sh", "/usr/local/bin/qmd-entrypoint"]
