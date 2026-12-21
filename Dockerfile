FROM node:22-alpine

LABEL org.opencontainers.image.title="WAPit" \
      org.opencontainers.image.description="Mailpit for WhatsApp: a fake WhatsApp gateway with a web inbox for local development" \
      org.opencontainers.image.source="https://github.com/devlover-xyz/wapit" \
      org.opencontainers.image.url="https://devlover-xyz.github.io/wapit/" \
      org.opencontainers.image.licenses="MIT"

WORKDIR /app
COPY package.json server.js ./
COPY public ./public

ENV PORT=3025 \
    WAPIT_HOST=0.0.0.0 \
    WAPIT_DATA_DIR=/data \
    NODE_ENV=production

RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3025

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -qO- "http://127.0.0.1:${PORT}/health" >/dev/null || exit 1

ENTRYPOINT ["node", "server.js"]
