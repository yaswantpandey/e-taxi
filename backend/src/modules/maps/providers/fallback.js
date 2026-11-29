'use strict';
const logger = require('../../../lib/logger');

// Outage errors (provider down / rate limited) move on to the next provider; anything else
// (e.g. 422 NO_ROUTE) is a real answer and is returned as-is.
const isOutage = (e) => !e || !e.status || e.status >= 500;

// Tries providers in order. A provider that just failed is skipped for `cooldownMs`
// (simple circuit breaker) so users don't wait on a timeout for every request.
function createFallback(providers, methods, { cooldownMs = 60 * 1000, now = () => Date.now() } = {}) {
  const list = providers.filter(Boolean);
  const downUntil = new Map();
  const facade = { name: list.map((p) => p.name).join('>') };

  for (const method of methods) {
    facade[method] = async (...args) => {
      const healthy = list.filter((p) => !(downUntil.get(p) > now()));
      const order = healthy.length ? healthy : list; // all tripped: try everything anyway
      let lastErr;
      for (const p of order) {
        try {
          const result = await p[method](...args);
          downUntil.delete(p);
          return result;
        } catch (e) {
          if (!isOutage(e)) throw e;
          lastErr = e;
          downUntil.set(p, now() + cooldownMs);
          logger.warn({ provider: p.name, method, code: e.code }, 'map provider failed, trying fallback');
        }
      }
      throw lastErr;
    };
  }
  return facade;
}

const createFallbackGeocoder = (providers, opts) => createFallback(providers, ['search', 'reverse'], opts);
const createFallbackRouter = (providers, opts) => createFallback(providers, ['route'], opts);

module.exports = { createFallbackGeocoder, createFallbackRouter, isOutage };
