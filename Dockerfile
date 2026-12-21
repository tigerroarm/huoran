# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update \
	&& apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
	&& rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-bookworm-slim AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run plugins:setup && npm run build && node scripts/build-server.mjs

FROM node:22-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production \
	NEXT_TELEMETRY_DISABLED=1 \
	PORT=3000 \
	HOSTNAME=0.0.0.0 \
	LH_DATA_DIR=/data \
	LH_AUTH_FILE=/data/auth.json
RUN groupadd -g 1001 huoran \
	&& useradd -u 1001 -g huoran -m huoran \
	&& mkdir -p /data \
	&& chown huoran:huoran /data
COPY --from=builder --chown=huoran:huoran /app/.next/standalone ./
USER huoran
VOLUME ["/data"]
EXPOSE 3000
CMD ["node", "server.js"]
