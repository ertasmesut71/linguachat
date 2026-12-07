# ═══════════════════════════════════════════════
# LinguaChat — Production Dockerfile
# ═══════════════════════════════════════════════

# ─── Stage 1: Dependencies ───
# Reproducible installs: exact versions from the lock files (npm ci), never
# "latest within the semver range" at build time.
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# Vendored packages referenced as file: deps (SheetJS xlsx 0.20.3 — the fixed
# release is published on cdn.sheetjs.com, not npm; vendoring keeps builds offline-safe).
COPY vendor/ ./vendor/
COPY client/package.json client/package-lock.json ./client/
COPY server/db/prisma/schema.prisma ./server/db/prisma/
RUN npm ci
RUN cd client && npm ci

# ─── Stage 2: Generate Prisma client ───
FROM deps AS prisma
COPY server/db/prisma/schema.prisma ./server/db/prisma/
RUN npx prisma generate --schema=server/db/prisma/schema.prisma

# ─── Stage 3: Build client ───
FROM prisma AS builder
COPY client/ ./client/
RUN cd client && npx vite build

# ─── Stage 4: Production ───
FROM node:24-alpine AS runner
RUN apk add --no-cache tini ffmpeg
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=4000

# Production dependencies from the lock file — sharp needs its native platform
# binary, so we cannot use --ignore-scripts here. The prisma CLI is installed too
# (locked as a peer of @prisma/client); the entrypoint runs `prisma migrate deploy`.
COPY package.json package-lock.json ./
COPY vendor/ ./vendor/
# The root postinstall runs `prisma generate` with this schema: copy it first.
COPY server/db/prisma/schema.prisma ./server/db/prisma/
RUN npm ci --omit=dev

# Prisma client + schema (needed for migrations at runtime)
COPY --from=prisma /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=prisma /app/node_modules/@prisma ./node_modules/@prisma
COPY server/db/prisma/ ./server/db/prisma/

# Server source
COPY server/ ./server/

# Built client
COPY --from=builder /app/client/dist ./client/dist

# Entrypoint script
COPY docker-entrypoint.sh ./
RUN chmod +x docker-entrypoint.sh

# Data directory
RUN mkdir -p /app/server/data/uploads /app/logs && chown -R node:node /app

USER node

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -qO- http://localhost:4000/api/health || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["./docker-entrypoint.sh"]
