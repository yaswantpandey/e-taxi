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

const code = z.string().trim().toUpperCase().regex(/^[A-Z0-9]{3,20}$/, 'Promo code must be 3-20 letters or digits');
const paise = (min, max) => z.number().int().min(min).max(max);
const s = {
  code,
  validate: z.object({ code, estimateFarePaise: paise(0, 10000000) }).strict(),
  create: z.object({
    code,
    type: z.enum(['PERCENT', 'FLAT']),
    value: paise(1, 100000),
    maxDiscountPaise: paise(100, 100000).optional(),
    minFarePaise: paise(0, 1000000).optional(),
    validFrom: z.string().datetime({ offset: true }).optional(),
    validTo: z.string().datetime({ offset: true }).optional(),
    maxRedemptions: z.number().int().min(1).max(10000000).optional(),
    perUserLimit: z.number().int().min(1).max(100).optional(),
  }).strict().refine((b) => b.type !== 'PERCENT' || b.value <= 100, { message: 'Percent value must be 1-100', path: ['value'] }),
  id: z.object({ id: z.string().uuid() }),
};

function createPassengerPromosRouter({ promoService }) {
  const r = express.Router();
  // Tight limit: code guessing is the main abuse vector.
  r.post('/promos/validate', perUser(60 * 1000, 10, 'RATE_LIMITED_PROMO'), validate(s.validate), wrap(async (req, res) =>
    ok(res, await promoService.validate(req.user, req.valid.body))));
  return r;
}

function createAdminPromosRouter({ promoService }) {
  const r = express.Router();
  const sensitive = rateLimit({
    windowMs: 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false,
    keyGenerator: (req) => `admin:${req.user.id}`,
    handler: (req, res) => res.status(429).json({ success: false, error: { code: 'RATE_LIMITED', message: 'Too many admin actions' } }),
  });
  r.get('/promos', wrap(async (req, res) => ok(res, await promoService.list())));
  r.post('/promos', sensitive, validate(s.create), wrap(async (req, res) => ok(res, await promoService.create(req, req.valid.body), 201)));
  r.post('/promos/:id/deactivate', sensitive, validate(s.id, 'params'), wrap(async (req, res) =>
    ok(res, await promoService.deactivate(req, req.valid.params.id))));
  return r;
}

module.exports = { createPassengerPromosRouter, createAdminPromosRouter, schemas: s };
