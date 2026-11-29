'use strict';
const { AppError } = require('../../lib/response');

const MIN_AHEAD_MS = 30 * 60000;
const MAX_AHEAD_MS = 7 * 86400000;
const MAX_PENDING = 3;

const stopsOf = (r) => (typeof r.stops === 'string' ? JSON.parse(r.stops) : r.stops) || [];
const view = (r) => ({
  id: r.public_id,
  pickup: { lat: r.pickup_lat, lng: r.pickup_lng, address: r.pickup_address || null },
  drop: { lat: r.drop_lat, lng: r.drop_lng, address: r.drop_address || null },
  stops: stopsOf(r).map((x) => ({ lat: Number(x.lat), lng: Number(x.lng), address: x.address || null })),
  paymentMethod: r.payment_method,
  pickupAt: new Date(r.pickup_at).toISOString(),
  status: r.status,
  rideId: r.ride_public_id || null,
  failReason: r.fail_reason || null,
});

function createScheduledService({ scheduledRepo, promos, now = () => Date.now() }) {
  return {
    async schedule(user, { pickup, drop, stops, paymentMethod, pickupAt, promoCode }) {
      const at = new Date(pickupAt).getTime();
      if (at < now() + MIN_AHEAD_MS || at > now() + MAX_AHEAD_MS) {
        throw new AppError(400, 'INVALID_PICKUP_TIME', 'Pickup time must be between 30 minutes and 7 days from now');
      }
      if ((await scheduledRepo.countScheduled(user.id)) >= MAX_PENDING) {
        throw new AppError(409, 'SCHEDULE_LIMIT', `You can have up to ${MAX_PENDING} scheduled rides`);
      }
      if (promoCode) await promos.exists(user, promoCode); // fully re-validated against the fare at dispatch
      const row = await scheduledRepo.create({
        passenger_id: user.id,
        pickup_lat: pickup.lat, pickup_lng: pickup.lng, pickup_address: pickup.address || null,
        drop_lat: drop.lat, drop_lng: drop.lng, drop_address: drop.address || null,
        ...(stops && stops.length ? { stops: JSON.stringify(stops.map((x) => ({ lat: x.lat, lng: x.lng, address: x.address || null }))) } : {}),
        payment_method: paymentMethod, promo_code: promoCode || null, pickup_at: new Date(at), status: 'SCHEDULED',
      });
      return view(row);
    },
    list: async (user) => (await scheduledRepo.listForUser(user.id)).map(view),
    async cancel(user, publicId) {
      if (!(await scheduledRepo.cancel(user.id, publicId))) {
        const r = await scheduledRepo.findByPublicId(publicId);
        if (!r || r.passenger_id !== user.id) throw new AppError(404, 'SCHEDULED_NOT_FOUND', 'Scheduled ride not found');
        throw new AppError(409, 'NOT_CANCELLABLE', 'This scheduled ride can no longer be cancelled');
      }
      return view(await scheduledRepo.findByPublicId(publicId));
    },
  };
}

module.exports = { createScheduledService, view, stopsOf, MIN_AHEAD_MS, MAX_AHEAD_MS, MAX_PENDING };
