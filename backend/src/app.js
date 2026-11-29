'use strict';
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const pinoHttp = require('pino-http');
const { randomUUID } = require('crypto');
const logger = require('./lib/logger');
const { ok } = require('./lib/response');
const { notFound, errorHandler } = require('./middleware/error');
const { mountRoleNamespaces } = require('./routes');
const { createWebhookRouter } = require('./modules/payments/routes');
const { createPublicShareRouter } = require('./modules/safety/routes');
const { createPublicPushConfigRouter } = require('./modules/notifications/routes');

const REQ_ID_RE = /^[\w-]{8,64}$/;

function createApp(config, container) {
  if (!container) container = require('./container').buildContainer(config);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.isProd ? 1 : false);

  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (REQ_ID_RE.test(req.headers['x-request-id'] || '') ? req.headers['x-request-id'] : randomUUID()),
    })
  );
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'same-site' } }));
  app.use(
    cors({
      origin: (origin, cb) => cb(null, !origin || config.CORS_ORIGINS.includes(origin)),
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token', 'Idempotency-Key', 'X-Request-Id'],
      maxAge: 600,
    })
  );
  // Payment webhooks need the raw body for signature verification, so they go before express.json().
  app.use('/api/payments', createWebhookRouter(container));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.get('/api/health', (req, res) => ok(res, { status: 'up' }));

  // Interactive API docs (never in production — enforced by config).
  if (config.docsEnabled) {
    const fs = require('fs');
    const path = require('path');
    const YAML = require('yaml');
    const swaggerUi = require('swagger-ui-express');
    const spec = YAML.parse(fs.readFileSync(path.join(__dirname, '../openapi/openapi.yaml'), 'utf8'));
    app.get('/api/openapi.json', (req, res) => res.json(spec));
    app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(spec, { customSiteTitle: 'E-Taxi API' }));
  }

  // Unauthenticated trip-share view (token is the capability); before the role namespaces.
  app.use('/api/public', createPublicPushConfigRouter(container));
  app.use('/api/public', createPublicShareRouter(container));
  mountRoleNamespaces(app, container);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
