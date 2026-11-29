'use strict';
const { AppError } = require('../../lib/response');
const logger = require('../../lib/logger');

const IDEM_RE = /^[A-Za-z0-9_-]{16,64}$/;

function createPaymentService({ payRepo, rideRepo, razorpay, notifier, config }) {
  const requireIdem = (key) => {
    if (!IDEM_RE.test(String(key || ''))) throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header (16-64 chars) is required');
    return key;
  };
  const mismatch = () => new AppError(422, 'IDEMPOTENCY_MISMATCH', 'This Idempotency-Key was already used for a different request');

  function checkoutView(p) {
    return { paymentId: p.public_id, orderId: p.provider_order_id, amountPaise: p.amount_paise, currency: 'INR', keyId: razorpay.keyId, status: p.status };
  }

  // Creates (or, for a retried request, returns) a Razorpay order for a payment row.
  async function ensureOrder(user, row, idemKey) {
    const { payment, created } = await payRepo.createPayment({ ...row, user_id: user.id, idempotency_key: idemKey });
    if (!created && (payment.purpose !== row.purpose || payment.amount_paise !== row.amount_paise || (payment.ride_id || null) !== (row.ride_id || null))) throw mismatch();
    if (payment.status === 'CAPTURED') return checkoutView(payment);
    if (!payment.provider_order_id) {
      const order = await razorpay.createOrder({ amountPaise: payment.amount_paise, receipt: payment.public_id, notes: { purpose: payment.purpose } });
      if (order.amount !== payment.amount_paise || order.currency !== 'INR') throw new AppError(502, 'PAYMENT_PROVIDER_ERROR', 'Unexpected order from provider');
      await payRepo.attachOrder(payment.id, order.id);
      return checkoutView({ ...payment, provider_order_id: order.id, status: 'PENDING' });
    }
    return checkoutView(payment);
  }

  async function afterCapture(payment) {
    notifier.toUser(payment.user_id, 'payment:update', { paymentId: payment.public_id, purpose: payment.purpose, status: 'CAPTURED' });
    if (payment.purpose === 'RIDE' && payment.ride_id) {
      const ride = await rideRepo.findRideById(payment.ride_id);
      if (ride && ride.captain_id) notifier.toUser(ride.captain_id, 'payment:update', { rideId: ride.public_id, status: 'PAID', method: payment.method });
    }
  }

  // Shared by checkout-verify and webhook. Never trusts client amounts: re-checks against our row.
  async function captureFromProvider(payment, providerPayment) {
    if (!providerPayment || providerPayment.order_id !== payment.provider_order_id) throw new AppError(409, 'PAYMENT_MISMATCH', 'Payment does not match this order');
    if (Number(providerPayment.amount) !== payment.amount_paise || providerPayment.currency !== 'INR') {
      logger.warn({ paymentId: payment.public_id }, 'provider amount mismatch');
      throw new AppError(409, 'PAYMENT_MISMATCH', 'Payment amount does not match');
    }
    let status = providerPayment.status;
    if (status === 'authorized') status = (await razorpay.capturePayment(providerPayment.id, payment.amount_paise)).status;
    if (status !== 'captured') throw new AppError(409, 'PAYMENT_NOT_CAPTURED', 'Payment has not completed yet');
    const res = await payRepo.settleCapture(payment.id, providerPayment.id);
    if (res.changed) await afterCapture(res.payment);
    return { status: 'CAPTURED', paymentId: payment.public_id, purpose: payment.purpose };
  }

  return {
    // ---------- wallet ----------
    async walletSummary(user) {
      const [w, txns, dues] = await Promise.all([payRepo.getWallet(user.id), payRepo.listWalletTxns(user.id, { limit: 20 }), payRepo.duesFor(user.id)]);
      return { balancePaise: w.balancePaise, currency: w.currency, maxBalancePaise: config.WALLET_MAX_BALANCE_PAISE, duesPaise: dues, transactions: txns.map(txnView) };
    },
    async walletTransactions(user, { limit, before }) {
      return { items: (await payRepo.listWalletTxns(user.id, { limit, beforeId: before })).map(txnView) };
    },
    async topup(user, amountPaise, idemKey) {
      requireIdem(idemKey);
      const w = await payRepo.getWallet(user.id);
      if (w.balancePaise + amountPaise > config.WALLET_MAX_BALANCE_PAISE) {
        throw new AppError(422, 'WALLET_LIMIT', `Wallet balance cannot exceed ₹${config.WALLET_MAX_BALANCE_PAISE / 100}`);
      }
      return ensureOrder(user, { purpose: 'WALLET_TOPUP', method: 'UPI', provider: 'RAZORPAY', amount_paise: amountPaise, ride_id: null }, idemKey);
    },

    // ---------- checkout ----------
    async verifyCheckout(user, { razorpay_order_id: orderId, razorpay_payment_id: providerPaymentId, razorpay_signature: sig }) {
      const payment = await payRepo.findPaymentByOrderId(orderId);
      if (!payment || payment.user_id !== user.id) throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment not found');
      if (!razorpay.verifyPaymentSignature(orderId, providerPaymentId, sig)) throw new AppError(400, 'SIGNATURE_INVALID', 'Payment could not be verified');
      if (payment.status === 'CAPTURED') return { status: 'CAPTURED', paymentId: payment.public_id, purpose: payment.purpose };
      // Signature proves the pairing; we still fetch from the provider to confirm amount + status.
      return captureFromProvider(payment, await razorpay.fetchPayment(providerPaymentId));
    },

    async handleWebhook(rawBody, signature, eventIdHeader) {
      if (!razorpay.verifyWebhookSignature(rawBody, signature)) throw new AppError(400, 'SIGNATURE_INVALID', 'Invalid signature');
      let evt;
      try { evt = JSON.parse(rawBody.toString('utf8')); } catch { throw new AppError(400, 'BAD_JSON', 'Malformed body'); }
      const eventId = String(eventIdHeader || `${evt.event}:${evt.payload?.payment?.entity?.id || ''}:${evt.created_at || ''}`).slice(0, 100);
      if (!(await payRepo.recordWebhookEvent('RAZORPAY', eventId, String(evt.event || '').slice(0, 60)))) return { duplicate: true };

      const pe = evt.payload && evt.payload.payment && evt.payload.payment.entity;
      if (!pe || !pe.order_id) return { ignored: true };
      const payment = await payRepo.findPaymentByOrderId(pe.order_id);
      if (!payment) return { ignored: true };
      if (evt.event === 'payment.captured' || evt.event === 'order.paid') {
        try { await captureFromProvider(payment, pe); } catch (e) { logger.warn({ code: e.code, event: evt.event }, 'webhook capture rejected'); return { ignored: true }; }
        return { ok: true };
      }
      if (evt.event === 'payment.failed') {
        await payRepo.markFailed(payment.id, pe.error_description || 'failed');
        notifier.toUser(payment.user_id, 'payment:update', { paymentId: payment.public_id, status: 'FAILED' });
        return { ok: true };
      }
      return { ignored: true };
    },

    // ---------- rides ----------
    async beforeBook(user, method, estFarePaise) {
      const dues = await payRepo.duesFor(user.id);
      if (dues > 0) throw new AppError(402, 'DUES_PENDING', 'Please clear your pending cancellation fee before booking.', { duesPaise: dues });
      if (method === 'UPI' && !razorpay.enabled) throw new AppError(503, 'PAYMENTS_UNAVAILABLE', 'UPI is temporarily unavailable. Choose cash or wallet.');
      if (method === 'WALLET') {
        const w = await payRepo.getWallet(user.id);
        if (w.balancePaise < estFarePaise) throw new AppError(402, 'INSUFFICIENT_WALLET_BALANCE', 'Wallet balance is too low for this ride. Top up or choose another method.', { balancePaise: w.balancePaise, requiredPaise: estFarePaise });
      }
    },

    async payDues(user) {
      const r = await payRepo.payDuesFromWallet(user.id);
      if (r.status === 'NONE') return { paidPaise: 0 };
      if (r.status === 'INSUFFICIENT') throw new AppError(402, 'INSUFFICIENT_WALLET_BALANCE', 'Top up your wallet to clear dues', { balancePaise: r.balancePaise, requiredPaise: r.duesPaise });
      return { paidPaise: r.paidPaise };
    },

    async payRide(user, ridePublicId, method, idemKey) {
      requireIdem(idemKey);
      const ride = await rideRepo.findRideByPublicId(ridePublicId);
      if (!ride || ride.passenger_id !== user.id) throw new AppError(404, 'RIDE_NOT_FOUND', 'Ride not found');
      if (ride.status !== 'COMPLETED') throw new AppError(409, 'RIDE_NOT_COMPLETED', 'Ride is not completed yet');
      if (ride.payment_status === 'PAID') throw new AppError(409, 'ALREADY_PAID', 'This ride is already paid');
      const amount = Number(ride.final_fare_paise);
      if (method === 'WALLET') {
        const r = await payRepo.payFromWallet({ ride, userId: user.id, amountPaise: amount, purpose: 'RIDE' });
        if (r.status === 'INSUFFICIENT') throw new AppError(402, 'INSUFFICIENT_WALLET_BALANCE', 'Wallet balance is too low', { balancePaise: r.balancePaise, requiredPaise: amount });
        if (r.status === 'APPLIED' && ride.captain_id) notifier.toUser(ride.captain_id, 'payment:update', { rideId: ride.public_id, status: 'PAID', method: 'WALLET' });
        return { status: 'CAPTURED', method: 'WALLET' };
      }
      return ensureOrder(user, { purpose: 'RIDE', method: 'UPI', provider: 'RAZORPAY', amount_paise: amount, ride_id: ride.id }, idemKey);
    },

    async cashCollected(captain, ridePublicId) {
      const ride = await rideRepo.findRideByPublicId(ridePublicId);
      if (!ride || ride.captain_id !== captain.id) throw new AppError(404, 'RIDE_NOT_FOUND', 'Ride not found');
      if (ride.status !== 'COMPLETED') throw new AppError(409, 'RIDE_NOT_COMPLETED', 'Complete the ride first');
      if (ride.payment_method !== 'CASH' && ride.payment_status !== 'PENDING') throw new AppError(409, 'NOT_CASH', 'This ride is not a cash ride');
      if (!(await payRepo.markCashCollected({ ride }))) throw new AppError(409, 'ALREADY_PAID', 'Payment already recorded');
      notifier.toUser(ride.passenger_id, 'payment:update', { rideId: ride.public_id, status: 'PAID', method: 'CASH' });
      return { status: 'PAID', method: 'CASH' };
    },

    // Called by the ride service after completion; payment problems never block completing a ride.
    async onRideCompleted(ride) {
      if (ride.payment_method === 'WALLET') {
        const r = await payRepo.payFromWallet({ ride, userId: ride.passenger_id, amountPaise: Number(ride.final_fare_paise), purpose: 'RIDE' });
        if (r.status === 'APPLIED' || r.status === 'ALREADY_PAID') {
          notifier.toUser(ride.passenger_id, 'payment:update', { rideId: ride.public_id, status: 'PAID', method: 'WALLET' });
          if (ride.captain_id) notifier.toUser(ride.captain_id, 'payment:update', { rideId: ride.public_id, status: 'PAID', method: 'WALLET' });
          return;
        }
      }
      if (ride.payment_method !== 'CASH') {
        notifier.toUser(ride.passenger_id, 'payment:required', { rideId: ride.public_id, amountPaise: Number(ride.final_fare_paise) });
      }
    },

    async onRideCancelled(ride) {
      const fee = Number(ride.cancellation_fee_paise || 0);
      if (fee <= 0 || ride.cancelled_by !== 'PASSENGER') return;
      const r = await payRepo.payFromWallet({ ride, userId: ride.passenger_id, amountPaise: fee, purpose: 'CANCELLATION_FEE' });
      if (r.status !== 'APPLIED' && r.status !== 'DUPLICATE') await payRepo.recordDue({ ride, userId: ride.passenger_id, amountPaise: fee });
    },
  };
}

const txnView = (t) => ({
  id: t.id, direction: t.direction, amountPaise: t.amount_paise, balanceAfterPaise: t.balance_after_paise,
  reason: t.reason, reference: `${t.reference_type}:${t.reference_id}`, createdAt: t.created_at,
});

module.exports = { createPaymentService, IDEM_RE };
