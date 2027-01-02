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

# ---- OpenStreetMap extract tool -------------------------------------------------------------
# Alpine has no osmium-tool package (only libosmium), so the command-line tool is compiled from its
# pinned release (checksum checked) and only the binary and the shared libraries the base image does
# not already have are carried on. The Alpine build packages are not pinned one by one: the mirror
# drops a superseded build, so an exact pin would break the image at the next patch release; what is
# pinned is the tool's version and checksum, and the stage fails unless the binary reports exactly
# that version. The imports' tags-filter and export are the commands used ('OSM import' in the spec).
FROM node:24-alpine AS osmium
ARG OSMIUM_TOOL_VERSION=1.19.0
ARG OSMIUM_TOOL_SHA256=192713eef894735cf2d0dbeed3f8def67c067198e553de01d4a1f14417a64019
RUN find /lib /usr/lib -name '*.so*' | sort > /libs-before \
  && apk add --no-cache cmake make g++ libosmium-dev protozero-dev boost-dev expat-dev zlib-dev \
    bzip2-dev lz4-dev nlohmann-json \
  && wget -q -O /tmp/osmium-tool.tar.gz \
    "https://github.com/osmcode/osmium-tool/archive/refs/tags/v${OSMIUM_TOOL_VERSION}.tar.gz" \
  && echo "${OSMIUM_TOOL_SHA256}  /tmp/osmium-tool.tar.gz" | sha256sum -c - \
  && mkdir /src /src/build \
  && tar xzf /tmp/osmium-tool.tar.gz -C /src --strip-components=1 \
  && cd /src/build \
  && cmake .. -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=OFF > /dev/null \
  && make -j"$(nproc)" \
  && strip src/osmium \
  && ./src/osmium --version | head -1 | grep -qx "osmium version ${OSMIUM_TOOL_VERSION}" \
  && mkdir -p /out/bin /out/lib \
  && cp src/osmium /out/bin/osmium \
  && for lib in $(ldd /out/bin/osmium | awk '/=>/ {print $3}'); do \
       grep -qx "$lib" /libs-before || cp -L "$lib" /out/lib/; \
     done

# ---- Base of the API images: Node and the osmium command ------------------------------------
FROM node:24-alpine AS node-osmium
COPY --from=osmium /out/lib/ /usr/lib/
COPY --from=osmium /out/bin/osmium /usr/local/bin/osmium
# Fails the build when a shared library is missing.
RUN osmium --version

# ---- Dependencies --------------------------------------------------------------------------
FROM node-osmium AS deps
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
# The place tiles' cache folder and the OSM import's work folder: made here so the volume mounted on it starts out owned by `node`.
RUN mkdir -p /app/swipe-tiles /app/osm-work && chown node:node /app/swipe-tiles /app/osm-work \
  && chmod 700 /app/osm-work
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
FROM node-osmium AS runtime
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
RUN mkdir uploads swipe-uploads cruising-uploads safety-uploads swipe-tiles osm-work live-recordings \
  && chown node:node uploads swipe-uploads cruising-uploads safety-uploads swipe-tiles osm-work live-recordings \
  && chmod 700 osm-work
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
