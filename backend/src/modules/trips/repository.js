'use strict';
const { randomUUID } = require('crypto');

const isDup = (e) => e && (e.code === 'ER_DUP_ENTRY' || e.errno === 1062);
const ACTIVE = ['SEARCHING', 'ACCEPTED', 'ARRIVED', 'STARTED'];
const num = (v) => (v === null || v === undefined ? v : Number(v));

// Ratings, history, earnings and user-raised disputes. Parameterized Knex queries only.
function createTripsRepository(db) {
  return {
    // Insert rating + update the ratee's running average atomically (row lock on the profile).
    async createRating({ rideId, raterId, rateeId, rateeRole, stars, comment }) {
      try {
        return await db.transaction(async (trx) => {
          await trx('ratings').insert({ ride_id: rideId, rater_id: raterId, ratee_id: rateeId, stars, comment: comment || null });
          const table = rateeRole === 'CAPTAIN' ? 'captain_profiles' : 'passenger_profiles';
          const p = await trx(table).where({ user_id: rateeId }).forUpdate().first();
          if (p) {
            const count = Number(p.rating_count) + 1;
            const avg = Math.round(((Number(p.rating_avg) * Number(p.rating_count) + stars) / count) * 100) / 100;
            await trx(table).where({ user_id: rateeId }).update({ rating_avg: avg, rating_count: count });
          }
          return true;
        });
      } catch (e) {
        if (isDup(e)) return false; // UNIQUE(ride_id, rater_id): one rating per party per ride
        throw e;
      }
    },
    findRating: (rideId, raterId) => db('ratings').where({ ride_id: rideId, rater_id: raterId }).first(),
    async passengerRating(userId) {
      const p = await db('passenger_profiles').where({ user_id: userId }).first('rating_avg', 'rating_count');
      return p && Number(p.rating_count) ? { avg: Number(p.rating_avg), count: Number(p.rating_count) } : null;
    },
    async listRatingsReceived(userId, { limit, beforeId }) {
      const q = db('ratings as r').join('users as u', 'u.id', 'r.rater_id').where({ 'r.ratee_id': userId, 'r.hidden': false })
        .orderBy('r.id', 'desc').limit(limit).select('r.id', 'r.stars', 'r.comment', 'r.created_at', 'u.name as rater_name');
      if (beforeId) q.where('r.id', '<', beforeId);
      return q;
    },

    async listRidesForUser({ role, userId, limit, beforeId }) {
      const q = db('rides').where(role === 'CAPTAIN' ? 'captain_id' : 'passenger_id', userId).whereNotIn('status', ACTIVE)
        .orderBy('id', 'desc').limit(limit);
      if (beforeId) q.where('id', '<', beforeId);
      return (await q).map((r) => ({ ...r, est_fare_paise: num(r.est_fare_paise), final_fare_paise: num(r.final_fare_paise), pickup_lat: num(r.pickup_lat), pickup_lng: num(r.pickup_lng), drop_lat: num(r.drop_lat), drop_lng: num(r.drop_lng) }));
    },
    async ratedRideIds(raterId, rideIds) {
      if (!rideIds.length) return new Set();
      return new Set((await db('ratings').where({ rater_id: raterId }).whereIn('ride_id', rideIds).select('ride_id')).map((r) => r.ride_id));
    },

    async earningsSummary(captainId, { todayStart, weekStart, monthStart }) {
      const row = await db('rides').where({ captain_id: captainId, status: 'COMPLETED' }).first(
        db.raw('COALESCE(SUM(CASE WHEN completed_at >= ? THEN final_fare_paise END), 0) AS today', [todayStart]),
        db.raw('COALESCE(SUM(CASE WHEN completed_at >= ? THEN 1 END), 0) AS today_trips', [todayStart]),
        db.raw('COALESCE(SUM(CASE WHEN completed_at >= ? THEN final_fare_paise END), 0) AS week', [weekStart]),
        db.raw('COALESCE(SUM(CASE WHEN completed_at >= ? THEN 1 END), 0) AS week_trips', [weekStart]),
        db.raw('COALESCE(SUM(CASE WHEN completed_at >= ? THEN final_fare_paise END), 0) AS month', [monthStart]),
        db.raw('COALESCE(SUM(CASE WHEN completed_at >= ? THEN 1 END), 0) AS month_trips', [monthStart]),
        db.raw('COALESCE(SUM(final_fare_paise), 0) AS total'),
        db.raw('COUNT(*) AS total_trips'),
        db.raw("COALESCE(SUM(CASE WHEN payment_status <> 'PAID' THEN final_fare_paise END), 0) AS unpaid"),
        db.raw("COALESCE(SUM(CASE WHEN payment_method = 'CASH' AND payment_status = 'PAID' THEN final_fare_paise END), 0) AS cash"),
      );
      const out = {};
      for (const [k, v] of Object.entries(row || {})) out[k] = Number(v || 0);
      return out;
    },

    paymentsForRide: (rideId) => db('payments').where({ ride_id: rideId }).orderBy('id', 'asc')
      .select('public_id', 'purpose', 'method', 'provider', 'amount_paise', 'refunded_paise', 'status', 'created_at'),

    hasOpenDispute: async (rideId, userId) => Boolean(await db('disputes').where({ ride_id: rideId, raised_by: userId }).whereIn('status', ['OPEN', 'IN_REVIEW']).first()),
    async createDispute({ rideId, raisedBy, category, description }) {
      const public_id = randomUUID();
      await db('disputes').insert({ public_id, ride_id: rideId, raised_by: raisedBy, category, description });
      return db('disputes').where({ public_id }).first();
    },
    listDisputesForUser: (userId) => db('disputes as d').join('rides as r', 'r.id', 'd.ride_id').where('d.raised_by', userId)
      .orderBy('d.id', 'desc').limit(50).select('d.public_id', 'd.category', 'd.description', 'd.status', 'd.resolution', 'd.created_at', 'd.resolved_at', 'r.public_id as ride_public_id'),
  };
}

module.exports = { createTripsRepository };
