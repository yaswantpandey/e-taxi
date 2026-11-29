'use strict';
const { AppError } = require('../../lib/response');
const { istBounds, IST_OFFSET_MS } = require('../../lib/time');

const RATE_WINDOW_MS = 7 * 86400000;
const DISPUTE_WINDOW_MS = 30 * 86400000;
// Strip control characters (keeps newlines); output is always rendered as text, never HTML.
const clean = (s) => (s ? String(s).replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '').trim() : null);

function createTripsService({ tripsRepo, rideRepo, userRepo, captainRepo, tipsRepo, notifier, now = () => Date.now() }) {
  const notFound = () => new AppError(404, 'RIDE_NOT_FOUND', 'Ride not found');

  async function ownedRide(user, publicId) {
    const ride = await rideRepo.findRideByPublicId(publicId);
    const owns = ride && ((user.role === 'PASSENGER' && ride.passenger_id === user.id) || (user.role === 'CAPTAIN' && ride.captain_id === user.id));
    if (!owns) throw notFound();
    return ride;
  }

  const summary = (r, rated) => ({
    id: r.public_id, status: r.status, pickupAddress: r.pickup_address, dropAddress: r.drop_address,
    farePaise: r.status === 'COMPLETED' ? r.final_fare_paise : 0, estFarePaise: r.est_fare_paise,
    cancellationFeePaise: Number(r.cancellation_fee_paise || 0), discountPaise: Number(r.discount_paise || 0), paymentMethod: r.payment_method, paymentStatus: r.payment_status,
    requestedAt: r.requested_at, completedAt: r.completed_at || null, cancelledAt: r.cancelled_at || null,
    canRate: r.status === 'COMPLETED' && !rated && now() - new Date(r.completed_at).getTime() < RATE_WINDOW_MS,
    canPay: r.status === 'COMPLETED' && r.payment_status !== 'PAID',
  });

  return {
    async history(user, { limit, before }) {
      let beforeId;
      if (before) {
        const b = await rideRepo.findRideByPublicId(before);
        beforeId = b ? b.id : undefined;
      }
      const rows = await tripsRepo.listRidesForUser({ role: user.role, userId: user.id, limit, beforeId });
      const rated = await tripsRepo.ratedRideIds(user.id, rows.map((r) => r.id));
      return { items: rows.map((r) => summary(r, rated.has(r.id))), nextCursor: rows.length === limit ? rows[rows.length - 1].public_id : null };
    },

    async receipt(user, publicId) {
      const r = await ownedRide(user, publicId);
      if (!['COMPLETED', 'CANCELLED'].includes(r.status)) throw new AppError(409, 'RIDE_IN_PROGRESS', 'Receipt is available after the ride ends');
      const [payments, captain, passenger, vehicle] = await Promise.all([
        tripsRepo.paymentsForRide(r.id),
        r.captain_id ? userRepo.findUserById(r.captain_id) : null,
        userRepo.findUserById(r.passenger_id),
        r.captain_id ? captainRepo.getVehicle(r.captain_id) : null,
      ]);
      const breakdown = r.fare_breakdown ? (typeof r.fare_breakdown === 'string' ? JSON.parse(r.fare_breakdown) : r.fare_breakdown) : null;
      return {
        receiptNo: `ET-${r.public_id.slice(0, 8).toUpperCase()}`,
        rideId: r.public_id, status: r.status, currency: 'INR',
        passengerName: passenger ? passenger.name : null,
        captainName: captain ? captain.name.split(' ')[0] : null,
        vehicle: vehicle ? { number: vehicle.vehicle_number, model: vehicle.model, fuelType: vehicle.fuel_type } : null,
        pickup: { address: r.pickup_address, lat: r.pickup_lat, lng: r.pickup_lng },
        drop: { address: r.drop_address, lat: r.drop_lat, lng: r.drop_lng },
        distanceM: r.final_distance_m ?? r.est_distance_m, durationS: r.final_duration_s ?? r.est_duration_s,
        estFarePaise: r.est_fare_paise,
        discountPaise: Number(r.discount_paise || 0),
        totalPaise: r.status === 'COMPLETED' ? Number(r.final_fare_paise) : Number(r.cancellation_fee_paise || 0),
        breakdown, surgeApplied: false,
        paymentMethod: r.payment_method, paymentStatus: r.payment_status,
        payments: payments.map((p) => ({ id: p.public_id, purpose: p.purpose, method: p.method, amountPaise: Number(p.amount_paise), refundedPaise: Number(p.refunded_paise || 0), status: p.status, at: p.created_at })),
        requestedAt: r.requested_at, startedAt: r.started_at || null, completedAt: r.completed_at || null, cancelledAt: r.cancelled_at || null,
      };
    },

    // Tax-invoice style receipt for a completed trip (participants only).
    async tripReceipt(user, publicId) {
      const r = await ownedRide(user, publicId);
      if (r.status !== 'COMPLETED') throw new AppError(409, 'RIDE_NOT_COMPLETED', 'Receipt is available after the ride is completed');
      const [captain, passenger, vehicle, tip] = await Promise.all([
        r.captain_id ? userRepo.findUserById(r.captain_id) : null,
        userRepo.findUserById(r.passenger_id),
        r.captain_id ? captainRepo.getVehicle(r.captain_id) : null,
        tipsRepo ? tipsRepo.findByRide(r.id) : null,
      ]);
      const completed = new Date(r.completed_at);
      const ymd = new Date(completed.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10).replace(/-/g, '');
      const stops = (typeof r.stops === 'string' ? JSON.parse(r.stops) : r.stops) || [];
      const totalPaise = Number(r.final_fare_paise || 0);
      const tipPaise = tip ? Number(tip.amount_paise) : 0;
      const first = (u, fallback) => (u ? u.name.split(' ')[0] : fallback);
      return {
        receiptNo: `ET-${ymd}-${r.public_id.replace(/-/g, '').slice(-6).toUpperCase()}`,
        rideId: r.public_id,
        completedAt: completed.toISOString(),
        pickup: { address: r.pickup_address || null },
        drop: { address: r.drop_address || null },
        stops: stops.map((x) => ({ address: x.address || null })),
        distanceM: r.final_distance_m ?? r.est_distance_m,
        durationS: r.final_duration_s ?? r.est_duration_s,
        fareBreakdown: r.fare_breakdown ? (typeof r.fare_breakdown === 'string' ? JSON.parse(r.fare_breakdown) : r.fare_breakdown) : null,
        discountPaise: Number(r.discount_paise || 0),
        tipPaise,
        totalPaise,
        paidTotalPaise: totalPaise + tipPaise,
        paymentMethod: r.payment_method,
        paymentStatus: r.payment_status,
        // Captains see only the passenger's first name, as on the ride detail.
        passenger: { name: user.role === 'PASSENGER' ? (passenger ? passenger.name : null) : first(passenger, 'Passenger') },
        captain: { name: first(captain, 'Captain'), vehicle: vehicle ? { model: vehicle.model, plate: vehicle.vehicle_number } : null },
        company: { name: 'E-Taxi', gstin: null },
      };
    },

    async rate(user, publicId, { stars, comment }) {
      const r = await ownedRide(user, publicId);
      if (r.status !== 'COMPLETED') throw new AppError(409, 'RIDE_NOT_COMPLETED', 'You can rate only completed rides');
      if (now() - new Date(r.completed_at).getTime() > RATE_WINDOW_MS) throw new AppError(409, 'RATING_WINDOW_CLOSED', 'Ratings are accepted for 7 days after the ride');
      const isPassenger = user.role === 'PASSENGER';
      const ok = await tripsRepo.createRating({
        rideId: r.id, raterId: user.id, rateeId: isPassenger ? r.captain_id : r.passenger_id,
        rateeRole: isPassenger ? 'CAPTAIN' : 'PASSENGER', stars, comment: clean(comment),
      });
      if (!ok) throw new AppError(409, 'ALREADY_RATED', 'You have already rated this ride');
      return { rideId: r.public_id, stars, comment: clean(comment) || null };
    },

    async profileRating(user) {
      const p = await captainRepo.getProfile(user.id);
      return { ratingAvg: p && p.rating_count ? Number(p.rating_avg) : null, ratingCount: p ? Number(p.rating_count || 0) : 0 };
    },

    async ratingsReceived(user, { limit, before }) {
      const [rows, profile] = await Promise.all([
        tripsRepo.listRatingsReceived(user.id, { limit, beforeId: before }),
        user.role === 'CAPTAIN' ? captainRepo.getProfile(user.id) : null,
      ]);
      return {
        average: profile ? Number(profile.rating_avg || 0) : null,
        count: profile ? Number(profile.rating_count || 0) : null,
        // Rater identity is reduced to a first name to protect passengers.
        items: rows.map((x) => ({ id: x.id, stars: x.stars, comment: x.comment, raterName: x.rater_name ? x.rater_name.split(' ')[0] : null, at: x.created_at })),
      };
    },

    async earnings(captain, { limit, before }) {
      const bounds = istBounds(now());
      const s = await tripsRepo.earningsSummary(captain.id, bounds);
      const tipTotals = tipsRepo ? await tipsRepo.captainTotals(captain.id, bounds.todayStart) : { total: 0, since: 0 };
      const trips = await tripsRepo.listRidesForUser({ role: 'CAPTAIN', userId: captain.id, limit, beforeId: before ? (await rideRepo.findRideByPublicId(before))?.id : undefined });
      const done = trips.filter((t) => t.status === 'COMPLETED');
      const tipMap = tipsRepo ? await tipsRepo.amountsForRides(done.map((t) => t.id)) : new Map();
      return {
        currency: 'INR',
        timezone: 'Asia/Kolkata',
        today: { earningsPaise: s.today, trips: s.today_trips },
        week: { earningsPaise: s.week, trips: s.week_trips },
        month: { earningsPaise: s.month, trips: s.month_trips },
        total: { earningsPaise: s.total, trips: s.total_trips },
        unpaidPaise: s.unpaid,
        cashCollectedPaise: s.cash,
        tipsPaise: tipTotals.total,
        tipsTodayPaise: tipTotals.since,
        trips: done.map((t) => ({
          id: t.public_id, completedAt: t.completed_at, farePaise: t.final_fare_paise, tipPaise: tipMap.get(t.id) || 0, paymentMethod: t.payment_method,
          paymentStatus: t.payment_status, pickupAddress: t.pickup_address, dropAddress: t.drop_address,
          distanceM: t.final_distance_m ?? t.est_distance_m,
        })),
      };
    },

    async raiseDispute(user, publicId, { category, description }) {
      const r = await ownedRide(user, publicId);
      if (!['COMPLETED', 'CANCELLED'].includes(r.status)) throw new AppError(409, 'RIDE_IN_PROGRESS', 'You can report an issue after the ride ends');
      const endedAt = new Date(r.completed_at || r.cancelled_at || r.updated_at || now()).getTime();
      if (now() - endedAt > DISPUTE_WINDOW_MS) throw new AppError(409, 'DISPUTE_WINDOW_CLOSED', 'Issues can be reported within 30 days of the ride');
      if (await tripsRepo.hasOpenDispute(r.id, user.id)) throw new AppError(409, 'DISPUTE_EXISTS', 'You already have an open issue for this ride');
      const d = await tripsRepo.createDispute({ rideId: r.id, raisedBy: user.id, category, description: clean(description) });
      return { id: d.public_id, status: d.status, category: d.category };
    },

    async myDisputes(user) {
      return {
        items: (await tripsRepo.listDisputesForUser(user.id)).map((d) => ({
          id: d.public_id, rideId: d.ride_public_id, category: d.category, description: d.description,
          status: d.status, resolution: d.resolution || null, createdAt: d.created_at, resolvedAt: d.resolved_at || null,
        })),
      };
    },
  };
}

module.exports = { createTripsService, RATE_WINDOW_MS };
