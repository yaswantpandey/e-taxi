'use strict';
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { ok } = require('../../lib/response');
const { validate } = require('../../middleware/validate');
const s = require('./schemas');

const perUser = (limit, code) =>
  rateLimit({
    windowMs: 60 * 1000, limit, standardHeaders: 'draft-7', legacyHeaders: false,
    keyGenerator: (req) => `${req.user.role}:${req.user.id}`,
    handler: (req, res) => res.status(429).json({ success: false, error: { code, message: 'Too many requests. Slow down a little.' } }),
  });
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

// Passenger: place search, reverse geocode, fare rates and estimate. Clients never call OSM directly,
// so the server controls throttling, caching and the User-Agent required by OSM policy.
function createPassengerMapsRouter({ maps, fareService }) {
  const r = express.Router();
  r.get('/places/search', perUser(30, 'RATE_LIMITED_SEARCH'), validate(s.search, 'query'), wrap(async (req, res) => {
    const { q, lat, lng } = req.valid.query;
    const near = lat !== undefined && lng !== undefined ? { lat, lng } : undefined;
    ok(res, { items: await maps.search(q, near) });
  }));
  r.get('/places/reverse', perUser(30, 'RATE_LIMITED_SEARCH'), validate(s.reverse, 'query'), wrap(async (req, res) => {
    ok(res, { place: await maps.reverse(req.valid.query.lat, req.valid.query.lng) });
  }));
  r.get('/fare/rates', wrap(async (req, res) => ok(res, await fareService.publicRates())));
  r.post('/fare/estimate', perUser(20, 'RATE_LIMITED_ESTIMATE'), validate(s.estimate), wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    ok(res, await fareService.estimate(req.user, req.valid.body));
  }));
  return r;
}

// Captain: place search (destination filter) and navigation route (to pickup / to drop). Not a fare calculation.
// With rideId (own ride, STARTED) the not-yet-reached stops are routed as waypoints.
function createCaptainMapsRouter({ maps, rideService }) {
  const r = express.Router();
  r.get('/places/search', perUser(30, 'RATE_LIMITED_SEARCH'), validate(s.search, 'query'), wrap(async (req, res) => {
    const { q, lat, lng } = req.valid.query;
    const near = lat !== undefined && lng !== undefined ? { lat, lng } : undefined;
    ok(res, { items: await maps.search(q, near) });
  }));
  r.get('/navigation/route', perUser(60, 'RATE_LIMITED_ROUTE'), validate(s.navRoute, 'query'), wrap(async (req, res) => {
    const q = req.valid.query;
    const via = q.rideId ? await rideService.remainingStops(req.user, q.rideId) : [];
    ok(res, await maps.route({ lat: q.fromLat, lng: q.fromLng }, { lat: q.toLat, lng: q.toLng }, { forRide: false, via }));
  }));
  return r;
}

module.exports = { createPassengerMapsRouter, createCaptainMapsRouter };
