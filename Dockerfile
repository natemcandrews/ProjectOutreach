FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app

# Deps first so a source-only edit doesn't reinstall the tree.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY public ./public

# State lives on a volume, outside the code tree. Owned by `node` so the
# unprivileged runtime user can write it; a fresh named volume inherits this.
ENV DATA_DIR=/data
RUN mkdir -p /data && chown -R node:node /data
VOLUME ["/data"]

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-3000}/healthz" || exit 1

CMD ["node", "src/server.js"]
