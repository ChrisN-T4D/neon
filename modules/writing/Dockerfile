# The Writing module (and, with WB_GRADING=1, Grading): Neon's document workbench. Built on the Neon image (node, python, toolchain).
# Documents live in your workspace (or a WebDAV server); this container holds its own state and none of Neon's secrets.
FROM neon:local AS writing
USER root
WORKDIR /opt/writing
COPY app/ ./
RUN npm ci --no-audit --no-fund && cd web && npx vite build && cd .. && npm prune --omit=dev && npm cache clean --force
COPY entrypoint.sh /usr/local/bin/writing-entrypoint
RUN chmod 755 /usr/local/bin/writing-entrypoint && chown -R root:root /opt/writing && chmod -R a+rX,go-w /opt/writing
USER neon
WORKDIR /home/neon
ENTRYPOINT ["tini", "--", "writing-entrypoint"]
