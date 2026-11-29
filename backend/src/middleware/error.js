'use strict';
const { ZodError } = require('zod');
const logger = require('../lib/logger');
const { AppError } = require('../lib/response');

const notFound = (req, res) =>
  res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Route not found' } });

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  if (err instanceof ZodError) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Invalid input', details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) },
    });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ success: false, error: { code: 'PAYLOAD_TOO_LARGE', message: 'Payload too large' } });
  }
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ success: false, error: { code: 'BAD_JSON', message: 'Malformed JSON body' } });
  }
  if (err.expose && err.status && err.status < 500) {
    return res.status(err.status).json({ success: false, error: { code: err.code || 'BAD_REQUEST', message: err.message, details: err.details } });
  }
  // Our own AppErrors with 5xx (e.g. 503 MAPS_UNAVAILABLE) carry safe, hand-written messages.
  if (err instanceof AppError && err.status >= 500 && err.status < 600) {
    logger.warn({ code: err.code, reqId: req.id }, 'service error');
    return res.status(err.status).json({ success: false, error: { code: err.code, message: err.message, requestId: req.id } });
  }
  // Unknown/5xx: log full detail server-side, return generic message (no stack, no SQL).
  logger.error({ err, reqId: req.id }, 'unhandled error');
  return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Something went wrong', requestId: req.id } });
}

module.exports = { notFound, errorHandler };
