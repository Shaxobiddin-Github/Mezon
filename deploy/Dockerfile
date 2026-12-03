# syntax=docker/dockerfile:1
# v1: the whole workspace is copied (see .dockerignore) so the cloud's workspace dependencies are
# always present; only the cloud API and the admin cabinet are built.
FROM node:24-alpine AS builder

WORKDIR /app

RUN corepack enable && corepack prepare pnpm@12.18.0 --activate
# corepack already provides the pinned pnpm: do not let pnpm download its own binary again.
ENV npm_config_manage_package_manager_versions=false

COPY . .

RUN pnpm install --frozen-lockfile
RUN pnpm exec turbo run build --filter=@mezon/cloud... --filter=@mezon/admin...

# Cloud API runtime
FROM node:24-alpine AS runner

WORKDIR /app

RUN corepack enable && corepack prepare pnpm@12.18.0 --activate
ENV npm_config_manage_package_manager_versions=false

ENV NODE_ENV=production
ENV PORT=4000
ENV HOST=0.0.0.0

# The API never writes to its own files: it runs as the unprivileged `node` user and /app stays
# owned by root, so a bug in the API cannot change the code it runs. The CLI commands run with
# node too (`node apps/cloud/dist/cli/create-org.js ...`); pnpm in this image needs root
# (`docker compose run --rm --user root ...`).
USER node

COPY --from=builder /app /app

EXPOSE 4000

# node directly, not `pnpm start`: corepack keeps only pnpm's launcher in the image, and on every
# container start pnpm fetched its real binary from registry.npmjs.org (slow start, and no start at
# all when the registry was unreachable). pnpm stays in the image for the manual CLI commands.
CMD ["node", "apps/cloud/dist/index.js"]

# HTTPS entry: the admin cabinet (static) and the API on ONE origin (the cabinet calls the API with
# relative URLs and its refresh cookie is SameSite=Strict).
FROM caddy:2-alpine AS web

COPY --from=builder /app/apps/admin/dist /srv/admin
COPY deploy/Caddyfile /etc/caddy/Caddyfile
