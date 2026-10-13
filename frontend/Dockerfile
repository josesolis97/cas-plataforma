# Static build of the frontend served by nginx, which also proxies /api (HTTP + WebSocket)
# to Traccar so the session cookie stays on the same origin, and /nominatim/reverse to the
# self-hosted Nominatim for reverse geocoding.

FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# VITE_* variables are baked in at build time
ARG VITE_THIRD_PARTY_TILES=true
ARG VITE_GOOGLE_MAPS_KEY=
ARG VITE_MAPTILER_KEY=
ARG VITE_WHATSAPP=
ENV VITE_THIRD_PARTY_TILES=$VITE_THIRD_PARTY_TILES \
    VITE_GOOGLE_MAPS_KEY=$VITE_GOOGLE_MAPS_KEY \
    VITE_MAPTILER_KEY=$VITE_MAPTILER_KEY \
    VITE_WHATSAPP=$VITE_WHATSAPP
RUN npm run build

FROM nginx:1.29-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY nginx/cloudflare-ips.conf /etc/nginx/cloudflare-ips.conf
COPY --from=build /app/dist /usr/share/nginx/html
