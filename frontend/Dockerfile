FROM node:22-alpine AS build
WORKDIR /app
COPY frontend/package*.json ./
RUN npm install
COPY frontend/ ./
# MIL-STD-2525 artwork. An unpacked frontend/public/symbology (dev.ps1 symbology) is used as it is.
# Otherwise, with SYMBOLOGY_URL set (the quick start sets it), NASA WorldWind's zip is fetched and
# hash-checked. Unset - the published images and air-gapped builds - the built-in renderer draws.
COPY scripts/index_symbology.mjs /tmp/
ARG SYMBOLOGY_URL=
RUN if [ -n "$SYMBOLOGY_URL" ] && [ ! -f public/symbology/index.json ]; then \
      wget -qO /tmp/sym.zip "$SYMBOLOGY_URL" && \
      echo "69c3c6456a4afc69be457785228755ceb1b9430fbd7e06e4c2d87c101df06079  /tmp/sym.zip" | sha256sum -c - && \
      mkdir -p public/symbology && unzip -q /tmp/sym.zip -d public/symbology && \
      node /tmp/index_symbology.mjs public/symbology && rm /tmp/sym.zip; \
    fi
# vite.config.ts reads ../branding: brand.local wins when present in the build context (git-ignored).
COPY branding /branding
ARG VITE_API_BASE_URL=/
ARG VITE_WS_BASE_URL=
ARG VITE_TEST_HOOKS=
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL VITE_WS_BASE_URL=$VITE_WS_BASE_URL VITE_TEST_HOOKS=$VITE_TEST_HOOKS
RUN npm run build

FROM nginx:1.27-alpine
COPY deployment/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
