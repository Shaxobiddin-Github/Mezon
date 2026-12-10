# syntax=docker/dockerfile:1
# C26 cloud kassa ("kompyutersiz rejim"): the shop's hub on the server, one container per shop.
# Debian (glibc) on purpose: better-sqlite3 and argon2 ship ready binaries for it.
FROM node:25-bookworm-slim AS builder

WORKDIR /app

RUN corepack enable && corepack prepare pnpm@12.18.0 --activate
ENV npm_config_manage_package_manager_versions=false

COPY . .

RUN pnpm install --frozen-lockfile
RUN pnpm exec turbo run build --filter=@mezon/hub...
# Keep only what the hub needs at run time.
RUN pnpm --filter @mezon/hub deploy --prod --legacy /out

FROM node:25-bookworm-slim AS kassa

WORKDIR /app
ENV NODE_ENV=production

COPY --from=builder /out /app

# The database lives here; mount a volume (one per shop).
RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]
USER node

# Terminal listener (plain HTTP on the private network; TLS ends at Cloudflare / Caddy).
EXPOSE 47821

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:47821/lan/hello').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

CMD ["node", "dist/cloud-kassa-main.js"]
