'use strict';
const { randomUUID } = require('crypto');

const isDup = (e) => e && (e.code === 'ER_DUP_ENTRY' || e.errno === 1062);
const NUMS = ['value', 'max_discount_paise', 'min_fare_paise', 'max_redemptions', 'per_user_limit'];
const norm = (p) => {
  if (!p) return p;
  for (const k of NUMS) if (p[k] !== null && p[k] !== undefined) p[k] = Number(p[k]);
  p.active = Boolean(p.active);
  if (p.redemptions !== undefined) p.redemptions = Number(p.redemptions);
  return p;
};

function createPromoRepository(db) {
  const promos = () => db('promo_codes');
  const withCount = () => promos().select('promo_codes.*', db('promo_redemptions').count('*').whereRaw('promo_redemptions.promo_id = promo_codes.id').as('redemptions'));

  return {
    // Returns null on duplicate code.
    async create(row) {
      const public_id = randomUUID();
      try {
        await promos().insert({ public_id, ...row });
      } catch (e) {
        if (isDup(e)) return null;
        throw e;
      }
      return norm(await withCount().where({ public_id }).first());
    },
    list: async (limit = 100) => (await withCount().orderBy('id', 'desc').limit(limit)).map(norm),
    findByCode: async (code) => norm(await promos().where({ code }).first()),
    findById: async (id) => norm(await promos().where({ id }).first()),
    findByPublicId: async (pid) => norm(await withCount().where({ public_id: pid }).first()),
    deactivate: async (id) => (await promos().where({ id, active: true }).update({ active: false })) === 1,
    async redemptionCounts(promoId, userId) {
      const r = await db('promo_redemptions').where({ promo_id: promoId })
        .first(db.raw('COUNT(*) AS total'), db.raw('COALESCE(SUM(user_id = ?), 0) AS mine', [userId]));
      return { total: Number(r.total || 0), mine: Number(r.mine || 0) };
    },
    // UNIQUE(ride_id): a replayed completion never redeems twice.
    async insertRedemption(row) {
      try {
        await db('promo_redemptions').insert(row);
        return true;
      } catch (e) {
        if (isDup(e)) return false;
        throw e;
      }
    },
  };
}

module.exports = { createPromoRepository };
