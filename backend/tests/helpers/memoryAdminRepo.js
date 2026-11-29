'use strict';
const { randomUUID } = require('crypto');

const ACTIVE = ['SEARCHING', 'ACCEPTED', 'ARRIVED', 'STARTED'];
const clone = (o) => (o ? { ...o } : undefined);

// In-memory trips repo (ratings/history/earnings/disputes) over the other memory stores.
function createMemoryTripsRepo({ authRepo, captainRepo, rideRepo, payRepo }) {
  const ratings = [];
  const disputes = [];
  const passengerProfiles = new Map();
  let seq = 1;
  const pprof = (uid) => { if (!passengerProfiles.has(uid)) passengerProfiles.set(uid, { rating_avg: 0, rating_count: 0 }); return passengerProfiles.get(uid); };

  return {
    _ratings: ratings, _disputes: disputes, _passengerProfiles: passengerProfiles,
    async createRating({ rideId, raterId, rateeId, rateeRole, stars, comment }) {
      if (ratings.some((r) => r.ride_id === rideId && r.rater_id === raterId)) return false;
      ratings.push({ id: seq++, ride_id: rideId, rater_id: raterId, ratee_id: rateeId, stars, comment, hidden: false, created_at: new Date() });
      const p = rateeRole === 'CAPTAIN' ? captainRepo._profiles.get(rateeId) : pprof(rateeId);
      const count = Number(p.rating_count || 0) + 1;
      p.rating_avg = Math.round(((Number(p.rating_avg || 0) * (count - 1) + stars) / count) * 100) / 100;
      p.rating_count = count;
      return true;
    },
    findRating: async (rideId, raterId) => clone(ratings.find((r) => r.ride_id === rideId && r.rater_id === raterId)),
    async passengerRating(uid) { const p = passengerProfiles.get(uid); return p && p.rating_count ? { avg: p.rating_avg, count: p.rating_count } : null; },
    async listRatingsReceived(uid, { limit, beforeId }) {
      return ratings.filter((r) => r.ratee_id === uid && !r.hidden && (!beforeId || r.id < beforeId)).sort((a, b) => b.id - a.id).slice(0, limit)
        .map((r) => ({ ...r, rater_name: authRepo._users.find((u) => u.id === r.rater_id)?.name }));
    },
    async listRidesForUser({ role, userId, limit, beforeId }) {
      const key = role === 'CAPTAIN' ? 'captain_id' : 'passenger_id';
      return rideRepo._rides.filter((r) => r[key] === userId && !ACTIVE.includes(r.status) && (!beforeId || r.id < beforeId))
        .sort((a, b) => b.id - a.id).slice(0, limit).map(clone);
    },
    async ratedRideIds(raterId, ids) { return new Set(ratings.filter((r) => r.rater_id === raterId && ids.includes(r.ride_id)).map((r) => r.ride_id)); },
    async earningsSummary(cid, { todayStart, weekStart, monthStart }) {
      const done = rideRepo._rides.filter((r) => r.captain_id === cid && r.status === 'COMPLETED');
      const since = (d) => done.filter((r) => new Date(r.completed_at) >= d);
      const sum = (rs) => rs.reduce((s, r) => s + Number(r.final_fare_paise || 0), 0);
      return {
        today: sum(since(todayStart)), today_trips: since(todayStart).length,
        week: sum(since(weekStart)), week_trips: since(weekStart).length,
        month: sum(since(monthStart)), month_trips: since(monthStart).length,
        total: sum(done), total_trips: done.length,
        unpaid: sum(done.filter((r) => r.payment_status !== 'PAID')),
        cash: sum(done.filter((r) => r.payment_method === 'CASH' && r.payment_status === 'PAID')),
      };
    },
    paymentsForRide: async (rideId) => payRepo._payments.filter((p) => p.ride_id === rideId).map(clone),
    hasOpenDispute: async (rideId, uid) => disputes.some((d) => d.ride_id === rideId && d.raised_by === uid && ['OPEN', 'IN_REVIEW'].includes(d.status)),
    async createDispute({ rideId, raisedBy, category, description }) {
      const d = { id: seq++, public_id: randomUUID(), ride_id: rideId, raised_by: raisedBy, category, description, status: 'OPEN', resolution: null, created_at: new Date(), resolved_at: null };
      disputes.push(d);
      return clone(d);
    },
    listDisputesForUser: async (uid) => disputes.filter((d) => d.raised_by === uid).map((d) => ({ ...d, ride_public_id: rideRepo._rides.find((r) => r.id === d.ride_id)?.public_id })),
  };
}

function createMemoryAudit() {
  const logs = [];
  let seq = 1;
  return {
    logs,
    async record(req, e) {
      logs.push({ id: seq++, admin_id: req.user.id, action: e.action, target_type: e.targetType, target_id: e.targetId ? String(e.targetId) : null, before_state: e.before ?? null, after_state: e.after ?? null, ip: req.ip, created_at: new Date() });
    },
  };
}

// fare_config table stand-in shared by the fare repo and the admin repo.
function createMemoryFareStore(initial) {
  const rows = [{ ...initial, is_active: true, created_at: new Date() }];
  let seq = initial.id + 1;
  return {
    rows,
    fareRepo: { getActiveConfig: async () => clone(rows.find((r) => r.is_active)), getConfigById: async (id) => clone(rows.find((r) => r.id === id)) },
    async createVersion(row, adminId) {
      const before = rows.find((r) => r.is_active);
      if (before) before.is_active = false;
      const created = { id: seq++, ...row, is_active: true, created_by: adminId, created_at: new Date() };
      rows.push(created);
      return { before: clone(before), created: clone(created) };
    },
  };
}

