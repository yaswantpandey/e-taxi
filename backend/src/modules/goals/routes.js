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
  prefs: z.object({ dailyGoalPaise: z.number().int().min(0).max(1000000).nullable().optional() }).strict(),
  destination: z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    address: z.string().transform((v) => v.replace(/[\u0000-\u001F\u007F]/g, '').trim()).pipe(z.string().max(300)).optional(),
    radiusM: z.number().int().min(1000).max(10000),
  }).strict(),
};

function createCaptainGoalsRouter({ goalsService }) {
  const r = express.Router();
  r.get('/preferences', wrap(async (req, res) => ok(res, await goalsService.preferences(req.user))));
  r.put('/preferences', validate(s.prefs), wrap(async (req, res) => ok(res, await goalsService.updatePreferences(req.user, req.valid.body))));
  r.post('/destination', perUser(60 * 1000, 10, 'RATE_LIMITED'), validate(s.destination), wrap(async (req, res) =>
    ok(res, await goalsService.activateDestination(req.user, req.valid.body))));
  r.delete('/destination', wrap(async (req, res) => ok(res, await goalsService.deactivateDestination(req.user))));
  r.get('/goal-progress', wrap(async (req, res) => ok(res, await goalsService.goalProgress(req.user))));
  return r;
}

module.exports = { createCaptainGoalsRouter };
