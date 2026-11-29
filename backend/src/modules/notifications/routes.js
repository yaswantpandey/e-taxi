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
const token = z.string().trim().min(20).max(500).regex(/^[\w:\-.]+$/, 'Invalid token');
const s = {
  list: z.object({ before: z.string().uuid().optional() }),
  read: z.object({ ids: z.array(z.string().uuid()).max(100).optional() }).strict(),
  token: z.object({ token }).strict(),
};

// Shared by passenger and captain namespaces; everything is scoped to req.user.
function createNotificationsRouter({ notificationService }) {
  const r = express.Router();
  r.get('/notifications', validate(s.list, 'query'), wrap(async (req, res) => ok(res, await notificationService.list(req.user, req.valid.query))));
  r.post('/notifications/read', validate(s.read), wrap(async (req, res) => ok(res, await notificationService.markRead(req.user, req.valid.body.ids))));
  r.post('/push-tokens', perUser(60 * 60 * 1000, 20, 'RATE_LIMITED'), validate(s.token), wrap(async (req, res) =>
    ok(res, await notificationService.addToken(req.user, req.valid.body.token))));
  r.delete('/push-tokens', validate(s.token), wrap(async (req, res) => ok(res, await notificationService.removeToken(req.user, req.valid.body.token))));
  return r;
}

function createPublicPushConfigRouter({ notificationService }) {
  const r = express.Router();
  r.get('/push-config', (req, res) => ok(res, notificationService.pushConfig()));
  return r;
}

module.exports = { createNotificationsRouter, createPublicPushConfigRouter };
