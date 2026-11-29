'use strict';
const logger = require('../../lib/logger');

const parseStops = (v) => (typeof v === 'string' ? JSON.parse(v) : v) || [];
const DEFAULTS = Object.freeze({ maxOffers: 10, maxSearchMs: 3 * 60 * 1000, retryMs: 10000 });

/**
 * Sequential nearest-captain dispatcher.
 * One open offer per ride at a time; each offer expires after OFFER_TIMEOUT_SEC and moves to the
 * next-nearest eligible captain (never re-offering the same captain). If nobody accepts within
 * maxSearchMs / maxOffers the ride ends as NO_CAPTAIN.
 *
 * Timers are in-process (single API instance). For horizontal scaling, move them to a shared
 * queue (e.g. BullMQ/Redis) — correctness is already guarded by DB compare-and-set updates.
 */
function createMatcher({ rideRepo, notifier, config, captainFilter, scheduler = { set: setTimeout, clear: clearTimeout }, now = () => Date.now(), opts = {} }) {
  const o = { ...DEFAULTS, ...opts };
  const timeoutMs = config.OFFER_TIMEOUT_SEC * 1000;
  const state = new Map(); // rideId -> { timer, offerId, captainId }
  const locks = new Map();

  // Serialize work per ride so timer callbacks and API calls never interleave.
  function withLock(rideId, fn) {
    const prev = locks.get(rideId) || Promise.resolve();
    const next = prev.then(fn, fn).catch((e) => logger.error({ err: e, rideId }, 'matcher error'));
    locks.set(rideId, next);
    next.finally(() => { if (locks.get(rideId) === next) locks.delete(rideId); });
    return next;
  }

  function clear(rideId) {
    const s = state.get(rideId);
    if (s && s.timer) scheduler.clear(s.timer);
    state.delete(rideId);
    return s;
  }

  async function dispatchNext(rideId) {
    const ride = await rideRepo.findRideById(rideId);
    if (!ride || ride.status !== 'SEARCHING') return clear(rideId);

    const offered = await rideRepo.offeredCaptainIds(ride.id);
    const elapsed = now() - new Date(ride.requested_at || ride.created_at).getTime();
    if (offered.length >= o.maxOffers || elapsed >= o.maxSearchMs) return noCaptain(ride);

    // Captains with an active destination filter are skipped unless the drop is near their destination.
    const cands = await rideRepo.findNearbyCaptains({
      lat: ride.pickup_lat, lng: ride.pickup_lng, radiusM: config.MATCH_RADIUS_M, excludeIds: offered, limit: captainFilter ? 10 : 1,
    });
    let cand = null;
    for (const c of cands) {
      if (!captainFilter || (await captainFilter(c.userId, ride))) { cand = c; break; }
    }
    if (!cand) {
      notifier.toUser(ride.passenger_id, 'ride:searching', { rideId: ride.public_id, offersSent: offered.length });
      const timer = scheduler.set(() => withLock(rideId, () => dispatchNext(rideId)), o.retryMs);
      state.set(rideId, { timer });
      return;
    }

    const expiresAt = new Date(now() + timeoutMs);
    const offer = await rideRepo.createOffer({ rideId: ride.id, captainId: cand.userId, distanceM: cand.distanceM, expiresAt });
    const timer = scheduler.set(() => withLock(rideId, () => expire(rideId, offer.id, cand.userId)), timeoutMs);
    state.set(rideId, { timer, offerId: offer.id, captainId: cand.userId });

    notifier.toUser(cand.userId, 'offer:new', {
      offerId: offer.id,
      rideId: ride.public_id,
      pickup: { lat: ride.pickup_lat, lng: ride.pickup_lng, address: ride.pickup_address },
      drop: { lat: ride.drop_lat, lng: ride.drop_lng, address: ride.drop_address },
      stops: parseStops(ride.stops).map(({ lat, lng, address }) => ({ lat, lng, address })),
      estFarePaise: ride.est_fare_paise,
      estDistanceM: ride.est_distance_m,
      estDurationS: ride.est_duration_s,
      distanceToPickupM: cand.distanceM,
      paymentMethod: ride.payment_method,
      expiresAt: expiresAt.toISOString(),
      timeoutSec: config.OFFER_TIMEOUT_SEC,
    });
  }

  async function expire(rideId, offerId, captainId) {
    if (await rideRepo.updateOfferStatus(offerId, 'OFFERED', 'EXPIRED')) {
      notifier.toUser(captainId, 'offer:expired', { offerId });
    }
    state.delete(rideId);
    await dispatchNext(rideId);
  }

  async function noCaptain(ride) {
    clear(ride.id);
    if (await rideRepo.transition(ride.id, 'SEARCHING', ride.version, { status: 'NO_CAPTAIN' })) {
      notifier.toUser(ride.passenger_id, 'ride:update', { rideId: ride.public_id, status: 'NO_CAPTAIN' });
    }
  }

  return {
    start: (rideId) => withLock(rideId, () => dispatchNext(rideId)),

    // Captain declined: move straight to the next captain without waiting for the timeout.
    rejected: (rideId, offerId) => withLock(rideId, async () => {
      const s = state.get(rideId);
      if (s && s.offerId === offerId) clear(rideId);
      await dispatchNext(rideId);
    }),

    accepted: (rideId) => withLock(rideId, async () => { clear(rideId); }),

    // Ride cancelled while searching: withdraw the open offer.
    cancelled: (rideId) => withLock(rideId, async () => {
      const s = clear(rideId);
      if (s && s.offerId && (await rideRepo.updateOfferStatus(s.offerId, 'OFFERED', 'CANCELLED'))) {
        notifier.toUser(s.captainId, 'offer:withdrawn', { offerId: s.offerId });
      }
    }),

    _state: state,
  };
}

module.exports = { createMatcher, DEFAULTS };
