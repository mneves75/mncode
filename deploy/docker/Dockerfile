# Pure Node/Effect headless mncode server image (no Electron, no Xvfb).
FROM node:24-slim AS base
WORKDIR /app
RUN corepack enable

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json ./apps/server/package.json
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/shared/package.json ./packages/shared/package.json
RUN pnpm install --frozen-lockfile --filter t3...
COPY . .
RUN pnpm --filter t3 build

FROM node:24-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV T3CODE_HOME=/data
ENV MNCODE_SUPERVISOR_MANAGED=1
RUN groupadd --system mncode && useradd --system --gid mncode --home-dir /data --shell /usr/sbin/nologin mncode \
  && mkdir -p /data && chown mncode:mncode /data
COPY --from=build --chown=mncode:mncode /app /app
USER mncode
VOLUME ["/data"]
EXPOSE 3773
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3773/.well-known/t3/environment').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/server/dist/bin.mjs", "serve", "--host", "0.0.0.0", "--port", "3773"]
