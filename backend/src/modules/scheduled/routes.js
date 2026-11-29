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
const point = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  address: z.string().transform((v) => v.replace(/[\u0000-\u001F\u007F]/g, '').trim()).pipe(z.string().max(300)).optional(),
}).strict();

const s = {
  create: z.object({
    pickup: point,
    drop: point,
    stops: z.array(point).max(2).optional(),
    paymentMethod: z.enum(['CASH', 'UPI', 'WALLET']),
    pickupAt: z.string().datetime({ offset: true }),
    promoCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{3,20}$/, 'Promo code must be 3-20 letters or digits').optional(),
  }).strict(),
  id: z.object({ id: z.string().uuid() }),
};

function createPassengerScheduledRouter({ scheduledService }) {
  const r = express.Router();
  r.get('/scheduled-rides', wrap(async (req, res) => ok(res, await scheduledService.list(req.user))));
  r.post('/scheduled-rides', perUser(60 * 1000, 10, 'RATE_LIMITED_BOOKING'), validate(s.create), wrap(async (req, res) =>
    ok(res, await scheduledService.schedule(req.user, req.valid.body), 201)));
  r.delete('/scheduled-rides/:id', validate(s.id, 'params'), wrap(async (req, res) => ok(res, await scheduledService.cancel(req.user, req.valid.params.id))));
  return r;
}

module.exports = { createPassengerScheduledRouter, schemas: s };
