'use strict';
const { AppError } = require('../../lib/response');
const { IST_OFFSET_MS } = require('../../lib/time');

const DAY = 86400000;
const HOUR = 3600000;
const MAX_RANGE_DAYS = 366;
const DEFAULT_RANGE_DAYS = 30;
const FAST_REWARD_MS = HOUR;
const BURST_WINDOW_MS = 24 * HOUR;
const BURST_LIMIT = 10;
const LOWEST_MIN_RATINGS = 3;

// IST calendar day <-> UTC instant of its midnight.
const dayStart = (ymd) => Date.parse(`${ymd}T00:00:00Z`) - IST_OFFSET_MS;
const istYmd = (ms) => new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
const paged = (q, { rows, total }, map) => ({ items: rows.map(map), total, page: q.page, pageSize: q.limit });

function createAdminFeaturesService({ adminFeaturesRepo, rideRepo, notifier, audit, now = () => Date.now() }) {
  const page = ({ page: p, limit }) => ({ limit, offset: (p - 1) * limit });

  async function setHidden(req, id, hidden, reason) {
    const r = await adminFeaturesRepo.findRating(id);
    if (!r) throw new AppError(404, 'RATING_NOT_FOUND', 'Rating not found');
    const avg = await adminFeaturesRepo.setRatingHidden(id, { hidden, reason, adminId: req.user.id }, (trx, before, after) =>
      audit.record(req, { action: hidden ? 'RATING_HIDE' : 'RATING_UNHIDE', targetType: 'RATING', targetId: id, before, after: { hidden, reason: reason || null, ...after } }, trx));
    if (!avg) throw new AppError(409, 'NO_CHANGE', hidden ? 'Rating is already hidden' : 'Rating is not hidden');
    return { id, hidden, ...avg };
  }

  return {
    // ---------- ratings ----------
    listRatings: async (q) => paged(q, await adminFeaturesRepo.listRatings({ minStars: q.minStars, maxStars: q.maxStars, role: q.role, ...page(q) }), (r) => ({
      id: r.id, stars: r.stars, comment: r.comment || null, hidden: r.hidden, hiddenReason: r.hidden_reason || null, hiddenAt: r.hidden_at || null,
      ridePublicId: r.ride_public_id, raterName: r.rater_name, raterRole: r.rater_role, rateeName: r.ratee_name, rateeRole: r.ratee_role, createdAt: r.created_at,
    })),
    lowestCaptains: async () => (await adminFeaturesRepo.lowestCaptains({ minCount: LOWEST_MIN_RATINGS, limit: 20 })).map((c) => ({
      captainId: c.public_id, name: c.name, email: c.email, ratingAvg: Number(c.rating_avg), ratingCount: Number(c.rating_count),
    })),
    hideRating: (req, id, reason) => setHidden(req, id, true, reason),
    unhideRating: (req, id) => setHidden(req, id, false),

    // ---------- scheduled rides ----------
    listScheduled: async (q) => paged(q, await adminFeaturesRepo.listScheduled({ status: q.status, ...page(q) }), (r) => ({
      id: r.public_id, status: r.status, pickupAt: new Date(r.pickup_at).toISOString(), createdAt: r.created_at || null,
      passengerName: r.passenger_name, passengerEmail: r.passenger_email, paymentMethod: r.payment_method, promoCode: r.promo_code || null,
      pickup: { lat: Number(r.pickup_lat), lng: Number(r.pickup_lng), address: r.pickup_address || null },
      drop: { lat: Number(r.drop_lat), lng: Number(r.drop_lng), address: r.drop_address || null },
      failReason: r.fail_reason || null, ridePublicId: r.ride_public_id || null,
    })),
    async cancelScheduled(req, publicId, reason) {
      const s = await adminFeaturesRepo.findScheduled(publicId);
      if (!s) throw new AppError(404, 'SCHEDULED_NOT_FOUND', 'Scheduled ride not found');
      const ok = s.status === 'SCHEDULED' && await adminFeaturesRepo.cancelScheduled(s.id, reason, (trx) =>
        audit.record(req, { action: 'SCHEDULED_RIDE_CANCEL', targetType: 'SCHEDULED_RIDE', targetId: s.public_id, before: { status: 'SCHEDULED' }, after: { status: 'CANCELLED', reason } }, trx));
      if (!ok) throw new AppError(409, 'NOT_CANCELLABLE', 'Only a ride that is still scheduled can be cancelled');
      notifier.toUser(s.passenger_id, 'scheduled:update', { id: s.public_id, status: 'CANCELLED', rideId: null });
      return { id: s.public_id, status: 'CANCELLED' };
    },

    // ---------- referrals ----------
    async referralSummary() {
      const s = await adminFeaturesRepo.referralSummary();
      // Each reward credits both the referrer and the referee.
      return { totalReferrals: s.totalReferrals, rewardedReferrals: s.rewardedReferrals, totalPaidPaise: s.rewardPaise * 2 };
    },
    listReferrals: async (q) => paged(q, await adminFeaturesRepo.listReferrals({ ...page(q), windowMs: BURST_WINDOW_MS }), (r) => {
      const reasons = [];
      if (r.rewarded_at && r.applied_at && new Date(r.rewarded_at) - new Date(r.applied_at) <= FAST_REWARD_MS) reasons.push('rewarded within 1 hour of applying code');
      if (r.referrer_window_count > BURST_LIMIT) reasons.push(`referrer had ${r.referrer_window_count} referrals in 24 hours`);
      return {
        referrerName: r.referrer_name, referrerEmail: r.referrer_email, refereeName: r.referee_name, refereeEmail: r.referee_email,
        appliedAt: r.applied_at || null, rewardedAt: r.rewarded_at || null, amountPaise: r.amount_paise ?? null,
        suspicious: reasons.length > 0, suspiciousReason: reasons.join('; ') || null,
      };
    }),
    referralLeaderboard: async () => (await adminFeaturesRepo.referralLeaderboard(20)).map((r) => ({ name: r.name, email: r.email, count: r.count, earnedPaise: r.earned_paise })),

    // ---------- ride chat (privileged read, always audited) ----------
    async viewRideMessages(req, ridePublicId, reason) {
      const ride = await rideRepo.findRideByPublicId(ridePublicId);
      if (!ride) throw new AppError(404, 'RIDE_NOT_FOUND', 'Ride not found');
      const rows = await adminFeaturesRepo.rideMessages(ride.id);
      await audit.record(req, { action: 'RIDE_CHAT_VIEW', targetType: 'RIDE', targetId: ride.public_id, after: { reason, messageCount: rows.length } });
      return { messages: rows.map((m) => ({ id: m.id, senderRole: m.sender_role, senderName: m.sender_name, body: m.body, createdAt: new Date(m.created_at).toISOString() })) };
    },

    // ---------- analytics ----------
    async analytics({ from, to }) {
      const toDay = to || istYmd(now());
      const fromDay = from || istYmd(dayStart(toDay) - (DEFAULT_RANGE_DAYS - 1) * DAY);
      const start = dayStart(fromDay);
      const end = dayStart(toDay) + DAY;
      if (!Number.isFinite(start) || !Number.isFinite(end)) throw new AppError(400, 'INVALID_RANGE', 'Dates must be valid YYYY-MM-DD');
      const days = Math.round((end - start) / DAY);
      if (days < 1) throw new AppError(400, 'INVALID_RANGE', '"from" must be on or before "to"');
      if (days > MAX_RANGE_DAYS) throw new AppError(400, 'INVALID_RANGE', `Range can be at most ${MAX_RANGE_DAYS} days`);

      const a = await adminFeaturesRepo.analytics({ start: new Date(start), end: new Date(end) });
      const byDate = new Map(a.daily.map((d) => [d.date, d]));
      const daily = Array.from({ length: days }, (_, i) => {
        const date = istYmd(start + i * DAY);
        return byDate.get(date) || { date, rides: 0, completed: 0, cancelled: 0, revenuePaise: 0, discountPaise: 0 };
      });
      const sum = (k) => daily.reduce((s, d) => s + d[k], 0);
      const completed = sum('completed');
      const revenuePaise = sum('revenuePaise');
      return {
        from: fromDay, to: toDay,
        totals: {
          rides: sum('rides'), completed, cancelled: sum('cancelled'), revenuePaise, discountPaise: sum('discountPaise'),
          avgFarePaise: completed ? Math.round(revenuePaise / completed) : 0, activeCaptains: a.activeCaptains, newUsers: a.newUsers,
        },
        daily,
        paymentMix: [...a.paymentMix].sort((x, y) => y.count - x.count),
      };
    },
  };
}

module.exports = { createAdminFeaturesService, MAX_RANGE_DAYS, dayStart, istYmd };
