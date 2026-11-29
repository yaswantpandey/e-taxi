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
const s = { apply: z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{8}$/, 'Referral code must be 8 letters or digits') }).strict() };

function createPassengerReferralRouter({ referralService }) {
  const r = express.Router();
  r.get('/referral', wrap(async (req, res) => ok(res, await referralService.summary(req.user))));
  r.post('/referral/apply', perUser(10 * 60 * 1000, 10, 'RATE_LIMITED'), validate(s.apply), wrap(async (req, res) =>
    ok(res, await referralService.apply(req.user, req.valid.body.code))));
  return r;
}

module.exports = { createPassengerReferralRouter, schemas: s };
