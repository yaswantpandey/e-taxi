'use strict';
const { randomUUID } = require('crypto');
const { createMemoryTripsRepo } = require('./memoryAdminRepo');

const clone = (o) => (o ? { ...o } : undefined);
const dup = () => Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' });

// In-memory fakes for the feature repos (promos, places, scheduled, safety, referrals, chat), same
// contracts as the Knex versions. Spread the result into buildContainer overrides.
function createMemoryFeatureRepos({ authRepo, rideRepo, captainRepo, payRepo, tripsRepo }) {
  let seq = 1;
  const rideOf = (id) => rideRepo._rides.find((r) => r.id === id);

  const promos = [];
  const redemptions = [];
  const withCount = (p) => p && { ...p, redemptions: redemptions.filter((r) => r.promo_id === p.id).length };
  const promoRepo = {
    _promos: promos, _redemptions: redemptions,
    async create(row) {
      if (promos.some((p) => p.code === row.code)) return null;
      const p = { id: seq++, public_id: randomUUID(), created_at: new Date(), ...row };
      promos.push(p);
      return withCount(clone(p));
    },
    list: async () => [...promos].sort((a, b) => b.id - a.id).map((p) => withCount(clone(p))),
    findByCode: async (code) => clone(promos.find((p) => p.code === code)),
    findById: async (id) => clone(promos.find((p) => p.id === id)),
    findByPublicId: async (pid) => withCount(clone(promos.find((p) => p.public_id === pid))),
    async deactivate(id) { const p = promos.find((x) => x.id === id); if (!p || !p.active) return false; p.active = false; return true; },
    async redemptionCounts(promoId, userId) {
      const rs = redemptions.filter((r) => r.promo_id === promoId);
      return { total: rs.length, mine: rs.filter((r) => r.user_id === userId).length };
    },
    async insertRedemption(row) {
      if (redemptions.some((r) => r.ride_id === row.ride_id)) return false;
      redemptions.push({ id: seq++, ...row });
      return true;
    },
  };

  const places = [];
  const placesRepo = {
    _places: places,
    listForUser: async (uid) => places.filter((p) => p.user_id === uid).map(clone),
    countForUser: async (uid) => places.filter((p) => p.user_id === uid).length,
    findByLabel: async (uid, label) => clone(places.find((p) => p.user_id === uid && p.label === label)),
    async create(row) {
      if (row.label !== 'CUSTOM' && places.some((p) => p.user_id === row.user_id && p.label === row.label)) throw dup();
      const p = { id: seq++, public_id: randomUUID(), ...row };
      places.push(p);
      return clone(p);
    },
    async update(id, patch) { const p = places.find((x) => x.id === id); Object.assign(p, patch); return clone(p); },
    async remove(uid, pid) {
      const i = places.findIndex((p) => p.user_id === uid && p.public_id === pid);
      if (i < 0) return false;
      places.splice(i, 1);
      return true;
    },
  };

  const sched = [];
  const schedView = (s) => s && { ...s, ride_public_id: s.ride_id ? rideOf(s.ride_id)?.public_id : null };
  const scheduledRepo = {
    _rows: sched,
    async create(row) { const s = { id: seq++, public_id: randomUUID(), ride_id: null, fail_reason: null, ...row }; sched.push(s); return schedView(clone(s)); },
    listForUser: async (uid) => sched.filter((s) => s.passenger_id === uid).sort((a, b) => b.pickup_at - a.pickup_at).map((s) => schedView(clone(s))),
    countScheduled: async (uid) => sched.filter((s) => s.passenger_id === uid && s.status === 'SCHEDULED').length,
    findByPublicId: async (pid) => schedView(clone(sched.find((s) => s.public_id === pid))),
    async cancel(uid, pid) { const s = sched.find((x) => x.passenger_id === uid && x.public_id === pid && x.status === 'SCHEDULED'); if (!s) return false; s.status = 'CANCELLED'; return true; },
    findDue: async (cutoff) => sched.filter((s) => s.status === 'SCHEDULED' && s.pickup_at <= cutoff).sort((a, b) => a.pickup_at - b.pickup_at).map(clone),
    async claim(id) { const s = sched.find((x) => x.id === id); if (!s || s.status !== 'SCHEDULED') return false; s.status = 'DISPATCHED'; return true; },
    async markDispatched(id, rideId) { sched.find((x) => x.id === id).ride_id = rideId; },
    async markFailed(id, reason) { Object.assign(sched.find((x) => x.id === id), { status: 'FAILED', fail_reason: reason }); },
  };

  const sos = [];
  const shares = [];
  const safetyRepo = {
    _sos: sos, _shares: shares,
    countSosForRide: async (rideId) => sos.filter((s) => s.ride_id === rideId).length,
    async createSos(row) { const s = { id: seq++, public_id: randomUUID(), created_at: new Date(), resolved_at: null, note: null, ...row }; sos.push(s); return clone(s); },
    async listSos({ status }) {
      return sos.filter((s) => !status || s.status === status).sort((a, b) => b.id - a.id).map((s) => {
        const u = authRepo._users.find((x) => x.id === s.user_id);
        const r = rideOf(s.ride_id);
        return { ...s, user_name: u?.name, user_email: u?.email, ride_public_id: r?.public_id, ride_status: r?.status };
      });
    },
    findSosByPublicId: async (pid) => clone(sos.find((s) => s.public_id === pid)),
    async resolveSos(id, { adminId, note }) {
      const s = sos.find((x) => x.id === id);
      if (!s || s.status !== 'OPEN') return false;
      Object.assign(s, { status: 'RESOLVED', resolved_by: adminId, resolved_at: new Date(), note: note || null });
      return true;
    },
    countOpenSos: async () => sos.filter((s) => s.status === 'OPEN').length,
    async replaceShare(rideId, hash) {
      shares.filter((s) => s.ride_id === rideId && !s.revoked_at).forEach((s) => (s.revoked_at = new Date()));
      shares.push({ id: seq++, ride_id: rideId, token_hash: hash, expires_at: null, revoked_at: null });
    },
    async revokeShares(rideId) { shares.filter((s) => s.ride_id === rideId && !s.revoked_at).forEach((s) => (s.revoked_at = new Date())); },
    findShareByHash: async (hash) => clone(shares.find((s) => s.token_hash === hash)),
  };

  // Referral fields live on the shared memory user objects (like users.referral_code / referred_by).
  const rewards = [];
  const userOf = (id) => authRepo._users.find((u) => u.id === id);
  const referralRepo = {
    _rewards: rewards,
    async setCode(uid, code) {
      const u = userOf(uid);
      if (u.referral_code) return 'HAS_CODE';
      if (authRepo._users.some((x) => x.referral_code === code)) return 'TAKEN';
      u.referral_code = code;
      return 'SET';
    },
    getCode: async (uid) => userOf(uid)?.referral_code || null,
    findUserByCode: async (code) => { const u = authRepo._users.find((x) => x.referral_code === code); return u && { id: u.id, role: u.role, status: u.status }; },
    async setReferredBy(uid, referrerId) { const u = userOf(uid); if (u.referred_by) return false; u.referred_by = referrerId; u.referred_at = new Date(); return true; },
    countCompletedRides: async (uid) => rideRepo._rides.filter((r) => r.passenger_id === uid && r.status === 'COMPLETED').length,
    stats: async (uid) => ({
      referredCount: authRepo._users.filter((u) => u.referred_by === uid).length,
      earnedPaise: rewards.filter((r) => r.referrer_id === uid).reduce((s, r) => s + r.amount_paise, 0),
    }),
    findReward: async (refereeId) => clone(rewards.find((r) => r.referee_id === refereeId)),
    async insertReward(row) { if (rewards.some((r) => r.referee_id === row.referee_id)) return false; rewards.push({ id: seq++, ...row }); return true; },
  };

  const messages = [];
  const chatRepo = {
    _messages: messages,
    async insert(row) { const m = { id: seq++, ...row }; messages.push(m); return clone(m); },
    listForRide: async (rideId) => messages.filter((m) => m.ride_id === rideId).sort((a, b) => a.id - b.id).map(clone),
  };

  // Admin read models over the stores above (same contract as admin/features.repository.js).
  const trips = tripsRepo || createMemoryTripsRepo({ authRepo, captainRepo, rideRepo, payRepo });
  const page = (arr, { limit, offset }) => ({ rows: arr.slice(offset, offset + limit), total: arr.length });
  const IST = 330 * 60000;
  const appliedAt = (u) => u.referred_at || u.created_at || null;
  const adminFeaturesRepo = {
    async listRatings({ minStars, maxStars, role, limit, offset }) {
      const rows = trips._ratings.filter((g) => (!minStars || g.stars >= minStars) && (!maxStars || g.stars <= maxStars) && (!role || userOf(g.rater_id)?.role === role))
        .sort((a, b) => b.id - a.id).map((g) => {
          const a = userOf(g.rater_id);
          const b = userOf(g.ratee_id);
          return { ...g, hidden: Boolean(g.hidden), ride_public_id: rideOf(g.ride_id)?.public_id, rater_name: a?.name, rater_role: a?.role, ratee_name: b?.name, ratee_role: b?.role };
        });
      return page(rows, { limit, offset });
    },
    lowestCaptains: async ({ minCount, limit }) => [...captainRepo._profiles.entries()].filter(([, p]) => Number(p.rating_count || 0) >= minCount)
      .sort(([, a], [, b]) => a.rating_avg - b.rating_avg || b.rating_count - a.rating_count).slice(0, limit)
      .map(([uid, p]) => { const u = userOf(uid); return { public_id: u.public_id, name: u.name, email: u.email, rating_avg: p.rating_avg, rating_count: p.rating_count }; }),
    findRating: async (id) => clone(trips._ratings.find((g) => g.id === id)),
    async setRatingHidden(id, { hidden, reason, adminId }, auditFn) {
      const g = trips._ratings.find((x) => x.id === id);
      if (!g || Boolean(g.hidden) === hidden) return null;
      const before = { hidden: Boolean(g.hidden), reason: g.hidden_reason || null };
      Object.assign(g, hidden ? { hidden: true, hidden_reason: reason, hidden_by: adminId, hidden_at: new Date() } : { hidden: false, hidden_reason: null, hidden_by: null, hidden_at: null });
      const visible = trips._ratings.filter((x) => x.ratee_id === g.ratee_id && !x.hidden);
      const count = visible.length;
      const avg = count ? Math.round((visible.reduce((s, x) => s + x.stars, 0) / count) * 100) / 100 : 0;
      const prof = userOf(g.ratee_id).role === 'CAPTAIN' ? captainRepo._profiles.get(g.ratee_id) : trips._passengerProfiles.get(g.ratee_id);
      if (prof) Object.assign(prof, { rating_avg: avg, rating_count: count });
      await auditFn(null, before, { ratingAvg: avg, ratingCount: count });
      return { ratingAvg: avg, ratingCount: count };
    },

    async listScheduled({ status, limit, offset }) {
      const rows = sched.filter((x) => !status || x.status === status).sort((a, b) => b.pickup_at - a.pickup_at || b.id - a.id)
        .map((x) => { const u = userOf(x.passenger_id); return { ...schedView(clone(x)), passenger_name: u?.name, passenger_email: u?.email }; });
      return page(rows, { limit, offset });
    },
    findScheduled: async (pid) => clone(sched.find((x) => x.public_id === pid)),
    async cancelScheduled(id, reason, auditFn) {
      const x = sched.find((r) => r.id === id);
      if (!x || x.status !== 'SCHEDULED') return false;
      Object.assign(x, { status: 'CANCELLED', fail_reason: String(reason).slice(0, 255) });
      await auditFn(null);
      return true;
    },

    async referralSummary() {
      return { totalReferrals: authRepo._users.filter((u) => u.referred_by).length, rewardedReferrals: rewards.length, rewardPaise: rewards.reduce((s, r) => s + r.amount_paise, 0) };
    },
    async listReferrals({ limit, offset, windowMs }) {
      const referred = authRepo._users.filter((u) => u.referred_by).sort((a, b) => b.id - a.id);
      const rows = referred.map((e) => {
        const f = userOf(e.referred_by);
        const w = rewards.find((r) => r.referee_id === e.id);
        const at = appliedAt(e);
        const inWindow = referred.filter((x) => x.referred_by === e.referred_by && appliedAt(x) && at && appliedAt(x) <= at && at - appliedAt(x) <= windowMs).length;
        return {
          referrer_id: f.id, referrer_name: f.name, referrer_email: f.email, referee_name: e.name, referee_email: e.email,
          applied_at: at, rewarded_at: w ? w.created_at : null, amount_paise: w ? w.amount_paise : null, referrer_window_count: inWindow,
        };
      });
      return page(rows, { limit, offset });
    },
    async referralLeaderboard(limit) {
      const by = new Map();
      for (const u of authRepo._users.filter((x) => x.referred_by)) by.set(u.referred_by, (by.get(u.referred_by) || 0) + 1);
      return [...by.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, limit).map(([id, count]) => {
        const f = userOf(id);
        return { name: f.name, email: f.email, count, earned_paise: rewards.filter((r) => r.referrer_id === id).reduce((s, r) => s + r.amount_paise, 0) };
      });
    },

    rideMessages: async (rideId) => messages.filter((m) => m.ride_id === rideId).sort((a, b) => a.id - b.id).map((m) => ({ ...m, sender_name: userOf(m.sender_id)?.name })),

    async analytics({ start, end }) {
      const inRange = (d) => d && d >= start && d < end;
      const rs = rideRepo._rides.filter((r) => inRange(r.requested_at));
      const day = (d) => new Date(d.getTime() + IST).toISOString().slice(0, 10);
      const daily = new Map();
      for (const r of rs) {
        const k = day(r.requested_at);
        const d = daily.get(k) || { date: k, rides: 0, completed: 0, cancelled: 0, revenuePaise: 0, discountPaise: 0 };
        d.rides += 1;
        if (r.status === 'COMPLETED') Object.assign(d, { completed: d.completed + 1, revenuePaise: d.revenuePaise + Number(r.final_fare_paise || 0), discountPaise: d.discountPaise + Number(r.discount_paise || 0) });
        if (r.status === 'CANCELLED') d.cancelled += 1;
        daily.set(k, d);
      }
      const mix = new Map();
      for (const r of rs) mix.set(r.payment_method, (mix.get(r.payment_method) || 0) + 1);
      return {
        daily: [...daily.values()],
        paymentMix: [...mix.entries()].map(([method, count]) => ({ method, count })),
        activeCaptains: new Set(rs.filter((r) => r.status === 'COMPLETED' && r.captain_id).map((r) => r.captain_id)).size,
        newUsers: authRepo._users.filter((u) => u.role !== 'ADMIN' && inRange(u.created_at)).length,
      };
    },
  };

  return {
    tripsRepo: trips,
    promoRepo, placesRepo, scheduledRepo, safetyRepo, referralRepo, chatRepo, adminFeaturesRepo,
  };
}

module.exports = { createMemoryFeatureRepos };
