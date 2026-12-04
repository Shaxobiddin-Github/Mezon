# syntax=docker/dockerfile:1
# The whole workspace is copied into the builder (see .dockerignore) and the cloud API and the admin
# cabinet are built there. The runtime images take only what they run.
FROM node:24-alpine AS builder

WORKDIR /app

RUN corepack enable && corepack prepare pnpm@12.18.0 --activate
# corepack already provides the pinned pnpm: do not let pnpm download its own binary again.
ENV npm_config_manage_package_manager_versions=false

COPY . .

RUN pnpm install --frozen-lockfile
RUN pnpm exec turbo run build --filter=@mezon/cloud... --filter=@mezon/admin...
# The runtime gets the cloud API alone: its build output and production dependencies (the workspace
# packages it imports included, with the migrations of @mezon/db-cloud). No sources of the other
# apps, no dev dependencies, no pnpm.
RUN pnpm --filter=@mezon/cloud deploy --prod --legacy /prod/cloud

# Cloud API runtime
FROM node:24-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=4000
ENV HOST=0.0.0.0

# The API never writes to its own files: it runs as the unprivileged `node` user and /app stays
# owned by root, so a bug in the API cannot change the code it runs. The CLI commands run with
# node too (`node apps/cloud/dist/cli/create-org.js ...`). There is no pnpm in this image.
USER node

# Same path as in the repository, so every documented command keeps working.
COPY --from=builder /prod/cloud /app/apps/cloud

EXPOSE 4000

# node directly: there is no package manager in the image, nothing is fetched at start.
CMD ["node", "apps/cloud/dist/index.js"]

# HTTPS entry: the admin cabinet (static) and the API on ONE origin (the cabinet calls the API with
# relative URLs and its refresh cookie is SameSite=Strict).
FROM caddy:2-alpine AS web

COPY --from=builder /app/apps/admin/dist /srv/admin
COPY deploy/Caddyfile /etc/caddy/Caddyfile
