'use strict';
const pino = require('pino');

// Redact anything that could carry credentials or PII.
const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'res.headers["set-cookie"]',
      '*.password',
      '*.token',
      '*.idToken',
      '*.refreshToken',
      '*.accessToken',
      '*.otp',
      '*.totp',
      '*.phone',
    ],
    censor: '[REDACTED]',
  },
});

module.exports = logger;
