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
// Strip control characters; values are rendered as text only.
const text = (max) => z.string().transform((v) => v.replace(/[\u0000-\u001F\u007F]/g, '').trim()).pipe(z.string().min(1).max(max));

const s = {
  place: z.object({
    label: z.enum(['HOME', 'WORK', 'CUSTOM']),
    name: text(60),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    address: text(300).optional(),
  }).strict(),
  id: z.object({ id: z.string().uuid() }),
};

function createPassengerPlacesRouter({ placesService }) {
  const r = express.Router();
  r.get('/saved-places', wrap(async (req, res) => ok(res, await placesService.list(req.user))));
  r.post('/saved-places', perUser(60 * 1000, 20, 'RATE_LIMITED'), validate(s.place), wrap(async (req, res) => {
    const { place, created } = await placesService.save(req.user, req.valid.body);
    ok(res, place, created ? 201 : 200);
  }));
  r.delete('/saved-places/:id', validate(s.id, 'params'), wrap(async (req, res) => ok(res, await placesService.remove(req.user, req.valid.params.id))));
  return r;
}

module.exports = { createPassengerPlacesRouter, schemas: s };