function createMemoryAdminRepo({ authRepo, captainRepo, rideRepo, payRepo, tripsRepo, audit, fareStore }) {
  const slice = (arr, { limit, offset }) => arr.slice(offset, offset + limit);
  return {
    async dashboard({ since, todayStart }) {
      const rides = rideRepo._rides;
      const rev = payRepo._payments.filter((p) => ['RIDE', 'CANCELLATION_FEE'].includes(p.purpose) && ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(p.status));
      const net = (ps) => ps.reduce((s, p) => s + p.amount_paise - (p.refunded_paise || 0), 0);
      const newUsers = authRepo._users.filter((u) => (u.created_at || new Date()) >= since);
      return {
        rides: { total: rides.length, today: rides.filter((r) => r.created_at >= todayStart).length, active: rides.filter((r) => ACTIVE.includes(r.status)).length, completed: rides.filter((r) => r.status === 'COMPLETED').length, cancelled: rides.filter((r) => r.status === 'CANCELLED').length },
        onlineCaptains: [...captainRepo._profiles.values()].filter((p) => p.is_online && p.approval_status === 'APPROVED').length,
        pendingApprovals: [...captainRepo._profiles.values()].filter((p) => p.approval_status === 'PENDING').length,
        openDisputes: tripsRepo._disputes.filter((d) => ['OPEN', 'IN_REVIEW'].includes(d.status)).length,
        revenue: { totalPaise: net(rev), todayPaise: net(rev.filter((p) => (p.created_at || new Date()) >= todayStart)) },
        newUsers7d: { passengers: newUsers.filter((u) => u.role === 'PASSENGER').length, captains: newUsers.filter((u) => u.role === 'CAPTAIN').length },
      };
    },
    async listUsers({ role, status, q, limit, offset }) {
      const ql = q && q.toLowerCase();
      return slice(authRepo._users.filter((u) => (!role || u.role === role) && (!status || u.status === status) && (!ql || u.email.includes(ql) || u.name.toLowerCase().includes(ql))).sort((a, b) => b.id - a.id), { limit, offset });
    },
    async setUserStatus(uid, { status, reason }, auditFn) {
      const u = authRepo._users.find((x) => x.id === uid);
      const before = { status: u.status, blocked_reason: u.blocked_reason || null };
      Object.assign(u, { status, blocked_reason: status === 'BLOCKED' ? reason : null });
      if (status === 'BLOCKED') {
        authRepo._tokens.filter((t) => t.user_id === uid && !t.revoked_at).forEach((t) => Object.assign(t, { revoked_at: new Date(), revoke_reason: 'ADMIN_BLOCK' }));
        const p = captainRepo._profiles.get(uid);
        if (p) p.is_online = false;
      }
      await auditFn(null, before);
    },
    async listRides({ status, limit, offset }) {
      const email = (id) => authRepo._users.find((u) => u.id === id)?.email;
      return slice(rideRepo._rides.filter((r) => !status || r.status === status).sort((a, b) => b.id - a.id), { limit, offset })
        .map((r) => ({ ...r, passenger_email: email(r.passenger_id), captain_email: r.captain_id ? email(r.captain_id) : null }));
    },
    rideCounts: async (rideId) => ({ offers: rideRepo._offers.filter((o) => o.ride_id === rideId).length, trackPoints: rideRepo._locs.filter((l) => l.ride_id === rideId).length }),
    async listPayments({ status, purpose, limit, offset }) {
      return slice(payRepo._payments.filter((p) => (!status || p.status === status) && (!purpose || p.purpose === purpose)).sort((a, b) => b.id - a.id), { limit, offset })
        .map((p) => ({ ...p, user_email: authRepo._users.find((u) => u.id === p.user_id)?.email, ride_public_id: rideRepo._rides.find((r) => r.id === p.ride_id)?.public_id }));
    },
    async listAuditLogs({ action, targetType, limit, offset }) {
      return slice(audit.logs.filter((a) => (!action || a.action === action) && (!targetType || a.target_type === targetType)).sort((a, b) => b.id - a.id), { limit, offset })
        .map((a) => ({ ...a, admin_email: authRepo._users.find((u) => u.id === a.admin_id)?.email }));
    },
    listFareConfigs: async (limit) => [...fareStore.rows].sort((a, b) => b.id - a.id).slice(0, limit).map(clone),
    async createFareVersion(row, adminId, auditFn) {
      const { before, created } = await fareStore.createVersion(row, adminId);
      await auditFn(null, before, created);
      return created;
    },
    async listDisputes({ status, limit, offset }) {
      return slice(tripsRepo._disputes.filter((d) => !status || d.status === status).sort((a, b) => b.id - a.id), { limit, offset }).map((d) => {
        const r = rideRepo._rides.find((x) => x.id === d.ride_id);
        const u = authRepo._users.find((x) => x.id === d.raised_by);
        return { ...d, ride_public_id: r.public_id, final_fare_paise: r.final_fare_paise, payment_method: r.payment_method, raised_by_email: u.email, raised_by_role: u.role };
      });
    },
    findDispute: async (pid) => clone(tripsRepo._disputes.find((d) => d.public_id === pid)),
    async resolveDispute(id, { status, resolution, adminId }, auditFn) {
      const d = tripsRepo._disputes.find((x) => x.id === id);
      if (!['OPEN', 'IN_REVIEW'].includes(d.status)) return false;
      const before = { status: d.status, resolution: d.resolution };
      Object.assign(d, { status, resolution, resolved_by: adminId, resolved_at: new Date() });
      await auditFn(null, before);
      return true;
    },
  };
}

module.exports = { createMemoryTripsRepo, createMemoryAdminRepo, createMemoryAudit, createMemoryFareStore };
