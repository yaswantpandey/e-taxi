'use strict';

const num = (v) => (v === null || v === undefined ? v : Number(v));
const total = async (qb) => num((await qb.clearSelect().clearOrder().count({ n: '*' }).first()).n);
// IST calendar day of a UTC timestamp column, without relying on MySQL time-zone tables.
// Formatted as a string so the driver never converts it through the server's local zone.
const istDay = (col) => `DATE_FORMAT(DATE_ADD(${col}, INTERVAL 330 MINUTE), '%Y-%m-%d')`;

// Admin read models + moderation for ratings, scheduled rides, referrals, ride chat and analytics.
function createAdminFeaturesRepository(db) {
  // Running averages on the profile tables always exclude hidden ratings.
  async function recomputeAverage(trx, rateeId) {
    const u = await trx('users').where({ id: rateeId }).first('role');
    const table = u && u.role === 'CAPTAIN' ? 'captain_profiles' : 'passenger_profiles';
    const agg = await trx('ratings').where({ ratee_id: rateeId, hidden: false }).first(db.raw('COUNT(*) AS n'), db.raw('AVG(stars) AS avg'));
    const count = num(agg.n) || 0;
    const avg = count ? Math.round(Number(agg.avg) * 100) / 100 : 0;
    await trx(table).where({ user_id: rateeId }).update({ rating_avg: avg, rating_count: count });
    return { ratingAvg: avg, ratingCount: count };
  }

  return {
    // ---------- ratings ----------
    async listRatings({ minStars, maxStars, role, limit, offset }) {
      const base = () => {
        const qb = db('ratings as g').join('users as a', 'a.id', 'g.rater_id').join('users as b', 'b.id', 'g.ratee_id').join('rides as r', 'r.id', 'g.ride_id');
        if (minStars) qb.where('g.stars', '>=', minStars);
        if (maxStars) qb.where('g.stars', '<=', maxStars);
        if (role) qb.where('a.role', role);
        return qb;
      };
      const [rows, n] = await Promise.all([
        base().orderBy('g.id', 'desc').limit(limit).offset(offset).select(
          'g.id', 'g.stars', 'g.comment', 'g.hidden', 'g.hidden_reason', 'g.hidden_at', 'g.created_at', 'r.public_id as ride_public_id',
          'a.name as rater_name', 'a.role as rater_role', 'b.name as ratee_name', 'b.role as ratee_role'),
        total(base()),
      ]);
      return { rows: rows.map((x) => ({ ...x, hidden: Boolean(x.hidden) })), total: n };
    },
    lowestCaptains: ({ minCount, limit }) => db('captain_profiles as p').join('users as u', 'u.id', 'p.user_id')
      .where('p.rating_count', '>=', minCount).orderBy([{ column: 'p.rating_avg', order: 'asc' }, { column: 'p.rating_count', order: 'desc' }]).limit(limit)
      .select('u.public_id', 'u.name', 'u.email', 'p.rating_avg', 'p.rating_count'),
    findRating: (id) => db('ratings').where({ id }).first(),
    // Flip + recompute + audit in one transaction. Returns null when already in that state.
    async setRatingHidden(id, { hidden, reason, adminId }, auditFn) {
      return db.transaction(async (trx) => {
        const before = await trx('ratings').where({ id }).forUpdate().first('ratee_id', 'hidden', 'hidden_reason');
        if (!before || Boolean(before.hidden) === hidden) return null;
        await trx('ratings').where({ id }).update(hidden
          ? { hidden: true, hidden_reason: reason, hidden_by: adminId, hidden_at: trx.fn.now() }
          : { hidden: false, hidden_reason: null, hidden_by: null, hidden_at: null });
        const avg = await recomputeAverage(trx, before.ratee_id);
        await auditFn(trx, { hidden: Boolean(before.hidden), reason: before.hidden_reason || null }, avg);
        return avg;
      });
    },

    // ---------- scheduled rides ----------
    async listScheduled({ status, limit, offset }) {
      const base = () => {
        const qb = db('scheduled_rides as s').join('users as u', 'u.id', 's.passenger_id').leftJoin('rides as r', 'r.id', 's.ride_id');
        if (status) qb.where('s.status', status);
        return qb;
      };
      const [rows, n] = await Promise.all([
        base().orderBy('s.pickup_at', 'desc').orderBy('s.id', 'desc').limit(limit).offset(offset)
          .select('s.*', 'u.name as passenger_name', 'u.email as passenger_email', 'r.public_id as ride_public_id'),
        total(base()),
      ]);
      return { rows, total: n };
    },
    findScheduled: (publicId) => db('scheduled_rides').where({ public_id: publicId }).first(),
    // Compare-and-set on SCHEDULED so it cannot race the dispatcher's claim.
    async cancelScheduled(id, reason, auditFn) {
      return db.transaction(async (trx) => {
        const n = await trx('scheduled_rides').where({ id, status: 'SCHEDULED' }).update({ status: 'CANCELLED', fail_reason: String(reason).slice(0, 255) });
        if (n !== 1) return false;
        await auditFn(trx);
        return true;
      });
    },

    // ---------- referrals ----------
    async referralSummary() {
      const [refs, rewards] = await Promise.all([
        db('users').whereNotNull('referred_by').count({ n: '*' }).first(),
        db('referral_rewards').first(db.raw('COUNT(*) AS n'), db.raw('COALESCE(SUM(amount_paise), 0) AS s')),
      ]);
      return { totalReferrals: num(refs.n), rewardedReferrals: num(rewards.n), rewardPaise: num(rewards.s) };
    },
    async listReferrals({ limit, offset, windowMs }) {
      const base = () => db('users as e').join('users as f', 'f.id', 'e.referred_by').whereNotNull('e.referred_by');
      const [rows, n] = await Promise.all([
        base().leftJoin('referral_rewards as w', 'w.referee_id', 'e.id')
          .orderBy('e.id', 'desc').limit(limit).offset(offset)
          .select('f.id as referrer_id', 'f.name as referrer_name', 'f.email as referrer_email', 'e.name as referee_name', 'e.email as referee_email',
            db.raw('COALESCE(e.referred_at, e.created_at) AS applied_at'), 'w.created_at as rewarded_at', 'w.amount_paise',
            // Referrals by the same referrer in the 24 h up to this one.
            db.raw(`(SELECT COUNT(*) FROM users x WHERE x.referred_by = e.referred_by
              AND COALESCE(x.referred_at, x.created_at) BETWEEN DATE_SUB(COALESCE(e.referred_at, e.created_at), INTERVAL ? SECOND) AND COALESCE(e.referred_at, e.created_at)) AS referrer_window_count`, [Math.round(windowMs / 1000)])),
        total(base()),
      ]);
      return { rows: rows.map((r) => ({ ...r, amount_paise: num(r.amount_paise), referrer_window_count: num(r.referrer_window_count) })), total: n };
    },
    referralLeaderboard: async (limit) => (await db('users as e').join('users as f', 'f.id', 'e.referred_by')
      .groupBy('f.id', 'f.name', 'f.email').orderBy('count', 'desc').orderBy('f.id', 'asc').limit(limit)
      .select('f.name', 'f.email', db.raw('COUNT(*) AS count'),
        db.raw('(SELECT COALESCE(SUM(w.amount_paise), 0) FROM referral_rewards w WHERE w.referrer_id = f.id) AS earned_paise')))
      .map((r) => ({ ...r, count: num(r.count), earned_paise: num(r.earned_paise) })),

    // ---------- ride chat ----------
    rideMessages: (rideId) => db('ride_messages as m').join('users as u', 'u.id', 'm.sender_id').where('m.ride_id', rideId)
      .orderBy('m.id', 'asc').limit(1000).select('m.id', 'm.sender_role', 'm.body', 'm.created_at', 'u.name as sender_name'),

    // ---------- analytics (ride day = IST day of requested_at) ----------
    async analytics({ start, end }) {
      const inRange = (qb, col) => qb.where(col, '>=', start).where(col, '<', end);
      const [daily, mix, active, users] = await Promise.all([
        inRange(db('rides'), 'requested_at').groupByRaw(istDay('requested_at')).select(
          db.raw(`${istDay('requested_at')} AS day`),
          db.raw('COUNT(*) AS rides'),
          db.raw("COALESCE(SUM(status = 'COMPLETED'), 0) AS completed"),
          db.raw("COALESCE(SUM(status = 'CANCELLED'), 0) AS cancelled"),
          db.raw("COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN final_fare_paise END), 0) AS revenue"),
          db.raw("COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN discount_paise END), 0) AS discount")),
        inRange(db('rides'), 'requested_at').groupBy('payment_method').select('payment_method as method').count({ n: '*' }),
        inRange(db('rides'), 'requested_at').where({ status: 'COMPLETED' }).countDistinct({ n: 'captain_id' }).first(),
        inRange(db('users'), 'created_at').whereNot({ role: 'ADMIN' }).count({ n: '*' }).first(),
      ]);
      return {
        daily: daily.map((d) => ({ date: String(d.day), rides: num(d.rides), completed: num(d.completed), cancelled: num(d.cancelled), revenuePaise: num(d.revenue), discountPaise: num(d.discount) })),
        paymentMix: mix.map((m) => ({ method: m.method, count: num(m.n) })),
        activeCaptains: num(active.n), newUsers: num(users.n),
      };
    },
  };
}

module.exports = { createAdminFeaturesRepository };
