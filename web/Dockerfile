# Build the SPA once, serve it with unprivileged nginx (no Node at runtime).
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# Public, build-time values only (never put secrets in VITE_* — they ship to browsers).
ARG VITE_GOOGLE_CLIENT_ID
ARG VITE_TILE_URL=https://tile.openstreetmap.org/{z}/{x}/{y}.png
ENV VITE_GOOGLE_CLIENT_ID=$VITE_GOOGLE_CLIENT_ID VITE_TILE_URL=$VITE_TILE_URL
RUN npm run build

FROM nginxinc/nginx-unprivileged:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
