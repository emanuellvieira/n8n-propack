# ============================================================================
# n8n-propack — Multi-stage Docker build
# ============================================================================

# ---------------------------------------------------------------------------
# Stage 1: Build
# ---------------------------------------------------------------------------
FROM node:26-alpine AS builder

WORKDIR /app

# Install dependencies first (layer cache)
COPY package.json package-lock.json* ./
RUN npm ci

# Copy source and build
COPY tsconfig.json ./
COPY src/ ./src/
RUN npm run build

# Prune dev dependencies for a smaller production image
RUN npm prune --production && \
    rm -rf src/ tsconfig.json .npm

# ---------------------------------------------------------------------------
# Stage 2: Runtime
# ---------------------------------------------------------------------------
FROM node:26-alpine

# Install curl for health checks
RUN apk add --no-cache curl

# Create non-root user
RUN addgroup -S propack && adduser -S propack -G propack

WORKDIR /app

# Copy built artifacts and production dependencies
COPY --from=builder --chown=propack:propack /app/dist ./dist
COPY --from=builder --chown=propack:propack /app/node_modules ./node_modules
COPY --from=builder --chown=propack:propack /app/package.json ./

# Create data directory for SQLite persistence
RUN mkdir -p /data && chown -R propack:propack /data

# Default environment
ENV NODE_ENV=production
ENV QUEUE_BACKEND=sqlite
ENV PROPACK_PORT=3500

# Point SQLite to the persistent volume
ENV QUEUE_SQLITE_PATH=/data/queue.sqlite

EXPOSE 3500

# Health check — hit the /health endpoint every 30s
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -sf http://localhost:3500/health || exit 1

USER propack

VOLUME ["/data"]

CMD ["node", "dist/index.js"]
