'use strict';
const { randomUUID } = require('crypto');
const { hmac } = require('../../src/lib/crypto');

// In-memory payments/wallet repo with the same contract as the Knex one. A per-user async
// mutex stands in for SELECT ... FOR UPDATE so concurrency tests are meaningful.
function createMemoryPayRepo({ rideRepo, walletMaxPaise = 2000000 }) {
  const wallets = new Map(); // userId -> { id, balance }
  const txns = [];
  const payments = [];
  const webhookEvents = new Set();
  const refunds = [];
  const tips = [];
  const locks = new Map();
  let seq = 1;
  const clone = (o) => (o ? { ...o } : undefined);

  const withLock = (key, fn) => {
    const prev = locks.get(key) || Promise.resolve();
    const run = prev.then(async () => { await new Promise((r) => setImmediate(r)); return fn(); });
    locks.set(key, run.catch(() => {}));
    return run;
  };
  const wallet = (uid) => {
    if (!wallets.has(uid)) wallets.set(uid, { id: seq++, balance: 0 });
    return wallets.get(uid);
  };
  function applyEntryUnlocked(e) {
    const w = wallet(e.userId);
    if (txns.some((t) => t.wallet_id === w.id && t.reason === e.reason && t.reference_type === e.refType && t.reference_id === e.refId)) return { status: 'DUPLICATE', balancePaise: w.balance };
    const next = e.direction === 'DEBIT' ? w.balance - e.amountPaise : w.balance + e.amountPaise;
    if (next < 0) return { status: 'INSUFFICIENT', balancePaise: w.balance };
    if (e.direction === 'CREDIT' && !e.skipLimit && next > walletMaxPaise) return { status: 'LIMIT', balancePaise: w.balance };
    txns.push({ id: seq++, wallet_id: w.id, direction: e.direction, amount_paise: e.amountPaise, balance_after_paise: next, reason: e.reason, reference_type: e.refType, reference_id: e.refId, created_at: new Date() });
    w.balance = next;
    return { status: 'APPLIED', balancePaise: next };
  }
  const insertPayment = (row) => {
    if (payments.some((p) => p.user_id === row.user_id && p.idempotency_key === row.idempotency_key)) throw Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' });
    const p = { id: seq++, public_id: randomUUID(), status: 'CREATED', provider_order_id: null, provider_payment_id: null, refunded_paise: 0, ride_id: null, ...row };
    payments.push(p);
    return p;
  };

  return {
    _wallets: wallets, _txns: txns, _payments: payments,
    async getWallet(uid) { return { balancePaise: wallets.get(uid)?.balance || 0, currency: 'INR', walletId: wallets.get(uid)?.id || null }; },
    async listWalletTxns(uid, { limit, beforeId }) {
      const w = wallets.get(uid);
      if (!w) return [];
      return txns.filter((t) => t.wallet_id === w.id && (!beforeId || t.id < beforeId)).sort((a, b) => b.id - a.id).slice(0, limit).map(clone);
    },
    applyWalletEntry: (e) => withLock(e.userId, () => applyEntryUnlocked(e)),
    creditReward({ userId, amountPaise, reason, refType, refId }) {
      if (reason !== 'REFERRAL' || !(amountPaise > 0)) throw new Error('creditReward: unsupported reward');
      return withLock(userId, () => applyEntryUnlocked({ userId, direction: 'CREDIT', amountPaise, reason, refType, refId, skipLimit: true }));
    },
    _tips: tips,
    payTip({ ride, passengerId, captainId, amountPaise }) {
      return withLock(passengerId, async () => {
        const refId = `tip:${ride.public_id}`;
        if (tips.some((x) => x.ride_id === ride.id)) return { status: 'DUPLICATE' };
        const debit = applyEntryUnlocked({ userId: passengerId, direction: 'DEBIT', amountPaise, reason: 'TIP', refType: 'tip', refId });
        if (debit.status !== 'APPLIED') return debit;
        const credit = applyEntryUnlocked({ userId: captainId, direction: 'CREDIT', amountPaise, reason: 'TIP', refType: 'tip', refId, skipLimit: true });
        tips.push({ id: seq++, public_id: randomUUID(), ride_id: ride.id, passenger_id: passengerId, captain_id: captainId, amount_paise: amountPaise, method: 'WALLET', status: 'PAID', created_at: new Date() });
        return { status: 'APPLIED', balancePaise: debit.balancePaise, captainBalancePaise: credit.balancePaise };
      });
    },
    async createPayment(row) {
      try { return { payment: clone(insertPayment(row)), created: true }; } catch {
        return { payment: clone(payments.find((p) => p.user_id === row.user_id && p.idempotency_key === row.idempotency_key)), created: false };
      }
    },
    async attachOrder(id, orderId) { const p = payments.find((x) => x.id === id); if (!p.provider_order_id) Object.assign(p, { provider_order_id: orderId, status: 'PENDING' }); },
    findPaymentByOrderId: async (oid) => clone(payments.find((p) => p.provider_order_id === oid)),
    findPaymentByPublicId: async (pid) => clone(payments.find((p) => p.public_id === pid)),
    async markFailed(id, reason) { const p = payments.find((x) => x.id === id); if (['CREATED', 'PENDING'].includes(p.status)) Object.assign(p, { status: 'FAILED', failure_reason: reason }); },
    settleCapture(paymentId, providerPaymentId) {
      const p0 = payments.find((x) => x.id === paymentId);
      return withLock(p0 ? p0.user_id : 'x', async () => {
        const p = payments.find((x) => x.id === paymentId);
        if (!p || !['CREATED', 'PENDING', 'FAILED'].includes(p.status)) return { changed: false, payment: clone(p) };
        if (payments.some((x) => x.provider_payment_id === providerPaymentId && x.id !== p.id)) return { changed: false, payment: clone(p) };
        Object.assign(p, { status: 'CAPTURED', provider_payment_id: providerPaymentId });
        if (p.purpose === 'WALLET_TOPUP') applyEntryUnlocked({ userId: p.user_id, direction: 'CREDIT', amountPaise: p.amount_paise, reason: 'TOPUP', refType: 'PAYMENT', refId: p.public_id, skipLimit: true });
        if (p.purpose === 'RIDE' && p.ride_id) rideRepo._rides.find((r) => r.id === p.ride_id).payment_status = 'PAID';
        return { changed: true, payment: clone(p) };
      });
    },
    payFromWallet({ ride, userId, amountPaise, purpose }) {
      return withLock(userId, async () => {
        const r = rideRepo._rides.find((x) => x.id === ride.id);
        if (purpose === 'RIDE' && r.payment_status === 'PAID') return { status: 'ALREADY_PAID' };
        const res = applyEntryUnlocked({ userId, direction: 'DEBIT', amountPaise, reason: purpose === 'RIDE' ? 'RIDE_PAYMENT' : 'CANCELLATION_FEE', refType: 'RIDE', refId: r.public_id });
        if (res.status !== 'APPLIED') return res;
        insertPayment({ user_id: userId, ride_id: r.id, purpose, method: 'WALLET', provider: 'WALLET', amount_paise: amountPaise, status: 'CAPTURED', idempotency_key: `${purpose}-wallet-${r.public_id}` });
        if (purpose === 'RIDE') r.payment_status = 'PAID';
        return res;
      });
    },
    async markCashCollected({ ride }) {
      const r = rideRepo._rides.find((x) => x.id === ride.id);
      if (r.status !== 'COMPLETED' || r.payment_status === 'PAID') return false;
      insertPayment({ user_id: r.passenger_id, ride_id: r.id, purpose: 'RIDE', method: 'CASH', provider: 'CASH', amount_paise: r.final_fare_paise, status: 'CAPTURED', idempotency_key: `RIDE-cash-${r.public_id}` });
      r.payment_status = 'PAID';
      return true;
    },
    async recordDue({ ride, userId, amountPaise }) {
      try { insertPayment({ user_id: userId, ride_id: ride.id, purpose: 'CANCELLATION_FEE', method: 'CASH', provider: 'CASH', amount_paise: amountPaise, status: 'PENDING', idempotency_key: `CANCELLATION_FEE-due-${ride.public_id}` }); } catch { /* dup */ }
    },
    async duesFor(uid) { return payments.filter((p) => p.user_id === uid && p.purpose === 'CANCELLATION_FEE' && p.status === 'PENDING' && p.provider === 'CASH').reduce((s, p) => s + p.amount_paise, 0); },
    _refunds: refunds,
    payDuesFromWallet(uid) {
      return withLock(uid, async () => {
        const dues = payments.filter((p) => p.user_id === uid && p.purpose === 'CANCELLATION_FEE' && p.status === 'PENDING' && p.provider === 'CASH');
        if (!dues.length) return { status: 'NONE' };
        const total = dues.reduce((s, p) => s + p.amount_paise, 0);
        const bal = wallets.get(uid)?.balance || 0;
        if (bal < total) return { status: 'INSUFFICIENT', balancePaise: bal, duesPaise: total };
        for (const p of dues) {
          applyEntryUnlocked({ userId: uid, direction: 'DEBIT', amountPaise: p.amount_paise, reason: 'CANCELLATION_FEE', refType: 'PAYMENT', refId: p.public_id });
          Object.assign(p, { status: 'CAPTURED', method: 'WALLET', provider: 'WALLET' });
        }
        return { status: 'APPLIED', paidPaise: total };
      });
    },
    refundPayment({ paymentId, amountPaise, destination, idempotencyKey, reason, adminId, disputeId }, { providerRefund, auditFn }) {
      const p0 = payments.find((x) => x.id === paymentId);
      return withLock(p0 ? p0.user_id : 'x', async () => {
        const p = payments.find((x) => x.id === paymentId);
        const dup = refunds.find((r) => r.payment_id === paymentId && r.idempotency_key === idempotencyKey);
        if (dup) return { status: 'DUPLICATE', refund: clone(dup) };
        if (!p || !['CAPTURED', 'PARTIALLY_REFUNDED'].includes(p.status)) return { status: 'NOT_REFUNDABLE' };
        const remaining = p.amount_paise - p.refunded_paise;
        if (amountPaise > remaining) return { status: 'EXCEEDS', remainingPaise: remaining };
        if (destination === 'SOURCE' && p.provider !== 'RAZORPAY') return { status: 'INVALID_DESTINATION' };
        if (p.purpose === 'WALLET_TOPUP' && destination !== 'SOURCE') return { status: 'INVALID_DESTINATION' };
        const refundPublicId = randomUUID();
        if (p.purpose === 'WALLET_TOPUP') {
          const w = applyEntryUnlocked({ userId: p.user_id, direction: 'DEBIT', amountPaise, reason: 'ADJUSTMENT', refType: 'REFUND', refId: refundPublicId });
          if (w.status !== 'APPLIED') return { status: 'WALLET_INSUFFICIENT' };
        }
        if (destination === 'WALLET') applyEntryUnlocked({ userId: p.user_id, direction: 'CREDIT', amountPaise, reason: 'REFUND', refType: 'REFUND', refId: refundPublicId, skipLimit: true });
        const providerRefundId = destination === 'SOURCE' ? (await providerRefund(p.provider_payment_id, amountPaise, { refund: refundPublicId })).id : null;
        const refund = { public_id: refundPublicId, payment_id: p.id, amount_paise: amountPaise, destination, provider_refund_id: providerRefundId, idempotency_key: idempotencyKey, reason, dispute_id: disputeId, created_by: adminId };
        refunds.push(refund);
        const before = { status: p.status, refundedPaise: p.refunded_paise };
        p.refunded_paise += amountPaise;
        p.status = p.refunded_paise === p.amount_paise ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
        if (p.ride_id && p.status === 'REFUNDED' && p.purpose === 'RIDE') rideRepo._rides.find((r) => r.id === p.ride_id).payment_status = 'REFUNDED';
        await auditFn(null, before, { status: p.status, refundedPaise: p.refunded_paise, amountPaise, destination, providerRefundId });
        return { status: 'APPLIED', refund: clone(refund), paymentStatus: p.status, refundedPaise: p.refunded_paise };
      });
    },
    async recordWebhookEvent(provider, id) { const k = `${provider}:${id}`; if (webhookEvents.has(k)) return false; webhookEvents.add(k); return true; },
  };
}

