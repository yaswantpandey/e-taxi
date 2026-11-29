'use strict';
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { ok } = require('../../lib/response');
const { validate } = require('../../middleware/validate');
const s = require('./schemas');

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const perUser = (windowMs, limit, code) =>
  rateLimit({
    windowMs, limit, standardHeaders: 'draft-7', legacyHeaders: false,
    keyGenerator: (req) => `${req.user.role}:${req.user.id}`,
    handler: (req, res) => res.status(429).json({ success: false, error: { code, message: 'Too many requests. Please wait a moment.' } }),
  });

function createPassengerRidesRouter({ rideService, bookingHooks }) {
  const r = express.Router();
  r.post('/rides', perUser(60 * 1000, 5, 'RATE_LIMITED_BOOKING'), validate(s.book), wrap(async (req, res) =>
    ok(res, await rideService.book(req.user, req.valid.body, bookingHooks), 201)));
  r.get('/rides/active', wrap(async (req, res) => ok(res, { ride: await rideService.activeRide(req.user) })));
  r.get('/rides/:id', validate(s.rideId, 'params'), wrap(async (req, res) => ok(res, await rideService.getRide(req.user, req.valid.params.id))));
  r.post('/rides/:id/cancel', validate(s.rideId, 'params'), validate(s.cancel), wrap(async (req, res) =>
    ok(res, await rideService.cancelByPassenger(req.user, req.valid.params.id, req.valid.body.reason))));
  r.get('/nearby-captains', perUser(60 * 1000, 30, 'RATE_LIMITED'), validate(s.nearby, 'query'), wrap(async (req, res) =>
    ok(res, await rideService.nearbyCaptains(req.valid.query.lat, req.valid.query.lng))));
  return r;
}

function createCaptainRidesRouter({ rideService }) {
  const r = express.Router();
  const otpLimiter = perUser(10 * 60 * 1000, 10, 'RATE_LIMITED_OTP');
  r.get('/offers/current', wrap(async (req, res) => ok(res, { offer: await rideService.currentOffer(req.user) })));
  r.post('/offers/:id/accept', validate(s.offerId, 'params'), wrap(async (req, res) => ok(res, await rideService.acceptOffer(req.user, req.valid.params.id))));
  r.post('/offers/:id/reject', validate(s.offerId, 'params'), wrap(async (req, res) => ok(res, await rideService.rejectOffer(req.user, req.valid.params.id))));
  r.get('/rides/active', wrap(async (req, res) => ok(res, { ride: await rideService.activeRide(req.user) })));
  r.get('/rides/:id', validate(s.rideId, 'params'), wrap(async (req, res) => ok(res, await rideService.getRide(req.user, req.valid.params.id))));
  r.post('/rides/:id/arrived', validate(s.rideId, 'params'), wrap(async (req, res) => ok(res, await rideService.arrived(req.user, req.valid.params.id))));
  r.post('/rides/:id/start', otpLimiter, validate(s.rideId, 'params'), validate(s.start), wrap(async (req, res) =>
    ok(res, await rideService.start(req.user, req.valid.params.id, req.valid.body.otp))));
  r.post('/rides/:id/stops/:index/reached', validate(s.stopParams, 'params'), wrap(async (req, res) =>
    ok(res, await rideService.reachStop(req.user, req.valid.params.id, req.valid.params.index))));
  r.post('/rides/:id/complete', validate(s.rideId, 'params'), wrap(async (req, res) => ok(res, await rideService.complete(req.user, req.valid.params.id))));
  r.post('/rides/:id/cancel', validate(s.rideId, 'params'), validate(s.cancel), wrap(async (req, res) =>
    ok(res, await rideService.cancelByCaptain(req.user, req.valid.params.id, req.valid.body.reason))));
  return r;
}

module.exports = { createPassengerRidesRouter, createCaptainRidesRouter };
