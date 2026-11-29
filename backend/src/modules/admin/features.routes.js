'use strict';
const express = require('express');
const { z } = require('zod');
const { rateLimit } = require('express-rate-limit');
const { ok } = require('../../lib/response');
const { validate } = require('../../middleware/validate');
const { dayStart, istYmd } = require('./features.service');

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const uuidParam = z.object({ id: z.string().uuid() });
const intParam = z.object({ id: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER) });
const pageQ = { page: z.coerce.number().int().min(1).max(10000).default(1), limit: z.coerce.number().int().min(1).max(100).default(25) };
const reason = z.string().trim().min(3).max(500);
const starQ = z.coerce.number().int().min(1).max(5).optional();
// Real calendar dates only (2026-02-30 is rejected, not rolled over).
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').refine((v) => Number.isFinite(dayStart(v)) && istYmd(dayStart(v)) === v, 'Invalid date');

const s = {
  ratings: z.object({ ...pageQ, minStars: starQ, maxStars: starQ, role: z.enum(['PASSENGER', 'CAPTAIN']).optional() })
    .refine((q) => !q.minStars || !q.maxStars || q.minStars <= q.maxStars, { message: 'minStars must be <= maxStars', path: ['minStars'] }),
  hide: z.object({ reason }).strict(),
  scheduled: z.object({ ...pageQ, status: z.enum(['SCHEDULED', 'DISPATCHED', 'CANCELLED', 'FAILED']).optional() }),
  cancel: z.object({ reason }).strict(),
  referrals: z.object(pageQ),
  chatView: z.object({ reason }).strict(),
  analytics: z.object({ from: ymd.optional(), to: ymd.optional() }),
};

// Mounted under /api/admin next to the core admin router (ADMIN token required upstream).
function createAdminFeaturesRouter({ adminFeaturesService: svc }) {
  const r = express.Router();
  const sensitive = rateLimit({
    windowMs: 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false,
    keyGenerator: (req) => `admin:${req.user.id}`,
    handler: (req, res) => res.status(429).json({ success: false, error: { code: 'RATE_LIMITED', message: 'Too many admin actions' } }),
  });

  r.get('/ratings', validate(s.ratings, 'query'), wrap(async (req, res) => ok(res, await svc.listRatings(req.valid.query))));
  r.get('/ratings/lowest-captains', wrap(async (req, res) => ok(res, await svc.lowestCaptains())));
  r.post('/ratings/:id/hide', sensitive, validate(intParam, 'params'), validate(s.hide), wrap(async (req, res) =>
    ok(res, await svc.hideRating(req, req.valid.params.id, req.valid.body.reason))));
  r.post('/ratings/:id/unhide', sensitive, validate(intParam, 'params'), wrap(async (req, res) =>
    ok(res, await svc.unhideRating(req, req.valid.params.id))));

  r.get('/scheduled-rides', validate(s.scheduled, 'query'), wrap(async (req, res) => ok(res, await svc.listScheduled(req.valid.query))));
  r.post('/scheduled-rides/:id/cancel', sensitive, validate(uuidParam, 'params'), validate(s.cancel), wrap(async (req, res) =>
    ok(res, await svc.cancelScheduled(req, req.valid.params.id, req.valid.body.reason))));

  r.get('/referrals/summary', wrap(async (req, res) => ok(res, await svc.referralSummary())));
  r.get('/referrals/leaderboard', wrap(async (req, res) => ok(res, await svc.referralLeaderboard())));
  r.get('/referrals', validate(s.referrals, 'query'), wrap(async (req, res) => ok(res, await svc.listReferrals(req.valid.query))));

  // Reading private chat is a privileged action: reason required, audited, rate limited.
  r.post('/rides/:id/messages/view', sensitive, validate(uuidParam, 'params'), validate(s.chatView), wrap(async (req, res) =>
    ok(res, await svc.viewRideMessages(req, req.valid.params.id, req.valid.body.reason))));

  r.get('/analytics', validate(s.analytics, 'query'), wrap(async (req, res) => ok(res, await svc.analytics(req.valid.query))));
  return r;
}

module.exports = { createAdminFeaturesRouter, schemas: s };
