'use strict';
const express = require('express');
const { z } = require('zod');
const { rateLimit } = require('express-rate-limit');
const { ok } = require('../../lib/response');
const { validate } = require('../../middleware/validate');

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const uuidParam = z.object({ id: z.string().uuid() });
const pageQ = { page: z.coerce.number().int().min(1).max(10000).default(1), limit: z.coerce.number().int().min(1).max(100).default(25) };
const reason = z.string().trim().min(3).max(255);
const paise = (min, max) => z.number().int().min(min).max(max);

const s = {
  users: z.object({ ...pageQ, role: z.enum(['PASSENGER', 'CAPTAIN', 'ADMIN']).optional(), status: z.enum(['ACTIVE', 'BLOCKED']).optional(), q: z.string().trim().min(2).max(80).optional() }),
  block: z.object({ reason }).strict(),
  rides: z.object({ ...pageQ, status: z.enum(['SEARCHING', 'ACCEPTED', 'ARRIVED', 'STARTED', 'COMPLETED', 'CANCELLED', 'NO_CAPTAIN']).optional() }),
  cancel: z.object({ reason }).strict(),
  payments: z.object({ ...pageQ, status: z.enum(['CREATED', 'PENDING', 'CAPTURED', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED']).optional(), purpose: z.enum(['RIDE', 'WALLET_TOPUP', 'CANCELLATION_FEE']).optional() }),
  refund: z.object({ amountPaise: paise(100, 2000000), destination: z.enum(['WALLET', 'SOURCE']), reason }).strict(),
  disputes: z.object({ ...pageQ, status: z.enum(['OPEN', 'IN_REVIEW', 'RESOLVED', 'REJECTED']).optional() }),
  resolve: z.object({
    status: z.enum(['RESOLVED', 'REJECTED']),
    resolution: z.string().trim().min(5).max(1000),
    refund: z.object({ paymentId: z.string().uuid(), amountPaise: paise(100, 2000000), destination: z.enum(['WALLET', 'SOURCE']) }).strict().optional(),
  }).strict(),
  // Fixed market-rate fare config. Strict schema: there is no surge/multiplier field to send.
  fare: z.object({
    baseFarePaise: paise(0, 100000), // up to ₹1,000
    perKmPaise: paise(100, 10000), // ₹1 – ₹100 per km
    perMinPaise: paise(0, 1000), // up to ₹10 per min
    minFarePaise: paise(1000, 100000), // ₹10 – ₹1,000
    cancellationFeePaise: paise(0, 20000), // up to ₹200
    freeCancelWindowSec: z.number().int().min(0).max(900),
  }).strict(),
  audit: z.object({ ...pageQ, action: z.string().regex(/^[A-Z_]{3,60}$/).optional(), targetType: z.string().regex(/^[A-Z_]{3,40}$/).optional() }),
};

// Mounted under /api/admin (ADMIN token, issued only after Google + TOTP).
function createAdminRouter({ adminService }) {
  const r = express.Router();
  const sensitive = rateLimit({
    windowMs: 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false,
    keyGenerator: (req) => `admin:${req.user.id}`,
    handler: (req, res) => res.status(429).json({ success: false, error: { code: 'RATE_LIMITED', message: 'Too many admin actions' } }),
  });

  r.get('/dashboard', wrap(async (req, res) => ok(res, await adminService.dashboard())));

  r.get('/users', validate(s.users, 'query'), wrap(async (req, res) => ok(res, await adminService.listUsers(req.valid.query))));
  r.post('/users/:id/block', sensitive, validate(uuidParam, 'params'), validate(s.block), wrap(async (req, res) =>
    ok(res, await adminService.setUserStatus(req, req.valid.params.id, 'BLOCKED', req.valid.body.reason))));
  r.post('/users/:id/unblock', sensitive, validate(uuidParam, 'params'), wrap(async (req, res) =>
    ok(res, await adminService.setUserStatus(req, req.valid.params.id, 'ACTIVE'))));

  r.get('/rides', validate(s.rides, 'query'), wrap(async (req, res) => ok(res, await adminService.listRides(req.valid.query))));
  r.get('/rides/:id', validate(uuidParam, 'params'), wrap(async (req, res) => ok(res, await adminService.rideDetail(req.valid.params.id))));
  r.post('/rides/:id/cancel', sensitive, validate(uuidParam, 'params'), validate(s.cancel), wrap(async (req, res) =>
    ok(res, await adminService.cancelRide(req, req.valid.params.id, req.valid.body.reason))));

  r.get('/payments', validate(s.payments, 'query'), wrap(async (req, res) => ok(res, await adminService.listPayments(req.valid.query))));
  r.post('/payments/:id/refund', sensitive, validate(uuidParam, 'params'), validate(s.refund), wrap(async (req, res) =>
    ok(res, await adminService.refund(req, { paymentPublicId: req.valid.params.id, ...req.valid.body, idempotencyKey: req.get('idempotency-key') }))));

  r.get('/disputes', validate(s.disputes, 'query'), wrap(async (req, res) => ok(res, await adminService.listDisputes(req.valid.query))));
  r.post('/disputes/:id/resolve', sensitive, validate(uuidParam, 'params'), validate(s.resolve), wrap(async (req, res) => {
    const b = req.valid.body;
    const refund = b.refund ? { paymentPublicId: b.refund.paymentId, amountPaise: b.refund.amountPaise, destination: b.refund.destination } : undefined;
    ok(res, await adminService.resolveDispute(req, req.valid.params.id, { status: b.status, resolution: b.resolution, refund }, req.get('idempotency-key')));
  }));

  r.get('/fare-config', wrap(async (req, res) => ok(res, await adminService.fareConfigs())));
  r.post('/fare-config', sensitive, validate(s.fare), wrap(async (req, res) => ok(res, await adminService.updateFareConfig(req, req.valid.body), 201)));

  r.get('/audit-logs', validate(s.audit, 'query'), wrap(async (req, res) => ok(res, await adminService.auditLogs(req.valid.query))));
  return r;
}

module.exports = { createAdminRouter, schemas: s };
