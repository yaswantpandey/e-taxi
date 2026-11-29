'use strict';
const { randomUUID } = require('crypto');

const isDup = (e) => e && (e.code === 'ER_DUP_ENTRY' || e.errno === 1062);
const n = (v) => (v === null || v === undefined ? v : Number(v));
const normPay = (p) => p && { ...p, amount_paise: n(p.amount_paise), refunded_paise: n(p.refunded_paise) };

/**
 * Wallet + payments persistence. Every money movement:
 *   1. runs inside a DB transaction,
 *   2. locks the wallet row (SELECT ... FOR UPDATE) so concurrent debits serialize,
 *   3. writes an idempotent ledger row (UNIQUE wallet_id+reason+reference) so a replay is a no-op,
 *   4. relies on CHECK (balance_paise >= 0) as the last line of defence.
 */
function createPaymentRepository(db, { walletMaxPaise }) {
  async function lockWallet(trx, userId) {
    let w = await trx('wallets').where({ user_id: userId }).forUpdate().first();
    if (!w) {
      try { await trx('wallets').insert({ user_id: userId }); } catch (e) { if (!isDup(e)) throw e; }
      w = await trx('wallets').where({ user_id: userId }).forUpdate().first();
    }
    return { ...w, balance_paise: Number(w.balance_paise) };
  }

  // Returns { status: 'APPLIED' | 'DUPLICATE' | 'INSUFFICIENT' | 'LIMIT', balancePaise }
  async function applyEntry(trx, e) {
    const w = await lockWallet(trx, e.userId);
    const dup = await trx('wallet_transactions')
      .where({ wallet_id: w.id, reason: e.reason, reference_type: e.refType, reference_id: e.refId }).first();
    if (dup) return { status: 'DUPLICATE', balancePaise: w.balance_paise };
    const next = e.direction === 'DEBIT' ? w.balance_paise - e.amountPaise : w.balance_paise + e.amountPaise;
    if (next < 0) return { status: 'INSUFFICIENT', balancePaise: w.balance_paise };
    if (e.direction === 'CREDIT' && !e.skipLimit && next > walletMaxPaise) return { status: 'LIMIT', balancePaise: w.balance_paise };
    await trx('wallet_transactions').insert({
      wallet_id: w.id, direction: e.direction, amount_paise: e.amountPaise, balance_after_paise: next,
      reason: e.reason, reference_type: e.refType, reference_id: e.refId, created_by: e.createdBy || null,
    });
    await trx('wallets').where({ id: w.id }).update({ balance_paise: next });
    return { status: 'APPLIED', balancePaise: next };
  }

  async function insertPayment(trx, row) {
    const public_id = randomUUID();
    const [id] = await trx('payments').insert({ public_id, ...row });
    return normPay(await trx('payments').where({ id }).first());
  }

  return {
    async getWallet(userId) {
      const w = await db('wallets').where({ user_id: userId }).first();
      return { balancePaise: w ? Number(w.balance_paise) : 0, currency: w ? w.currency : 'INR', walletId: w ? w.id : null };
    },
    async listWalletTxns(userId, { limit, beforeId }) {
      const q = db('wallet_transactions as t').join('wallets as w', 'w.id', 't.wallet_id').where('w.user_id', userId)
        .orderBy('t.id', 'desc').limit(limit)
        .select('t.id', 't.direction', 't.amount_paise', 't.balance_after_paise', 't.reason', 't.reference_type', 't.reference_id', 't.created_at');
      if (beforeId) q.where('t.id', '<', beforeId);
      return (await q).map((r) => ({ ...r, amount_paise: n(r.amount_paise), balance_after_paise: n(r.balance_after_paise) }));
    },
    applyWalletEntry: (e) => db.transaction((trx) => applyEntry(trx, e)),
    // Promotional credits only (guarded so this can't become a generic money-printing path).
    // Idempotent on reason + reference like every ledger entry.
    creditReward({ userId, amountPaise, reason, refType, refId }) {
      if (reason !== 'REFERRAL' || !(amountPaise > 0)) throw new Error('creditReward: unsupported reward');
      return db.transaction((trx) => applyEntry(trx, { userId, direction: 'CREDIT', amountPaise, reason, refType, refId, skipLimit: true }));
    },

    // Passenger tips the captain from the wallet: debit + credit + tips row, all-or-nothing. Both ledger
    // rows are idempotent on TIP + tip:<ridePublicId>; UNIQUE tips.ride_id makes a second tip a no-op.
    async payTip({ ride, passengerId, captainId, amountPaise }) {
      if (!(amountPaise > 0)) throw new Error('payTip: invalid amount');
      try {
        return await db.transaction(async (trx) => {
          const refId = `tip:${ride.public_id}`;
          if (await trx('tips').where({ ride_id: ride.id }).first()) return { status: 'DUPLICATE' };
          const debit = await applyEntry(trx, { userId: passengerId, direction: 'DEBIT', amountPaise, reason: 'TIP', refType: 'tip', refId });
          if (debit.status !== 'APPLIED') return debit;
          const credit = await applyEntry(trx, { userId: captainId, direction: 'CREDIT', amountPaise, reason: 'TIP', refType: 'tip', refId, skipLimit: true });
          if (credit.status !== 'APPLIED') throw new Error(`tip credit ${credit.status}`);
          await trx('tips').insert({ public_id: randomUUID(), ride_id: ride.id, passenger_id: passengerId, captain_id: captainId, amount_paise: amountPaise, method: 'WALLET', status: 'PAID' });
          return { status: 'APPLIED', balancePaise: debit.balancePaise, captainBalancePaise: credit.balancePaise };
        });
      } catch (e) {
        if (isDup(e)) return { status: 'DUPLICATE' };
        throw e;
      }
    },

    // Idempotent create: (user_id, idempotency_key) is UNIQUE; a retry returns the original row.
    async createPayment(row) {
      try {
        return { payment: await db.transaction((trx) => insertPayment(trx, row)), created: true };
      } catch (e) {
        if (!isDup(e)) throw e;
        return { payment: normPay(await db('payments').where({ user_id: row.user_id, idempotency_key: row.idempotency_key }).first()), created: false };
      }
    },
    attachOrder: (id, orderId) => db('payments').where({ id }).whereNull('provider_order_id').update({ provider_order_id: orderId, status: 'PENDING' }),
    findPaymentByOrderId: async (orderId) => normPay(await db('payments').where({ provider_order_id: orderId }).first()),
    findPaymentByPublicId: async (pid) => normPay(await db('payments').where({ public_id: pid }).first()),
    markFailed: (id, reason) => db('payments').where({ id }).whereIn('status', ['CREATED', 'PENDING']).update({ status: 'FAILED', failure_reason: String(reason || '').slice(0, 255) }),

    // Provider capture -> payment CAPTURED + side effect, atomically and at most once.
    async settleCapture(paymentId, providerPaymentId) {
      return db.transaction(async (trx) => {
        const p = normPay(await trx('payments').where({ id: paymentId }).forUpdate().first());
        if (!p || !['CREATED', 'PENDING', 'FAILED'].includes(p.status)) return { changed: false, payment: p };
        try {
          await trx('payments').where({ id: p.id }).update({ status: 'CAPTURED', provider_payment_id: providerPaymentId });
        } catch (e) {
          if (isDup(e)) return { changed: false, payment: p }; // same provider payment already used elsewhere
          throw e;
        }
        if (p.purpose === 'WALLET_TOPUP') {
          await applyEntry(trx, { userId: p.user_id, direction: 'CREDIT', amountPaise: p.amount_paise, reason: 'TOPUP', refType: 'PAYMENT', refId: p.public_id, skipLimit: true });
        }
        if (p.purpose === 'RIDE' && p.ride_id) await trx('rides').where({ id: p.ride_id }).update({ payment_status: 'PAID' });
        return { changed: true, payment: { ...p, status: 'CAPTURED' } };
      });
    },

    // Wallet pays a completed ride (or cancellation fee): debit + payment row + ride flag, all-or-nothing.
    async payFromWallet({ ride, userId, amountPaise, purpose }) {
      return db.transaction(async (trx) => {
        const r = await trx('rides').where({ id: ride.id }).forUpdate().first();
        if (purpose === 'RIDE' && r.payment_status === 'PAID') return { status: 'ALREADY_PAID' };
        const reason = purpose === 'RIDE' ? 'RIDE_PAYMENT' : 'CANCELLATION_FEE';
        const res = await applyEntry(trx, { userId, direction: 'DEBIT', amountPaise, reason, refType: 'RIDE', refId: r.public_id });
        if (res.status !== 'APPLIED') return res;
        await insertPayment(trx, { user_id: userId, ride_id: r.id, purpose, method: 'WALLET', provider: 'WALLET', amount_paise: amountPaise, status: 'CAPTURED', idempotency_key: `${purpose}-wallet-${r.public_id}` });
        if (purpose === 'RIDE') await trx('rides').where({ id: r.id }).update({ payment_status: 'PAID' });
        return res;
      });
    },

    async markCashCollected({ ride }) {
      return db.transaction(async (trx) => {
        const r = await trx('rides').where({ id: ride.id }).forUpdate().first();
        if (r.status !== 'COMPLETED' || r.payment_status === 'PAID') return false;
        await insertPayment(trx, { user_id: r.passenger_id, ride_id: r.id, purpose: 'RIDE', method: 'CASH', provider: 'CASH', amount_paise: Number(r.final_fare_paise), status: 'CAPTURED', idempotency_key: `RIDE-cash-${r.public_id}` });
        await trx('rides').where({ id: r.id }).update({ payment_status: 'PAID' });
        return true;
      });
    },

    // Outstanding cancellation fee that could not be taken from the wallet.
    recordDue: ({ ride, userId, amountPaise }) =>
      db.transaction((trx) => insertPayment(trx, { user_id: userId, ride_id: ride.id, purpose: 'CANCELLATION_FEE', method: 'CASH', provider: 'CASH', amount_paise: amountPaise, status: 'PENDING', idempotency_key: `CANCELLATION_FEE-due-${ride.public_id}` }))
        .catch((e) => { if (!isDup(e)) throw e; }),
    async duesFor(userId) {
      const r = await db('payments').where({ user_id: userId, purpose: 'CANCELLATION_FEE', status: 'PENDING', provider: 'CASH' }).sum({ s: 'amount_paise' }).first();
      return Number((r && r.s) || 0);
    },

    listRefunds: (paymentId) => db('payment_refunds').where({ payment_id: paymentId }).orderBy('id', 'asc'),

    // Settle all outstanding cancellation dues from the wallet, all-or-nothing.
    async payDuesFromWallet(userId) {
      return db.transaction(async (trx) => {
        const w = await lockWallet(trx, userId);
        const dues = (await trx('payments').where({ user_id: userId, purpose: 'CANCELLATION_FEE', status: 'PENDING', provider: 'CASH' }).forUpdate()).map(normPay);
        if (!dues.length) return { status: 'NONE' };
        const total = dues.reduce((s, p) => s + p.amount_paise, 0);
        if (w.balance_paise < total) return { status: 'INSUFFICIENT', balancePaise: w.balance_paise, duesPaise: total };
        for (const p of dues) {
          const r = await applyEntry(trx, { userId, direction: 'DEBIT', amountPaise: p.amount_paise, reason: 'CANCELLATION_FEE', refType: 'PAYMENT', refId: p.public_id });
          if (r.status !== 'APPLIED' && r.status !== 'DUPLICATE') throw new Error('dues debit failed');
          await trx('payments').where({ id: p.id }).update({ status: 'CAPTURED', method: 'WALLET', provider: 'WALLET' });
        }
        return { status: 'APPLIED', paidPaise: total };
      });
    },

    /**
     * Admin refund. One transaction: lock payment → validate remaining amount → wallet effect →
     * provider refund (SOURCE) → refund row + running total → audit. Any failure rolls back all of it.
     * Idempotent per (payment, idempotency key).
     */
    async refundPayment({ paymentId, amountPaise, destination, idempotencyKey, reason, adminId, disputeId }, { providerRefund, auditFn }) {
      return db.transaction(async (trx) => {
        const p = normPay(await trx('payments').where({ id: paymentId }).forUpdate().first());
        // Checked after taking the row lock so two concurrent retries can't both pass.
        const dup = await trx('payment_refunds').where({ payment_id: paymentId, idempotency_key: idempotencyKey }).first();
        if (dup) return { status: 'DUPLICATE', refund: dup };
        if (!p || !['CAPTURED', 'PARTIALLY_REFUNDED'].includes(p.status)) return { status: 'NOT_REFUNDABLE' };
        const remaining = p.amount_paise - p.refunded_paise;
        if (amountPaise > remaining) return { status: 'EXCEEDS', remainingPaise: remaining };
        if (destination === 'SOURCE' && p.provider !== 'RAZORPAY') return { status: 'INVALID_DESTINATION' };
        if (p.purpose === 'WALLET_TOPUP' && destination !== 'SOURCE') return { status: 'INVALID_DESTINATION' };

        const refundPublicId = randomUUID();
        if (p.purpose === 'WALLET_TOPUP') {
          // Refunding a top-up to the bank must take the money back out of the wallet first.
          const w = await applyEntry(trx, { userId: p.user_id, direction: 'DEBIT', amountPaise, reason: 'ADJUSTMENT', refType: 'REFUND', refId: refundPublicId, createdBy: adminId });
          if (w.status !== 'APPLIED') return { status: 'WALLET_INSUFFICIENT' };
        }
        if (destination === 'WALLET') {
          await applyEntry(trx, { userId: p.user_id, direction: 'CREDIT', amountPaise, reason: 'REFUND', refType: 'REFUND', refId: refundPublicId, createdBy: adminId, skipLimit: true });
        }
        const providerRefundId = destination === 'SOURCE' ? (await providerRefund(p.provider_payment_id, amountPaise, { refund: refundPublicId })).id : null;

        await trx('payment_refunds').insert({
          public_id: refundPublicId, payment_id: p.id, amount_paise: amountPaise, destination, provider_refund_id: providerRefundId,
          idempotency_key: idempotencyKey, reason, dispute_id: disputeId || null, created_by: adminId,
        });
        const refunded = p.refunded_paise + amountPaise;
        const status = refunded === p.amount_paise ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
        await trx('payments').where({ id: p.id }).update({ refunded_paise: refunded, status });
        if (p.ride_id && status === 'REFUNDED' && p.purpose === 'RIDE') await trx('rides').where({ id: p.ride_id }).update({ payment_status: 'REFUNDED' });
        await auditFn(trx, { status: p.status, refundedPaise: p.refunded_paise }, { status, refundedPaise: refunded, amountPaise, destination, providerRefundId });
        return { status: 'APPLIED', refund: { public_id: refundPublicId, amount_paise: amountPaise, destination, provider_refund_id: providerRefundId }, paymentStatus: status, refundedPaise: refunded };
      });
    },

    // Replay protection for webhooks: first insert wins.
    async recordWebhookEvent(provider, eventId, eventType) {
      try {
        await db('payment_webhook_events').insert({ provider, event_id: eventId, event_type: eventType });
        return true;
      } catch (e) {
        if (isDup(e)) return false;
        throw e;
      }
    },
  };
}

module.exports = { createPaymentRepository };
