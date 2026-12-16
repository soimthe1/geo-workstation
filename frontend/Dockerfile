FROM node:22-alpine AS build
WORKDIR /app
COPY frontend/package*.json ./
RUN npm install
COPY frontend/ ./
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
