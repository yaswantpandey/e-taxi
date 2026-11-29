'use strict';

const n = (v) => Number(v || 0);

// Read side of tips; the money movement + insert lives in payments/repository.js payTip().
function createTipsRepository(db) {
  return {
    findByRide: (rideId) => db('tips').where({ ride_id: rideId }).first(),
    async amountsForRides(rideIds) {
      if (!rideIds.length) return new Map();
      return new Map((await db('tips').whereIn('ride_id', rideIds).select('ride_id', 'amount_paise')).map((r) => [r.ride_id, n(r.amount_paise)]));
    },
    async captainTotals(captainId, since) {
      const row = await db('tips').where({ captain_id: captainId }).first(
        db.raw('COALESCE(SUM(amount_paise), 0) AS total'),
        db.raw('COALESCE(SUM(CASE WHEN created_at >= ? THEN amount_paise END), 0) AS since', [since]),
      );
      return { total: n(row && row.total), since: n(row && row.since) };
    },
  };
}

module.exports = { createTipsRepository };
