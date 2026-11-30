# KEX application image.
# git >= 2.38 is required (merge-tree --write-tree); Debian bookworm ships 2.39.
FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates tini \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server ./server
COPY public ./public
COPY runner ./runner

# Unprivileged user; all state lives in the /data volume.
RUN groupadd --system kex && useradd --system --gid kex --home-dir /data --shell /usr/sbin/nologin kex \
 && mkdir -p /data && chown kex:kex /data
USER kex

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    KEX_DATA_DIR=/data \
    KEX_LOG_FORMAT=json

VOLUME ["/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "server/index.js"]
