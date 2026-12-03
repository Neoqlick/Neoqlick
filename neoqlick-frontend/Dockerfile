# syntax=docker/dockerfile:1

# ---- Dependencies --------------------------------------------------------------------------
FROM node:24-alpine AS deps
WORKDIR /app

COPY package*.json .npmrc ./
RUN npm ci

# ---- Development (docker-compose.yml) ------------------------------------------------------
# The source is bind-mounted over /app and node_modules lives in a named volume, so the image
# only provides Node and a first copy of the dependencies. See docker-compose.yml.
FROM deps AS dev
ENV NODE_ENV=development NEXT_TELEMETRY_DISABLED=1
# Lets the start command detect a changed lockfile and reinstall into the node_modules volume.
# `.next` exists in the image, owned by node, so the named volume mounted over it starts as node's:
# Docker copies the image folder's ownership into a new volume, and a missing folder becomes root's.
RUN cp package-lock.json node_modules/.installed-lock && mkdir -p /app/.next && chown -R node:node /app
USER node
EXPOSE 3000
CMD ["npx", "next", "dev", "--hostname", "0.0.0.0"]

# ---- Build stage ---------------------------------------------------------------------------
FROM deps AS build
ENV NEXT_TELEMETRY_DISABLED=1
# Analytics (optional): pages rendered at build time include the tracker tag when both are set.
ARG UMAMI_URL=""
ARG UMAMI_WEBSITE_ID=""
ENV UMAMI_URL=$UMAMI_URL UMAMI_WEBSITE_ID=$UMAMI_WEBSITE_ID
# Legal pages' owner: the footer of statically rendered pages links to them once it is set.
ARG LEGAL_OWNER_NAME=""
ARG LEGAL_OWNER_TAX_ID=""
ARG LEGAL_OWNER_ADDRESS=""
ENV LEGAL_OWNER_NAME=$LEGAL_OWNER_NAME LEGAL_OWNER_TAX_ID=$LEGAL_OWNER_TAX_ID LEGAL_OWNER_ADDRESS=$LEGAL_OWNER_ADDRESS

COPY . .
# Public content is fetched at request time (ISR); an unreachable API during the build is fine.
RUN npm run build

# ---- Runtime stage -------------------------------------------------------------------------
# next.config.ts sets `output: 'standalone'`: server.js plus only the files it needs.
FROM node:24-alpine AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /app

COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-3000}/robots.txt" > /dev/null || exit 1

CMD ["node", "server.js"]
