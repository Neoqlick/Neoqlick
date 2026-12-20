# syntax=docker/dockerfile:1

# ---- Country database ----------------------------------------------------------------------
# DB-IP "IP to Country Lite" (CC BY 4.0, attribution on the legal pages): free, no account or key.
# The pinned month and its checksum change together in the monthly refresh; a mismatch or a file
# that is gone fails the build.
FROM node:24-alpine AS geoip
ARG GEOIP_MONTH=2026-12
ARG GEOIP_SHA256=377db6bea7629904eace4bfc84291d1bf9008bc05c71a1b24af2ffa37b10c521
RUN mkdir /geoip \
  && wget -q -O /geoip/db.gz "https://download.db-ip.com/free/dbip-country-lite-${GEOIP_MONTH}.mmdb.gz" \
  && echo "${GEOIP_SHA256}  /geoip/db.gz" | sha256sum -c - \
  && gunzip -c /geoip/db.gz > /geoip/dbip-country-lite.mmdb \
  && rm /geoip/db.gz

# ---- Dependencies --------------------------------------------------------------------------
FROM node:24-alpine AS deps
WORKDIR /app

COPY package*.json .npmrc ./
RUN npm ci

# ---- Development (docker-compose.yml) ------------------------------------------------------
# The source is bind-mounted over /app and node_modules lives in a named volume, so the image
# only provides Node and a first copy of the dependencies. See docker-compose.yml.
FROM deps AS dev
ENV NODE_ENV=development
# ffmpeg/ffprobe for Cruising's videos, as in production.
RUN apk add --no-cache ffmpeg
# Outside /app: the bind mount in development does not hide it.
COPY --from=geoip /geoip/dbip-country-lite.mmdb /opt/geoip/dbip-country-lite.mmdb
# Lets the start command detect a changed lockfile and reinstall into the node_modules volume.
RUN cp package-lock.json node_modules/.installed-lock && chown -R node:node /app
# The place tiles' cache folder: made here so the volume mounted on it starts out owned by `node`.
RUN mkdir -p /app/swipe-tiles && chown node:node /app/swipe-tiles
USER node
EXPOSE 4000
CMD ["npm", "run", "dev"]

# ---- Build stage ---------------------------------------------------------------------------
FROM deps AS build

COPY . .
# The generated client lands in src/generated/prisma and is compiled together with the app.
# prisma.config.ts reads DATABASE_URL, which generate doesn't need, so a placeholder is enough.
RUN DATABASE_URL=postgresql://build:build@localhost:5432/build npx prisma generate \
  && npm run build

# NOTE: dev dependencies are intentionally NOT pruned (`npm prune --omit=dev` is skipped).
# The container runs `prisma migrate deploy` on start and the Prisma CLI (`prisma`) and the
# TypeScript config loader it needs are dev dependencies. Keeping them makes the image larger
# but avoids adding extra runtime dependencies or a separate migration image.

# ---- Runtime stage -------------------------------------------------------------------------
FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app

COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/prisma ./prisma
COPY --from=build --chown=node:node /app/prisma.config.ts ./prisma.config.ts
# `prisma db seed` (first admin) runs prisma/seed.ts with tsx and imports the generated client.
COPY --from=build --chown=node:node /app/src/generated ./src/generated

# Uploaded images, Swipe's private photos, Cruising's private media, the safety files (verification
# photos, never backed up) and the place tiles' cache.
# Created here so the volumes mounted on them start out owned by `node`.
RUN mkdir uploads swipe-uploads cruising-uploads safety-uploads swipe-tiles \
  && chown node:node uploads swipe-uploads cruising-uploads safety-uploads swipe-tiles
# ffmpeg/ffprobe for Cruising's videos.
RUN apk add --no-cache ffmpeg
# The video chat's country database (GEOIP_DB_PATH default).
COPY --from=geoip /geoip/dbip-country-lite.mmdb /opt/geoip/dbip-country-lite.mmdb

USER node
EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-4000}/v1/health" > /dev/null || exit 1

# `exec`: Node replaces the shell and is the one that receives SIGTERM (graceful shutdown, 1012).
CMD ["sh", "-c", "npx prisma migrate deploy && exec node dist/main.js"]
