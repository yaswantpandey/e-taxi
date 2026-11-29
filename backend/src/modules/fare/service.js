'use strict';
const jwt = require('jsonwebtoken');
const { computeFare } = require('./engine');
const { AppError } = require('../../lib/response');

const QUOTE_AUD = 'etaxi:fare-quote';
const QUOTE_TTL_SEC = 10 * 60;

// Estimate = OSRM route + active fare config, returned with a signed quote. Phase 5 booking accepts
// only a valid quote, so the booked fare is exactly what the passenger saw and nothing on the
// client (distance, price, config) can be altered.
function createFareService({ fareRepo, maps, config }) {
  const secret = Buffer.from(config.JWT_ACCESS_SECRET, 'base64');

  async function activeConfig() {
    const cfg = await fareRepo.getActiveConfig();
    if (!cfg) throw new AppError(503, 'FARE_CONFIG_MISSING', 'Fares are not configured');
    return cfg;
  }

  async function estimate(user, { pickup, drop, stops = [] }) {
    const [route, cfg] = await Promise.all([maps.route(pickup, drop, { via: stops }), activeConfig()]);
    const fare = computeFare(cfg, route.distanceM, route.durationS);
    const quoteToken = jwt.sign(
      {
        p: [pickup.lat, pickup.lng], d: [drop.lat, drop.lng],
        pa: pickup.address || null, da: drop.address || null,
        dm: fare.distanceM, ds: fare.durationS, f: fare.totalPaise, c: cfg.id,
        // Stops are bound into the signed quote so booking uses exactly the estimated route.
        ...(stops.length ? { s: stops.map((x) => [x.lat, x.lng, x.address || null]) } : {}),
      },
      secret,
      { algorithm: 'HS256', audience: QUOTE_AUD, issuer: 'etaxi-api', subject: user.publicId, expiresIn: QUOTE_TTL_SEC }
    );
    return { fare, route: { distanceM: route.distanceM, durationS: route.durationS, polyline: route.polyline }, quoteToken, expiresIn: QUOTE_TTL_SEC };
  }

  // Used by booking: verifies signature, owner and expiry, then returns the server-side quote values.
  function verifyQuote(user, token) {
    try {
      const q = jwt.verify(token, secret, { algorithms: ['HS256'], audience: QUOTE_AUD, issuer: 'etaxi-api', subject: user.publicId });
      return {
        pickup: { lat: q.p[0], lng: q.p[1], address: q.pa }, drop: { lat: q.d[0], lng: q.d[1], address: q.da },
        distanceM: q.dm, durationS: q.ds, fareConfigId: q.c, estFarePaise: q.f,
        stops: (q.s || []).map(([lat, lng, address]) => ({ lat, lng, address })),
      };
    } catch {
      throw new AppError(409, 'QUOTE_INVALID', 'Your fare estimate has expired. Please get a new estimate.');
    }
  }

  async function publicRates() {
    const c = await activeConfig();
    return {
      currency: c.currency, baseFarePaise: c.base_fare_paise, perKmPaise: c.per_km_paise, perMinPaise: c.per_min_paise,
      minFarePaise: c.min_fare_paise, cancellationFeePaise: c.cancellation_fee_paise, freeCancelWindowSec: c.free_cancel_window_sec,
      surgePricing: false,
    };
  }

  return { estimate, verifyQuote, publicRates, activeConfig };
}

module.exports = { createFareService, QUOTE_AUD };
