'use strict';
const logger = require('../../lib/logger');
const { stopsOf } = require('./service');

const TICK_MS = 60000;
const realScheduler = {
  set: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return t; },
  clear: (t) => clearTimeout(t),
};

/**
 * Turns due scheduled rides into normal bookings. Every tick it claims rows whose
 * pickup_at - lead <= now (compare-and-set, so concurrent instances never double-book), then books
 * through rideService.bookPlanned â€” the same quote/promo/wallet checks as a manual booking.
 * Failures (active ride, low wallet, invalid promo, no route...) mark the row FAILED with a reason.
 */
function createScheduledDispatcher({ scheduledRepo, rideService, rideRepo, userRepo, notifier, bookingHooks, config, scheduler = realScheduler, now = () => Date.now() }) {
  const leadMs = config.SCHEDULE_DISPATCH_LEAD_MIN * 60000;
  let timer = null;
  let running = false;

  async function dispatchOne(row) {
    if (!(await scheduledRepo.claim(row.id))) return null;
    const emit = (status, rideId = null) => notifier.toUser(row.passenger_id, 'scheduled:update', { id: row.public_id, status, rideId });
    try {
      const u = await userRepo.findUserById(row.passenger_id);
      if (!u || u.status !== 'ACTIVE') throw Object.assign(new Error('Account is not active'), { expose: true });
      const ride = await rideService.bookPlanned(
        { id: u.id, publicId: u.public_id, role: 'PASSENGER' },
        {
          pickup: { lat: row.pickup_lat, lng: row.pickup_lng, address: row.pickup_address || undefined },
          drop: { lat: row.drop_lat, lng: row.drop_lng, address: row.drop_address || undefined },
          stops: stopsOf(row).map((x) => ({ lat: Number(x.lat), lng: Number(x.lng), address: x.address || undefined })),
          paymentMethod: row.payment_method, promoCode: row.promo_code || undefined,
        },
        bookingHooks,
      );
      const stored = await rideRepo.findRideByPublicId(ride.id);
      await scheduledRepo.markDispatched(row.id, stored.id);
      emit('DISPATCHED', ride.id);
      return 'DISPATCHED';
    } catch (e) {
      // AppError messages are user-facing; anything else is reported generically.
      const reason = e && e.expose ? e.message : 'Could not book this ride';
      if (!(e && e.expose)) logger.error({ err: e, scheduledId: row.public_id }, 'scheduled dispatch failed');
      await scheduledRepo.markFailed(row.id, reason);
      emit('FAILED');
      return 'FAILED';
    }
  }

  async function tick() {
    if (running) return { skipped: true };
    running = true;
    const out = { dispatched: 0, failed: 0 };
    try {
      for (const row of await scheduledRepo.findDue(new Date(now() + leadMs))) {
        const r = await dispatchOne(row);
        if (r === 'DISPATCHED') out.dispatched++;
        if (r === 'FAILED') out.failed++;
      }
    } finally {
      running = false;
    }
    return out;
  }

  function loop() {
    timer = scheduler.set(async () => {
      try { await tick(); } catch (e) { logger.error({ err: e }, 'scheduled dispatcher tick failed'); }
      if (timer !== null) loop();
    }, TICK_MS);
  }

  return {
    tick,
    start() { if (timer === null) loop(); },
    stop() { if (timer !== null) scheduler.clear(timer); timer = null; },
  };
}

module.exports = { createScheduledDispatcher, TICK_MS };
