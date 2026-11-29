'use strict';
const { randomUUID } = require('crypto');
const { AppError } = require('../../lib/response');
const { assertTransition, ACTIVE_STATUSES } = require('./stateMachine');
const { MAX_OTP_ATTEMPTS } = require('./otp');
const { computeFare, settleFare } = require('../fare/engine');
const { haversineM } = require('../maps/service');

const ARRIVE_RADIUS_M = 300;
const DROP_MISMATCH_M = 1000;
const AVG_CITY_SPEED_MS = 6.5; // ~23 km/h for live ETA approximation
const ETA_DETOUR = 1.35;
const DB_LOC_WRITE_MS = 5000;
const TRACK_WRITE_MS = 3000;

function createRideService({
  rideRepo, userRepo, captainRepo, fareRepo, fareService, maps, matcher, notifier, otp, locationGuard,
  tripsRepo, tipsRepo, promos, paymentHooks = {}, completionHooks = [], now = () => Date.now(),
}) {
  const lastDbWrite = new Map();
  const lastTrackWrite = new Map();
  const activeCache = new Map(); // captainId -> { ride, at }

  // Payment side effects must never roll back or block a ride state change; failures are logged
  // and the ride stays payable (payment_status PENDING).
  async function runPaymentHook(name, ride) {
    if (!paymentHooks[name]) return;
    try {
      await paymentHooks[name](ride);
    } catch (e) {
      require('../../lib/logger').error({ err: e, rideId: ride.public_id, hook: name }, 'payment hook failed');
    }
  }
  // Same contract for post-completion side effects (referral rewards, ...).
  async function runCompletionHooks(ride) {
    for (const hook of completionHooks) {
      try {
        await hook(ride);
      } catch (e) {
        require('../../lib/logger').error({ err: e, rideId: ride.public_id }, 'completion hook failed');
      }
    }
  }

  const notFound = () => new AppError(404, 'RIDE_NOT_FOUND', 'Ride not found');
  const etaFrom = (from, to) => (from && to ? Math.round((haversineM(from, to) * ETA_DETOUR) / AVG_CITY_SPEED_MS) : null);
  const pickupOf = (r) => ({ lat: r.pickup_lat, lng: r.pickup_lng });
  const dropOf = (r) => ({ lat: r.drop_lat, lng: r.drop_lng });
  const stopsOf = (r) => (typeof r.stops === 'string' ? JSON.parse(r.stops) : r.stops) || [];
  const stopIndex = (r) => Number(r.current_stop_index || 0);

  // Object-level authorization: only the ride's own passenger or assigned captain can see/act on it.
  async function loadOwned(user, publicId) {
    const ride = await rideRepo.findRideByPublicId(publicId);
    if (!ride) throw notFound();
    const owns = (user.role === 'PASSENGER' && ride.passenger_id === user.id) || (user.role === 'CAPTAIN' && ride.captain_id === user.id);
    if (!owns) throw notFound(); // 404, not 403: don't confirm the ride exists
    return ride;
  }

  async function view(ride, viewer) {
    const v = {
      id: ride.public_id,
      status: ride.status,
      pickup: { ...pickupOf(ride), address: ride.pickup_address },
      drop: { ...dropOf(ride), address: ride.drop_address },
      estDistanceM: ride.est_distance_m,
      estDurationS: ride.est_duration_s,
      estFarePaise: ride.est_fare_paise,
      finalFarePaise: ride.final_fare_paise ?? null,
      fareBreakdown: ride.fare_breakdown ? (typeof ride.fare_breakdown === 'string' ? JSON.parse(ride.fare_breakdown) : ride.fare_breakdown) : null,
      paymentMethod: ride.payment_method,
      paymentStatus: ride.payment_status,
      cancellationFeePaise: ride.cancellation_fee_paise || 0,
      discountPaise: Number(ride.discount_paise || 0),
      cancelledBy: ride.cancelled_by || null,
      routePolyline: ride.route_polyline || null,
      stops: stopsOf(ride).map((x) => ({ lat: x.lat, lng: x.lng, address: x.address || null, reachedAt: x.reachedAt || null })),
      currentStopIndex: stopIndex(ride),
      tipPaise: 0,
      requestedAt: ride.requested_at, acceptedAt: ride.accepted_at || null, arrivedAt: ride.arrived_at || null,
      startedAt: ride.started_at || null, completedAt: ride.completed_at || null, cancelledAt: ride.cancelled_at || null,
      myRating: null,
    };
    if (ride.status === 'COMPLETED' && tripsRepo) {
      const mine = await tripsRepo.findRating(ride.id, viewer.id);
      v.myRating = mine ? mine.stars : null;
    }
    if (ride.status === 'COMPLETED' && tipsRepo) {
      const tip = await tipsRepo.findByRide(ride.id);
      v.tipPaise = tip ? Number(tip.amount_paise) : 0;
    }
    if (viewer.role === 'PASSENGER') {
      // OTP is shown only to the passenger, only while waiting to start.
      if (['ACCEPTED', 'ARRIVED'].includes(ride.status)) v.otp = otp.forRide(ride.public_id);
      if (ride.captain_id) {
        const [cap, veh, prof] = await Promise.all([userRepo.findUserById(ride.captain_id), captainRepo.getVehicle(ride.captain_id), captainRepo.getProfile(ride.captain_id)]);
        v.captain = {
          name: cap ? cap.name.split(' ')[0] : 'Captain',
          rating: prof ? Number(prof.rating_avg || 0) : null,
          vehicle: veh ? { number: veh.vehicle_number, model: veh.model, color: veh.color || null } : null,
        };
        if (ACTIVE_STATUSES.includes(ride.status)) {
          const fix = locationGuard.lastFix(ride.captain_id);
          if (fix) v.captainLocation = { lat: fix.lat, lng: fix.lng };
        }
      }
    } else {
      const [p, rating] = await Promise.all([userRepo.findUserById(ride.passenger_id), tripsRepo ? tripsRepo.passengerRating(ride.passenger_id) : null]);
      v.passenger = { name: p ? p.name.split(' ')[0] : 'Passenger', rating: rating ? rating.avg : null }; // minimal PII to captain
    }
    return v;
  }

  async function notifyParticipants(ride, event, extra = {}) {
    const payload = { rideId: ride.public_id, status: ride.status, ...extra };
    notifier.toUser(ride.passenger_id, event, payload);
    if (ride.captain_id) notifier.toUser(ride.captain_id, event, payload);
  }

  async function applyTransition(ride, to, actor, patch = {}) {
    assertTransition(ride.status, to, actor);
    const ok = await rideRepo.transition(ride.id, ride.status, ride.version, { status: to, ...patch });
    if (!ok) throw new AppError(409, 'RIDE_CHANGED', 'This ride was just updated. Please refresh.');
    const fresh = await rideRepo.findRideById(ride.id);
    if (fresh.captain_id && !ACTIVE_STATUSES.includes(fresh.status)) activeCache.delete(fresh.captain_id);
    await notifyParticipants(fresh, 'ride:update');
    return fresh;
  }

  // ---------------- passenger ----------------
  async function book(user, { quoteToken, paymentMethod, promoCode }, hooks = {}) {
    return bookQuote(user, fareService.verifyQuote(user, quoteToken), paymentMethod, promoCode, hooks);
  }

  // Server-side booking for scheduled rides: fresh estimate, then the exact same path as a manual booking.
  async function bookPlanned(user, { pickup, drop, stops, paymentMethod, promoCode }, hooks = {}) {
    const est = await fareService.estimate(user, { pickup, drop, stops: stops || [] });
    return bookQuote(user, fareService.verifyQuote(user, est.quoteToken), paymentMethod, promoCode, hooks);
  }

  async function bookQuote(user, q, paymentMethod, promoCode, hooks) {
    if (await rideRepo.findActiveRideForPassenger(user.id)) throw new AppError(409, 'ACTIVE_RIDE_EXISTS', 'You already have a ride in progress');
    // Promo is validated now and pinned to the ride; the discount itself is settled on the final fare.
    const promo = promoCode ? await promos.forBooking(user, promoCode, q.estFarePaise) : null;
    if (hooks.beforeBook) await hooks.beforeBook(user, paymentMethod, q.estFarePaise); // Phase 6: wallet balance check

    let polyline = null;
    const stops = q.stops || [];
    try { polyline = (await maps.route(q.pickup, q.drop, { via: stops })).polyline; } catch { /* map is optional for booking */ }

    const ride = await rideRepo.createRide({
      public_id: randomUUID(),
      passenger_id: user.id,
      status: 'SEARCHING',
      pickup_lat: q.pickup.lat, pickup_lng: q.pickup.lng, pickup_address: q.pickup.address || null,
      drop_lat: q.drop.lat, drop_lng: q.drop.lng, drop_address: q.drop.address || null,
      fare_config_id: q.fareConfigId,
      est_distance_m: q.distanceM, est_duration_s: q.durationS, est_fare_paise: q.estFarePaise,
      route_polyline: polyline,
      ...(stops.length ? { stops: JSON.stringify(stops.map((x) => ({ lat: x.lat, lng: x.lng, address: x.address || null, reachedAt: null }))), current_stop_index: 0 } : {}),
      payment_method: paymentMethod,
      ...(promo ? { promo_id: promo.id } : {}),
    });
    await matcher.start(ride.id);
    return view(await rideRepo.findRideById(ride.id), user);
  }

  async function cancelByPassenger(user, publicId, reason) {
    const ride = await loadOwned(user, publicId);
    assertTransition(ride.status, 'CANCELLED', 'PASSENGER');
    let fee = 0;
    if (['ACCEPTED', 'ARRIVED'].includes(ride.status) && ride.accepted_at) {
      const cfg = await fareRepo.getConfigById(ride.fare_config_id);
      const sinceAccept = (now() - new Date(ride.accepted_at).getTime()) / 1000;
      // Free within the grace window; afterwards a flat fee (captain has already driven toward you).
      if (cfg && sinceAccept > cfg.free_cancel_window_sec) fee = cfg.cancellation_fee_paise;
    }
    const wasSearching = ride.status === 'SEARCHING';
    const fresh = await applyTransition(ride, 'CANCELLED', 'PASSENGER', {
      cancelled_by: 'PASSENGER', cancel_reason: reason || null, cancellation_fee_paise: fee, cancelled_at: new Date(now()),
    });
    if (wasSearching) await matcher.cancelled(ride.id);
    await runPaymentHook('onRideCancelled', fresh);
    return view(await rideRepo.findRideById(ride.id), user);
  }

  async function nearbyCaptains(lat, lng) {
    const list = await rideRepo.findNearbyCaptains({ lat, lng, radiusM: 5000, limit: 15 });
    // Privacy: coarse (~110 m) positions, no identifiers.
    return { count: list.length, captains: list.map((c) => ({ lat: Number(c.lat.toFixed(3)), lng: Number(c.lng.toFixed(3)) })) };
  }

  // ---------------- captain ----------------
  async function mustOwnOpenOffer(user, offerId) {
    const offer = await rideRepo.findOfferById(offerId);
    if (!offer || offer.captain_id !== user.id) throw new AppError(404, 'OFFER_NOT_FOUND', 'Ride request not found');
    if (offer.status !== 'OFFERED' || new Date(offer.expires_at).getTime() <= now()) {
      throw new AppError(409, 'OFFER_EXPIRED', 'This ride request is no longer available');
    }
    return offer;
  }

  async function acceptOffer(user, offerId) {
    const offer = await mustOwnOpenOffer(user, offerId);
    const [profile, vehicle] = await Promise.all([captainRepo.getProfile(user.id), captainRepo.getVehicle(user.id)]);
    if (!profile || profile.approval_status !== 'APPROVED') throw new AppError(403, 'CAPTAIN_NOT_APPROVED', 'Your account is not approved');
    if (!profile.is_online) throw new AppError(403, 'CAPTAIN_OFFLINE', 'Go online to accept rides');
    if (!vehicle || vehicle.fuel_type !== 'ELECTRIC') throw new AppError(403, 'VEHICLE_REQUIRED', 'An approved electric vehicle is required');

    const ride = await rideRepo.findRideById(offer.ride_id);
    assertTransition(ride.status, 'ACCEPTED', 'SYSTEM');
    const ok = await rideRepo.acceptOffer({ offerId: offer.id, rideId: ride.id, captainId: user.id, vehicleId: vehicle.id, version: ride.version });
    if (!ok) throw new AppError(409, 'OFFER_EXPIRED', 'This ride request is no longer available');
    await matcher.accepted(ride.id);

    const fresh = await rideRepo.findRideById(ride.id);
    activeCache.set(user.id, { ride: fresh, at: now() });
    let etaS = null;
    const fix = locationGuard.lastFix(user.id);
    if (fix) {
      try { etaS = (await maps.route(fix, pickupOf(fresh), { forRide: false })).durationS; } catch { etaS = etaFrom(fix, pickupOf(fresh)); }
    }
    await notifyParticipants(fresh, 'ride:update', { etaS });
    return view(fresh, user);
  }

  async function rejectOffer(user, offerId) {
    const offer = await mustOwnOpenOffer(user, offerId);
    if (await rideRepo.updateOfferStatus(offer.id, 'OFFERED', 'REJECTED')) await matcher.rejected(offer.ride_id, offer.id);
    return { offerId: offer.id, status: 'REJECTED' };
  }

  async function arrived(user, publicId) {
    const ride = await loadOwned(user, publicId);
    assertTransition(ride.status, 'ARRIVED', 'CAPTAIN');
    const fix = locationGuard.lastFix(user.id);
    if (!fix || haversineM(fix, pickupOf(ride)) > ARRIVE_RADIUS_M) {
      throw new AppError(409, 'NOT_AT_PICKUP', 'You must be at the pickup point to mark arrival');
    }
    return view(await applyTransition(ride, 'ARRIVED', 'CAPTAIN', { arrived_at: new Date(now()) }), user);
  }

  async function start(user, publicId, candidate) {
    const ride = await loadOwned(user, publicId);
    assertTransition(ride.status, 'STARTED', 'CAPTAIN');
    if (ride.otp_attempts >= MAX_OTP_ATTEMPTS) throw new AppError(423, 'OTP_LOCKED', 'Too many wrong OTP attempts. Ask the passenger to contact support.');
    if (!otp.verify(ride.public_id, candidate)) {
      const attempts = await rideRepo.incrementOtpAttempts(ride.id);
      throw new AppError(400, 'OTP_INVALID', 'Incorrect OTP', { attemptsLeft: Math.max(0, MAX_OTP_ATTEMPTS - attempts) });
    }
    const fresh = await applyTransition(ride, 'STARTED', 'CAPTAIN', { started_at: new Date(now()) });
    activeCache.set(user.id, { ride: fresh, at: now() });
    return view(fresh, user);
  }

  // Intermediate stops must be marked in order while the trip is running.
  async function reachStop(user, publicId, index) {
    const ride = await loadOwned(user, publicId);
    if (ride.status !== 'STARTED') throw new AppError(409, 'RIDE_NOT_STARTED', 'Stops can be marked only during the trip');
    const stops = stopsOf(ride);
    if (index >= stops.length) throw new AppError(404, 'STOP_NOT_FOUND', 'Stop not found');
    if (index !== stopIndex(ride)) throw new AppError(409, 'STOP_OUT_OF_ORDER', 'Stops must be reached in order');
    stops[index] = { ...stops[index], reachedAt: new Date(now()).toISOString() };
    const okCas = await rideRepo.transition(ride.id, 'STARTED', ride.version, { stops: JSON.stringify(stops), current_stop_index: index + 1 });
    if (!okCas) throw new AppError(409, 'RIDE_CHANGED', 'This ride was just updated. Please refresh.');
    const fresh = await rideRepo.findRideById(ride.id);
    activeCache.set(user.id, { ride: fresh, at: now() });
    await notifyParticipants(fresh, 'ride:update', { currentStopIndex: index + 1 });
    return view(fresh, user);
  }

  async function remainingStops(user, publicId) {
    const ride = await loadOwned(user, publicId);
    if (ride.status !== 'STARTED') return [];
    return stopsOf(ride).slice(stopIndex(ride)).map(({ lat, lng }) => ({ lat, lng }));
  }

  async function complete(user, publicId) {
    const ride = await loadOwned(user, publicId);
    assertTransition(ride.status, 'COMPLETED', 'CAPTAIN');
    const cfg = await fareRepo.getConfigById(ride.fare_config_id); // rates pinned at booking
    const estimate = computeFare(cfg, ride.est_distance_m, ride.est_duration_s);

    const startedMs = new Date(ride.started_at).getTime();
    const track = await rideRepo.listRideLocations(ride.id, new Date(startedMs));
    let actual = null;
    if (track.length >= 2) {
      let distanceM = 0;
      for (let i = 1; i < track.length; i++) distanceM += haversineM(track[i - 1], track[i]);
      const end = locationGuard.lastFix(user.id) || track[track.length - 1];
      actual = { distanceM, durationS: Math.max(0, (now() - startedMs) / 1000), dropChanged: haversineM(end, dropOf(ride)) > DROP_MISMATCH_M };
    }
    const settled = settleFare({ cfg, estimate, actual });
    let discount = 0;
    if (ride.promo_id) {
      try { discount = await promos.discountForRide(ride, settled.totalPaise); } catch (e) {
        require('../../lib/logger').error({ err: e, rideId: ride.public_id }, 'promo discount failed; charging full fare');
      }
    }
    const fresh = await applyTransition(ride, 'COMPLETED', 'CAPTAIN', {
      completed_at: new Date(now()),
      final_fare_paise: settled.totalPaise - discount,
      discount_paise: discount,
      final_distance_m: actual ? Math.round(actual.distanceM) : ride.est_distance_m,
      final_duration_s: actual ? Math.round(actual.durationS) : ride.est_duration_s,
      fare_breakdown: JSON.stringify({ ...settled.breakdown, rates: settled.rates, routeChanged: settled.routeChanged, ...(discount ? { grossPaise: settled.totalPaise, discountPaise: discount } : {}) }),
    });
    // Redemption is recorded before payment so wallet/UPI always charge the discounted amount.
    if (discount > 0) {
      try { await promos.recordRedemption(fresh, discount); } catch (e) {
        require('../../lib/logger').error({ err: e, rideId: ride.public_id }, 'promo redemption insert failed');
      }
    }
    await runPaymentHook('onRideCompleted', fresh);
    await runCompletionHooks(fresh);
    return view(await rideRepo.findRideById(ride.id), user);
  }

  async function cancelByCaptain(user, publicId, reason) {
    const ride = await loadOwned(user, publicId);
    assertTransition(ride.status, 'CANCELLED', 'CAPTAIN');
    // No fee to the passenger when the captain cancels.
    return view(await applyTransition(ride, 'CANCELLED', 'CAPTAIN', { cancelled_by: 'CAPTAIN', cancel_reason: reason || null, cancelled_at: new Date(now()) }), user);
  }

  // Admin intervention (support / safety). The only path that may cancel a STARTED trip. No fee.
  async function cancelByAdmin(publicId, reason) {
    const ride = await rideRepo.findRideByPublicId(publicId);
    if (!ride) throw notFound();
    const before = { status: ride.status };
    const wasSearching = ride.status === 'SEARCHING';
    const fresh = await applyTransition(ride, 'CANCELLED', 'ADMIN', { cancelled_by: 'ADMIN', cancel_reason: reason, cancelled_at: new Date(now()) });
    if (wasSearching) await matcher.cancelled(ride.id);
    return { ride: fresh, before };
  }

  async function currentOffer(user) {
    const o = await rideRepo.findOpenOfferForCaptain(user.id);
    if (!o) return null;
    const r = await rideRepo.findRideById(o.ride_id);
    return {
      offerId: o.id, rideId: r.public_id, expiresAt: new Date(o.expires_at).toISOString(),
      pickup: { ...pickupOf(r), address: r.pickup_address }, drop: { ...dropOf(r), address: r.drop_address },
      stops: stopsOf(r).map(({ lat, lng, address }) => ({ lat, lng, address: address || null })),
      estFarePaise: r.est_fare_paise, estDistanceM: r.est_distance_m, distanceToPickupM: o.distance_to_pickup_m, paymentMethod: r.payment_method,
    };
  }

  async function activeRide(user) {
    const r = user.role === 'CAPTAIN' ? await rideRepo.findActiveRideForCaptain(user.id) : await rideRepo.findActiveRideForPassenger(user.id);
    return r ? view(r, user) : null;
  }

  // ---------------- live location (socket) ----------------
  async function activeRideForCaptain(captainId) {
    const c = activeCache.get(captainId);
    if (c && now() - c.at < 10000) return c.ride;
    const ride = await rideRepo.findActiveRideForCaptain(captainId);
    activeCache.set(captainId, { ride: ride || null, at: now() });
    return ride || null;
  }

  async function captainLocation(user, fix) {
    const profile = await captainRepo.getProfile(user.id);
    if (!profile || profile.approval_status !== 'APPROVED' || !profile.is_online) return { ok: false, reason: 'NOT_ONLINE' };
    const g = locationGuard.check(user.id, fix);
    if (!g.ok) return g;

    const t = now();
    if (t - (lastDbWrite.get(user.id) || 0) >= DB_LOC_WRITE_MS) {
      lastDbWrite.set(user.id, t);
      await rideRepo.updateCaptainLocation(user.id, fix.lat, fix.lng);
    }
    const ride = await activeRideForCaptain(user.id);
    if (ride && ['ACCEPTED', 'ARRIVED', 'STARTED'].includes(ride.status)) {
      if (t - (lastTrackWrite.get(ride.id) || 0) >= TRACK_WRITE_MS) {
        lastTrackWrite.set(ride.id, t);
        await rideRepo.insertRideLocation({ ride_id: ride.id, captain_id: user.id, lat: fix.lat, lng: fix.lng, speed_kmh: fix.speedKmh ?? null, heading: fix.heading ?? null, recorded_at: new Date(fix.ts) });
      }
      const nextStop = ride.status === 'STARTED' ? stopsOf(ride)[stopIndex(ride)] : null;
      const target = ride.status === 'STARTED' ? (nextStop || dropOf(ride)) : pickupOf(ride);
      notifier.toRide(ride.public_id, 'ride:location', { rideId: ride.public_id, lat: fix.lat, lng: fix.lng, heading: fix.heading ?? null, etaS: etaFrom(fix, target), at: fix.ts });
    }
    return { ok: true };
  }

  // Socket room authorization helper.
  async function canSubscribe(user, publicId) {
    try {
      const ride = await loadOwned(user, publicId);
      return ACTIVE_STATUSES.includes(ride.status) ? ride : null;
    } catch {
      return null;
    }
  }

  return {
    book, bookPlanned, cancelByPassenger, nearbyCaptains, getRide: async (user, id) => view(await loadOwned(user, id), user),
    loadOwned,
    acceptOffer, rejectOffer, arrived, start, reachStop, remainingStops, complete, cancelByCaptain, cancelByAdmin, currentOffer, activeRide,
    captainLocation, canSubscribe, onCaptainOffline: (captainId) => { locationGuard.reset(captainId); activeCache.delete(captainId); },
  };
}

module.exports = { createRideService, ARRIVE_RADIUS_M };
