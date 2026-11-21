# The Job Board (ai-agent-board, MIT, with Neon's patches) built on the Neon image, which already has node, git, python and the engine CLIs.
# Cards run coding agents on folders in your workspace; this container holds the board's own engine sign-ins and its database, none of Neon's secrets.
FROM neon:local AS board
USER root
WORKDIR /opt/board
COPY app/ ./
RUN npm ci --no-audit --no-fund \
  && npm run build:shared && npm run build:server && npm run build:client \
  && npm cache clean --force \
  && chown -R neon:neon packages/client/dist \
  && mkdir -p packages/client/node_modules/.vite-temp node_modules/.vite-temp && chown neon:neon packages/client/node_modules/.vite-temp node_modules/.vite-temp \
  && rm -rf packages/server/data && ln -s /home/neon/.agentboard/data packages/server/data # uploads and the database live in the board's volume
COPY board_mcp.py /opt/board/board_mcp.py
COPY entrypoint.sh /usr/local/bin/board-entrypoint
RUN chmod 755 /usr/local/bin/board-entrypoint
USER neon
WORKDIR /home/neon
ENTRYPOINT ["tini", "--", "board-entrypoint"]
