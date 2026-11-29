'use strict';
const { AppError } = require('../../lib/response');

const invalid = (message) => new AppError(400, 'PROMO_INVALID', message);

// Discount against a fare: percent (capped) or flat, never more than the fare and never negative.
function computeDiscount(promo, farePaise) {
  const fare = Math.max(0, Math.floor(Number(farePaise) || 0));
  if (!promo || fare < (promo.min_fare_paise || 0)) return 0;
  let d = promo.type === 'PERCENT' ? Math.floor((fare * promo.value) / 100) : promo.value;
  if (promo.max_discount_paise !== null && promo.max_discount_paise !== undefined) d = Math.min(d, promo.max_discount_paise);
  return Math.max(0, Math.min(d, fare));
}

const view = (p) => ({
  id: p.public_id, code: p.code, type: p.type, value: p.value, maxDiscountPaise: p.max_discount_paise ?? null, minFarePaise: p.min_fare_paise || 0,
  validFrom: p.valid_from || null, validTo: p.valid_to || null, maxRedemptions: p.max_redemptions ?? null, perUserLimit: p.per_user_limit,
  active: p.active, redemptions: p.redemptions || 0, createdAt: p.created_at,
});

function createPromoService({ promoRepo, audit, now = () => Date.now() }) {
  // Usability for a given user and fare. Messages are user-facing.
  async function usable(user, rawCode, farePaise) {
    const code = String(rawCode || '').trim().toUpperCase();
    const p = await promoRepo.findByCode(code);
    if (!p || !p.active) throw invalid('This promo code is not valid');
    const t = now();
    if (p.valid_from && new Date(p.valid_from).getTime() > t) throw invalid('This promo code is not active yet');
    if (p.valid_to && new Date(p.valid_to).getTime() < t) throw invalid('This promo code has expired');
    const c = await promoRepo.redemptionCounts(p.id, user.id);
    if (p.max_redemptions !== null && p.max_redemptions !== undefined && c.total >= p.max_redemptions) throw invalid('This promo code has been fully used');
    if (c.mine >= p.per_user_limit) throw invalid('You have already used this promo code');
    if (farePaise !== undefined && farePaise < (p.min_fare_paise || 0)) throw invalid(`This promo needs a minimum fare of ₹${p.min_fare_paise / 100}`);
    return p;
  }

  return {
    computeDiscount,
    async validate(user, { code, estimateFarePaise }) {
      const p = await usable(user, code, estimateFarePaise);
      return { code: p.code, discountPaise: computeDiscount(p, estimateFarePaise) };
    },
    forBooking: (user, code, estFarePaise) => usable(user, code, estFarePaise),
    // Existence/active check only (fare unknown yet), used when scheduling.
    exists: (user, code) => usable(user, code, undefined),

    // Completion: discount against the FINAL fare, with the promo pinned at booking.
    async discountForRide(ride, finalFarePaise) {
      if (!ride.promo_id) return 0;
      return computeDiscount(await promoRepo.findById(ride.promo_id), finalFarePaise);
    },
    recordRedemption: (ride, discountPaise) =>
      promoRepo.insertRedemption({ promo_id: ride.promo_id, user_id: ride.passenger_id, ride_id: ride.id, discount_paise: discountPaise }),

    // ---------- admin ----------
    list: async () => (await promoRepo.list()).map(view),
    async create(req, b) {
      if (b.validFrom && b.validTo && new Date(b.validFrom) >= new Date(b.validTo)) throw new AppError(400, 'INVALID_DATES', 'validTo must be after validFrom');
      const p = await promoRepo.create({
        code: b.code, type: b.type, value: b.value, max_discount_paise: b.maxDiscountPaise ?? null, min_fare_paise: b.minFarePaise ?? 0,
        valid_from: b.validFrom ? new Date(b.validFrom) : null, valid_to: b.validTo ? new Date(b.validTo) : null,
        max_redemptions: b.maxRedemptions ?? null, per_user_limit: b.perUserLimit ?? 1, active: true, created_by: req.user.id,
      });
      if (!p) throw new AppError(409, 'PROMO_EXISTS', 'A promo with this code already exists');
      await audit.record(req, { action: 'PROMO_CREATE', targetType: 'PROMO', targetId: p.public_id, after: view(p) });
      return view(p);
    },
    async deactivate(req, publicId) {
      const p = await promoRepo.findByPublicId(publicId);
      if (!p) throw new AppError(404, 'PROMO_NOT_FOUND', 'Promo not found');
      if (!(await promoRepo.deactivate(p.id))) throw new AppError(409, 'NO_CHANGE', 'Promo is already inactive');
      await audit.record(req, { action: 'PROMO_DEACTIVATE', targetType: 'PROMO', targetId: p.public_id, before: { active: true }, after: { active: false } });
      return { id: p.public_id, active: false };
    },
  };
}

module.exports = { createPromoService, computeDiscount };
