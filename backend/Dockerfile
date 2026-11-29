FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY . .
RUN mkdir -p storage/private && chown -R node:node storage
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:4000/api/health || exit 1
# Migrations run on start (idempotent). Seeds are run manually once: see README.
# Knex CLI is invoked directly (not via npx) because the container filesystem is read-only.
CMD ["sh", "-c", "node node_modules/knex/bin/cli.js --knexfile knexfile.js migrate:latest && node src/server.js"]
