'use strict';
const express = require('express');
const { z } = require('zod');
const { rateLimit } = require('express-rate-limit');
const { ok } = require('../../lib/response');
const { validate } = require('../../middleware/validate');

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const perUser = (windowMs, limit, code) =>
  rateLimit({
    windowMs, limit, standardHeaders: 'draft-7', legacyHeaders: false,
    keyGenerator: (req) => `${req.user.role}:${req.user.id}`,
    handler: (req, res) => res.status(429).json({ success: false, error: { code, message: 'Too many requests. Please wait a moment.' } }),
  });

const s = {
  rideId: z.object({ id: z.string().uuid() }),
  sos: z.object({ lat: z.number().min(-90).max(90).optional(), lng: z.number().min(-180).max(180).optional() }).strict()
    .refine((b) => (b.lat === undefined) === (b.lng === undefined), { message: 'lat and lng go together' }),
  sosList: z.object({ status: z.enum(['OPEN', 'RESOLVED']).optional() }),
  resolve: z.object({ note: z.string().trim().max(500).optional() }).strict(),
  token: z.object({ token: z.string().max(100) }),
};

function sosRoute(r, safetyService) {
  r.post('/rides/:id/sos', perUser(60 * 1000, 5, 'RATE_LIMITED'), validate(s.rideId, 'params'), validate(s.sos), wrap(async (req, res) =>
    ok(res, await safetyService.raiseSos(req, req.valid.params.id, req.valid.body), 201)));
}

function createPassengerSafetyRouter({ safetyService }) {
  const r = express.Router();
  sosRoute(r, safetyService);
  r.post('/rides/:id/share', perUser(60 * 1000, 10, 'RATE_LIMITED'), validate(s.rideId, 'params'), wrap(async (req, res) =>
    ok(res, await safetyService.createShare(req.user, req.valid.params.id), 201)));
  r.delete('/rides/:id/share', validate(s.rideId, 'params'), wrap(async (req, res) => ok(res, await safetyService.revokeShare(req.user, req.valid.params.id))));
  return r;
}

function createCaptainSafetyRouter({ safetyService }) {
  const r = express.Router();
  sosRoute(r, safetyService);
  return r;
}

function createAdminSafetyRouter({ safetyService }) {
  const r = express.Router();
  const sensitive = rateLimit({
    windowMs: 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false,
    keyGenerator: (req) => `admin:${req.user.id}`,
    handler: (req, res) => res.status(429).json({ success: false, error: { code: 'RATE_LIMITED', message: 'Too many admin actions' } }),
  });
  r.get('/sos', validate(s.sosList, 'query'), wrap(async (req, res) => ok(res, await safetyService.listSos(req.valid.query))));
  r.post('/sos/:id/resolve', sensitive, validate(s.rideId, 'params'), validate(s.resolve), wrap(async (req, res) =>
    ok(res, await safetyService.resolveSos(req, req.valid.params.id, req.valid.body.note))));
  return r;
}

// Public, unauthenticated, IP rate limited. Mounted at /api/public before the role namespaces.
function createPublicShareRouter({ safetyService }) {
  const r = express.Router();
  const ipLimiter = rateLimit({
    windowMs: 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false,
    handler: (req, res) => res.status(429).json({ success: false, error: { code: 'RATE_LIMITED', message: 'Too many requests. Please wait a moment.' } }),
  });
  r.get('/share/:token', ipLimiter, validate(s.token, 'params'), wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    ok(res, await safetyService.publicView(req.valid.params.token));
  }));
  return r;
}

module.exports = { createPassengerSafetyRouter, createCaptainSafetyRouter, createAdminSafetyRouter, createPublicShareRouter, schemas: s };
