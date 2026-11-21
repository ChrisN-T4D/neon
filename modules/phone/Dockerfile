# The phone gateway (modules/phone): the phone's own secure link (pairing by a one-time code, a key kept in the phone's Keystore),
# its tool tiers and tap-to-confirm, and the MCP endpoint Neon uses. Runs as an unprivileged user; state lives in a volume.
FROM python:3.13-slim
COPY --from=ghcr.io/astral-sh/uv:0.13.6 /uv /usr/local/bin/uv
# The installing user's uid, like the neon image: setup writes the secret files as that user, readable by that uid only.
ARG NEON_UID=1000
RUN useradd --create-home --uid "${NEON_UID}" phone
WORKDIR /opt/phone-gateway
COPY gateway/pyproject.toml gateway/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY gateway/ ./
RUN uv sync --frozen --no-dev && chown -R phone:phone /opt/phone-gateway && mkdir -p /data && chown phone:phone /data && chmod 700 /data
COPY entrypoint.sh /usr/local/bin/phone-entrypoint
USER phone
ENV PHONE_GATEWAY_CONFIG=/data/config PHONE_GATEWAY_STATE=/data/state PATH=/opt/phone-gateway/.venv/bin:$PATH
EXPOSE 11410
ENTRYPOINT ["sh", "/usr/local/bin/phone-entrypoint"]
