'use strict';
const http = require('http');
const { loadConfig } = require('./config');
const { buildContainer } = require('./container');
const { createApp } = require('./app');
const { attachSockets } = require('./sockets');
const { createMaintenance } = require('./modules/maintenance');
const logger = require('./lib/logger');

const config = loadConfig();
const container = buildContainer(config);
const server = http.createServer(createApp(config, container));
server.headersTimeout = 15000;
server.requestTimeout = 30000;

const { notifier } = attachSockets(server, container);
container.notifier.bind(notifier);

const maintenance = createMaintenance(container.db, { locationRetentionDays: config.LOCATION_RETENTION_DAYS });
maintenance.start();
container.scheduledDispatcher.start();
if (config.isProd && /openstreetmap\.org|project-osrm\.org/.test(`${config.NOMINATIM_BASE_URL} ${config.OSRM_BASE_URL}`)) {
  logger.warn('Using public OSM/OSRM servers in production violates their usage policy; self-host or use a provider');
}

server.listen(config.PORT, () => logger.info({ port: config.PORT }, 'E-Taxi API listening'));

const shutdown = (sig) => {
  logger.info({ sig }, 'shutting down');
  container.scheduledDispatcher.stop();
  maintenance.stop();
  server.close(async () => {
    await require('./db/knex').destroy().catch(() => {});
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
