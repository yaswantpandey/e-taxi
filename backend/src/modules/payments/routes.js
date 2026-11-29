'use strict';
const express = require('express');
const { z } = require('zod');
const { rateLimit } = require('express-rate-limit');
const { ok } = require('../../lib/response');
const { validate } = require('../../middleware/validate');
const logger = require('../../lib/logger');

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const perUser = (limit, code) =>
  rateLimit({
    windowMs: 60 * 1000, limit, standardHeaders: 'draft-7', legacyHeaders: false,
    keyGenerator: (req) => `${req.user.role}:${req.user.id}`,
    handler: (req, res) => res.status(429).json({ success: false, error: { code, message: 'Too many payment requests. Please wait.' } }),
  });

const rzpId = (prefix) => z.string().regex(new RegExp(`^${prefix}_[A-Za-z0-9]{6,40}$`));
const s = {
  topup: z.object({ amountPaise: z.number().int().min(1000).max(1000000) }).strict(), // ₹10 – ₹10,000 per top-up
  verify: z.object({ razorpay_order_id: rzpId('order'), razorpay_payment_id: rzpId('pay'), razorpay_signature: z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
  payRide: z.object({ method: z.enum(['UPI', 'WALLET']) }).strict(),
  rideId: z.object({ id: z.string().uuid() }),
  txns: z.object({ limit: z.coerce.number().int().min(1).max(100).default(20), before: z.coerce.number().int().positive().optional() }),
};

function createPassengerPaymentsRouter({ paymentService }) {
  const r = express.Router();
  const limiter = perUser(10, 'RATE_LIMITED_PAYMENT');
  r.get('/wallet', wrap(async (req, res) => ok(res, await paymentService.walletSummary(req.user))));
  r.get('/wallet/transactions', validate(s.txns, 'query'), wrap(async (req, res) => ok(res, await paymentService.walletTransactions(req.user, req.valid.query))));
  r.post('/wallet/dues/pay', limiter, wrap(async (req, res) => ok(res, await paymentService.payDues(req.user))));
  r.post('/wallet/topups', limiter, validate(s.topup), wrap(async (req, res) =>
    ok(res, await paymentService.topup(req.user, req.valid.body.amountPaise, req.get('idempotency-key')), 201)));
  r.post('/payments/razorpay/verify', limiter, validate(s.verify), wrap(async (req, res) => ok(res, await paymentService.verifyCheckout(req.user, req.valid.body))));
  r.post('/rides/:id/pay', limiter, validate(s.rideId, 'params'), validate(s.payRide), wrap(async (req, res) =>
    ok(res, await paymentService.payRide(req.user, req.valid.params.id, req.valid.body.method, req.get('idempotency-key')))));
  return r;
}

function createCaptainPaymentsRouter({ paymentService }) {
  const r = express.Router();
  r.post('/rides/:id/cash-collected', validate(s.rideId, 'params'), wrap(async (req, res) => ok(res, await paymentService.cashCollected(req.user, req.valid.params.id))));
  return r;
}

// Mounted BEFORE express.json(): signature must be computed over the exact raw bytes.
function createWebhookRouter({ paymentService }) {
  const r = express.Router();
  r.post('/razorpay/webhook', express.raw({ type: 'application/json', limit: '256kb' }), async (req, res) => {
    try {
      const out = await paymentService.handleWebhook(req.body, req.get('x-razorpay-signature'), req.get('x-razorpay-event-id'));
      res.status(200).json({ success: true, data: out });
    } catch (e) {
      if (e.status === 400) return res.status(400).json({ success: false, error: { code: e.code, message: 'Rejected' } });
      logger.error({ err: e }, 'webhook processing failed');
      res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Retry later' } }); // provider will retry
    }
  });
  return r;
}

module.exports = { createPassengerPaymentsRouter, createCaptainPaymentsRouter, createWebhookRouter, schemas: s };
