# AnYclean API and dispatcher panel. Build from the repository root (the server imports ../shared):
#   docker build -f server/Dockerfile -t havaqarar-api .
# deploy/docker-compose.yml does this for you.

FROM node:26-bookworm-slim AS build
# better-sqlite3 compiles itself when no ready-made binary fits this Node version.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci
COPY shared /app/shared
COPY server/tsconfig.json ./
COPY server/src ./src
COPY server/scripts ./scripts
# One JavaScript file per entry point (shared code included); packages stay in node_modules.
RUN npx esbuild src/index.ts scripts/dispatch.ts scripts/seed.ts scripts/photos.ts \
      --bundle --platform=node --format=esm --packages=external --outbase=. --outdir=dist \
  && npm prune --omit=dev

FROM node:26-bookworm-slim
ENV NODE_ENV=production \
    PORT=3000 \
    DB_FILE=/data/havaqarar.db \
    UPLOAD_DIR=/data/uploads
WORKDIR /app
COPY --from=build /app/server/package.json ./
COPY --from=build /app/server/node_modules ./node_modules
COPY --from=build /app/server/dist ./dist
# The database and photos live on a volume, owned by the unprivileged "node" user (uid 1000).
# npm isn't needed to run the server; removing it drops its bundled packages and their security holes (Trivy).
RUN mkdir -p /data && chown node:node /data \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /opt/yarn* /usr/local/bin/yarn /usr/local/bin/yarnpkg
VOLUME /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/src/index.js"]
