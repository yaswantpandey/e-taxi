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

function createPassengerTipsRouter({ tipsService, config }) {
  const s = {
    id: z.object({ id: z.string().uuid() }),
    tip: z.object({ amountPaise: z.number().int().min(1000).max(config.TIP_MAX_PAISE) }).strict(),
  };
  const r = express.Router();
  r.post('/rides/:id/tip', perUser(60 * 1000, 10, 'RATE_LIMITED'), validate(s.id, 'params'), validate(s.tip), wrap(async (req, res) =>
    ok(res, await tipsService.tip(req.user, req.valid.params.id, req.valid.body.amountPaise), 201)));
  return r;
}

module.exports = { createPassengerTipsRouter };