// Fake Razorpay with real signature math (so signature tests exercise the actual verification code).
function createFakeRazorpay({ keySecret = 'test_secret_abc', webhookSecret = 'whsec_test_xyz' } = {}) {
  const orders = new Map();
  const providerPayments = new Map();
  let n = 1;
  const real = require('../../src/modules/payments/razorpay').createRazorpay({ keyId: 'rzp_test_fake', keySecret, webhookSecret, fetchImpl: async () => { throw new Error('no network in tests'); } });
  const api = {
    enabled: true,
    keyId: 'rzp_test_fake',
    calls: { createOrder: 0, capture: 0 },
    createOrder: async ({ amountPaise, receipt }) => {
      api.calls.createOrder++;
      const o = { id: `order_${String(n++).padStart(10, 'A')}`, amount: amountPaise, currency: 'INR', receipt, status: 'created' };
      orders.set(o.id, o);
      return o;
    },
    fetchPayment: async (id) => { const p = providerPayments.get(id); if (!p) throw new Error('404'); return { ...p }; },
    capturePayment: async (id) => { api.calls.capture++; const p = providerPayments.get(id); p.status = 'captured'; return { ...p }; },
    refund: async (paymentId, amountPaise) => { api.calls.refund = (api.calls.refund || 0) + 1; return { id: `rfnd_${String(n++).padStart(10, 'C')}`, payment_id: paymentId, amount: amountPaise, status: 'processed' }; },
    verifyPaymentSignature: real.verifyPaymentSignature,
    verifyWebhookSignature: real.verifyWebhookSignature,

    // Test helpers: simulate the customer paying in Razorpay Checkout.
    simulatePay(orderId, { amount, status = 'captured' } = {}) {
      const o = orders.get(orderId);
      const id = `pay_${String(n++).padStart(12, 'B')}`;
      providerPayments.set(id, { id, order_id: orderId, amount: amount ?? o.amount, currency: 'INR', status });
      return { razorpay_order_id: orderId, razorpay_payment_id: id, razorpay_signature: hmac(keySecret, `${orderId}|${id}`) };
    },
    webhook(event, paymentId, eventId = `evt_${n++}`) {
      const p = providerPayments.get(paymentId);
      const body = Buffer.from(JSON.stringify({ event, payload: { payment: { entity: p } }, created_at: 1 }));
      return { body, signature: hmac(webhookSecret, body), eventId };
    },
  };
  return api;
}

module.exports = { createMemoryPayRepo, createFakeRazorpay };
