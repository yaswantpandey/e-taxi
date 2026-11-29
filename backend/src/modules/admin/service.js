'use strict';
const { AppError } = require('../../lib/response');
const { istBounds } = require('../../lib/time');
const { IDEM_RE } = require('../payments/service');

const REFUND_ERRORS = {
  NOT_REFUNDABLE: [409, 'NOT_REFUNDABLE', 'This payment cannot be refunded'],
  EXCEEDS: [422, 'REFUND_EXCEEDS', 'Refund exceeds the refundable amount'],
  INVALID_DESTINATION: [422, 'INVALID_REFUND_DESTINATION', 'This payment cannot be refunded to that destination'],
  WALLET_INSUFFICIENT: [409, 'WALLET_INSUFFICIENT', 'Wallet balance is lower than the top-up being refunded'],
};

// Every state-changing admin action writes an audit row (inside the same DB transaction where possible).
function createAdminService({ adminRepo, tripsRepo, userRepo, rideRepo, rideService, payRepo, razorpay, notifier, audit, safetyRepo, now = () => Date.now() }) {
  const page = ({ page: p, limit }) => ({ limit, offset: (p - 1) * limit });

  async function mustUser(publicId) {
    const u = await userRepo.findUserByPublicId(publicId);
    if (!u) throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
    return u;
  }

  async function refund(req, { paymentPublicId, amountPaise, destination, reason, idempotencyKey, disputeId = null }) {
    if (!IDEM_RE.test(String(idempotencyKey || ''))) throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header (16-64 chars) is required');
    const p = await payRepo.findPaymentByPublicId(paymentPublicId);
    if (!p) throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment not found');
    const r = await payRepo.refundPayment(
      { paymentId: p.id, amountPaise, destination, idempotencyKey, reason, adminId: req.user.id, disputeId },
      {
        providerRefund: (providerPaymentId, amt, notes) => razorpay.refund(providerPaymentId, amt, notes),
        auditFn: (trx, before, after) => audit.record(req, { action: 'PAYMENT_REFUND', targetType: 'PAYMENT', targetId: p.public_id, before, after: { ...after, reason } }, trx),
      }
    );
    if (REFUND_ERRORS[r.status]) {
      const [st, code, msg] = REFUND_ERRORS[r.status];
      throw new AppError(st, code, msg, r.remainingPaise !== undefined ? { remainingPaise: r.remainingPaise } : undefined);
    }
    if (r.status === 'APPLIED') notifier.toUser(p.user_id, 'payment:refund', { paymentId: p.public_id, amountPaise, destination });
    return {
      refundId: r.refund.public_id, amountPaise: Number(r.refund.amount_paise), destination: r.refund.destination,
      duplicate: r.status === 'DUPLICATE', paymentStatus: r.paymentStatus,
    };
  }

  return {
    async dashboard() {
      const b = istBounds(now());
      const [d, openSosCount] = await Promise.all([
        adminRepo.dashboard({ since: new Date(now() - 7 * 86400000), todayStart: b.todayStart }),
        safetyRepo.countOpenSos(),
      ]);
      return { ...d, openSosCount };
    },

    async listUsers(q) {
      const rows = await adminRepo.listUsers({ role: q.role, status: q.status, q: q.q, ...page(q) });
      return { items: rows.map((u) => ({ id: u.public_id, name: u.name, email: u.email, role: u.role, status: u.status, blockedReason: u.blocked_reason, createdAt: u.created_at, lastLoginAt: u.last_login_at })) };
    },

    async setUserStatus(req, publicId, status, reason) {
      const u = await mustUser(publicId);
      if (u.role === 'ADMIN') throw new AppError(403, 'CANNOT_BLOCK_ADMIN', 'Admin accounts cannot be blocked from here');
      if (u.status === status) throw new AppError(409, 'NO_CHANGE', `User is already ${status.toLowerCase()}`);
      if (status === 'BLOCKED' && (await rideRepo.findActiveRideForCaptain(u.id) || await rideRepo.findActiveRideForPassenger(u.id))) {
        throw new AppError(409, 'USER_ON_RIDE', 'User has a ride in progress. Cancel it first.');
      }
      await adminRepo.setUserStatus(u.id, { status, reason }, (trx, before) =>
        audit.record(req, { action: status === 'BLOCKED' ? 'USER_BLOCK' : 'USER_UNBLOCK', targetType: 'USER', targetId: u.public_id, before, after: { status, reason: reason || null } }, trx));
      if (status === 'BLOCKED' && u.role === 'CAPTAIN') rideService.onCaptainOffline(u.id);
      return { id: u.public_id, status };
    },

    async listRides(q) {
      const rows = await adminRepo.listRides({ status: q.status, ...page(q) });
      return { items: rows.map((r) => ({
        id: r.public_id, status: r.status, paymentMethod: r.payment_method, paymentStatus: r.payment_status,
        farePaise: r.final_fare_paise ?? r.est_fare_paise, cancellationFeePaise: r.cancellation_fee_paise, cancelledBy: r.cancelled_by,
        pickupAddress: r.pickup_address, dropAddress: r.drop_address, passengerEmail: r.passenger_email, captainEmail: r.captain_email,
        requestedAt: r.requested_at, completedAt: r.completed_at,
      })) };
    },

    async rideDetail(publicId) {
      const r = await rideRepo.findRideByPublicId(publicId);
      if (!r) throw new AppError(404, 'RIDE_NOT_FOUND', 'Ride not found');
      const [passenger, captain, counts, payments] = await Promise.all([
        userRepo.findUserById(r.passenger_id), r.captain_id ? userRepo.findUserById(r.captain_id) : null,
        adminRepo.rideCounts(r.id), tripsRepo.paymentsForRide(r.id),
      ]);
      return {
        id: r.public_id, status: r.status, version: r.version,
        passenger: passenger && { id: passenger.public_id, name: passenger.name, email: passenger.email },
        captain: captain && { id: captain.public_id, name: captain.name, email: captain.email },
        pickup: { lat: r.pickup_lat, lng: r.pickup_lng, address: r.pickup_address }, drop: { lat: r.drop_lat, lng: r.drop_lng, address: r.drop_address },
        estFarePaise: r.est_fare_paise, finalFarePaise: r.final_fare_paise, fareConfigId: r.fare_config_id,
        paymentMethod: r.payment_method, paymentStatus: r.payment_status, otpAttempts: r.otp_attempts,
        cancelledBy: r.cancelled_by, cancelReason: r.cancel_reason, cancellationFeePaise: r.cancellation_fee_paise,
        timestamps: { requested: r.requested_at, accepted: r.accepted_at, arrived: r.arrived_at, started: r.started_at, completed: r.completed_at, cancelled: r.cancelled_at },
        ...counts,
        payments: payments.map((p) => ({ id: p.public_id, purpose: p.purpose, method: p.method, amountPaise: Number(p.amount_paise), refundedPaise: Number(p.refunded_paise || 0), status: p.status })),
      };
    },

    async cancelRide(req, publicId, reason) {
      const { ride, before } = await rideService.cancelByAdmin(publicId, reason);
      await audit.record(req, { action: 'RIDE_CANCEL', targetType: 'RIDE', targetId: ride.public_id, before, after: { status: 'CANCELLED', reason } });
      return { id: ride.public_id, status: ride.status };
    },

    async listPayments(q) {
      const rows = await adminRepo.listPayments({ status: q.status, purpose: q.purpose, ...page(q) });
      return { items: rows.map((p) => ({
        id: p.public_id, purpose: p.purpose, method: p.method, provider: p.provider, amountPaise: Number(p.amount_paise),
        refundedPaise: Number(p.refunded_paise), status: p.status, userEmail: p.user_email, rideId: p.ride_public_id, createdAt: p.created_at,
      })) };
    },

    refund,

    async listDisputes(q) {
      const rows = await adminRepo.listDisputes({ status: q.status, ...page(q) });
      return { items: rows.map((d) => ({
        id: d.public_id, category: d.category, description: d.description, status: d.status, resolution: d.resolution,
        rideId: d.ride_public_id, farePaise: d.final_fare_paise, paymentMethod: d.payment_method,
        raisedBy: { email: d.raised_by_email, role: d.raised_by_role }, createdAt: d.created_at, resolvedAt: d.resolved_at,
      })) };
    },

    async resolveDispute(req, publicId, { status, resolution, refund: refundReq }, idempotencyKey) {
      const d = await adminRepo.findDispute(publicId);
      if (!d) throw new AppError(404, 'DISPUTE_NOT_FOUND', 'Dispute not found');
      if (!['OPEN', 'IN_REVIEW'].includes(d.status)) throw new AppError(409, 'DISPUTE_CLOSED', 'Dispute is already closed');
      let refundResult = null;
      if (refundReq) {
        if (status !== 'RESOLVED') throw new AppError(422, 'REFUND_NEEDS_RESOLVE', 'Refunds can only be issued when resolving in the user\'s favour');
        refundResult = await refund(req, { ...refundReq, reason: `Dispute ${d.public_id}: ${resolution}`.slice(0, 255), idempotencyKey, disputeId: d.id });
      }
      const ok = await adminRepo.resolveDispute(d.id, { status, resolution, adminId: req.user.id }, (trx, before) =>
        audit.record(req, { action: status === 'RESOLVED' ? 'DISPUTE_RESOLVE' : 'DISPUTE_REJECT', targetType: 'DISPUTE', targetId: d.public_id, before, after: { status, resolution, refundId: refundResult?.refundId || null } }, trx));
      if (!ok) throw new AppError(409, 'DISPUTE_CLOSED', 'Dispute is already closed');
      notifier.toUser(d.raised_by, 'dispute:update', { disputeId: d.public_id, status });
      return { id: d.public_id, status, refund: refundResult };
    },

    async fareConfigs() {
      const rows = await adminRepo.listFareConfigs(20);
      const view = (c) => ({
        id: c.id, isActive: Boolean(c.is_active), baseFarePaise: c.base_fare_paise, perKmPaise: c.per_km_paise, perMinPaise: c.per_min_paise,
        minFarePaise: c.min_fare_paise, cancellationFeePaise: c.cancellation_fee_paise, freeCancelWindowSec: c.free_cancel_window_sec, createdAt: c.created_at,
      });
      return { active: rows.find((c) => c.is_active) ? view(rows.find((c) => c.is_active)) : null, history: rows.map(view) };
    },

    async updateFareConfig(req, b) {
      const row = {
        base_fare_paise: b.baseFarePaise, per_km_paise: b.perKmPaise, per_min_paise: b.perMinPaise, min_fare_paise: b.minFarePaise,
        cancellation_fee_paise: b.cancellationFeePaise, free_cancel_window_sec: b.freeCancelWindowSec, currency: 'INR',
      };
      const after = await adminRepo.createFareVersion(row, req.user.id, (trx, before, created) =>
        audit.record(req, { action: 'FARE_CONFIG_UPDATE', targetType: 'FARE_CONFIG', targetId: String(created.id), before: before ? strip(before) : null, after: strip(created) }, trx));
      return { id: after.id, isActive: true };
    },

    async auditLogs(q) {
      const rows = await adminRepo.listAuditLogs({ action: q.action, targetType: q.targetType, ...page(q) });
      const parse = (v) => (v === null || v === undefined ? null : typeof v === 'string' ? JSON.parse(v) : v);
      return { items: rows.map((a) => ({ id: a.id, action: a.action, targetType: a.target_type, targetId: a.target_id, before: parse(a.before_state), after: parse(a.after_state), adminEmail: a.admin_email, ip: a.ip, at: a.created_at })) };
    },
  };
}

const strip = (c) => ({
  id: c.id, base_fare_paise: c.base_fare_paise, per_km_paise: c.per_km_paise, per_min_paise: c.per_min_paise,
  min_fare_paise: c.min_fare_paise, cancellation_fee_paise: c.cancellation_fee_paise, free_cancel_window_sec: c.free_cancel_window_sec,
});

module.exports = { createAdminService };
