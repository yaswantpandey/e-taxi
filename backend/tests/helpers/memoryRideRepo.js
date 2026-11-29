'use strict';
const { haversineM } = require('../../src/modules/maps/service');

const ACTIVE = ['SEARCHING', 'ACCEPTED', 'ARRIVED', 'STARTED'];
const CAPTAIN_ACTIVE = ['ACCEPTED', 'ARRIVED', 'STARTED'];

// In-memory ride repository mirroring the Knex implementation's contract and DB constraints
// (one active ride per passenger/captain, compare-and-set transitions, atomic offer accept).
function createMemoryRideRepo({ authRepo, captainRepo, now = () => Date.now() }) {
  const rides = [];
  const offers = [];
  const locs = [];
  let seq = 1;
  const clone = (o) => (o ? { ...o } : undefined);
  const captainBusy = (uid, exceptId) => rides.some((r) => r.id !== exceptId && r.captain_id === uid && CAPTAIN_ACTIVE.includes(r.status));

  return {
    _rides: rides,
    _offers: offers,
    _locs: locs,
    async createRide(row) {
      if (rides.some((r) => r.passenger_id === row.passenger_id && ACTIVE.includes(r.status))) {
        const { AppError } = require('../../src/lib/response');
        throw new AppError(409, 'ACTIVE_RIDE_EXISTS', 'You already have a ride in progress');
      }
      const r = { id: seq++, version: 0, otp_attempts: 0, captain_id: null, payment_status: 'PENDING', cancellation_fee_paise: 0, requested_at: new Date(now()), created_at: new Date(now()), ...row };
      rides.push(r);
      return clone(r);
    },
    findRideById: async (id) => clone(rides.find((r) => r.id === id)),
    findRideByPublicId: async (pid) => clone(rides.find((r) => r.public_id === pid)),
    findActiveRideForPassenger: async (uid) => clone(rides.find((r) => r.passenger_id === uid && ACTIVE.includes(r.status))),
    findActiveRideForCaptain: async (uid) => clone(rides.find((r) => r.captain_id === uid && CAPTAIN_ACTIVE.includes(r.status))),
    async transition(id, from, version, patch) {
      const r = rides.find((x) => x.id === id);
      if (!r || r.status !== from || r.version !== version) return false;
      Object.assign(r, patch, { version: version + 1 });
      return true;
    },
    async incrementOtpAttempts(id) {
      const r = rides.find((x) => x.id === id);
      r.otp_attempts += 1;
      return r.otp_attempts;
    },
    async findNearbyCaptains({ lat, lng, radiusM, excludeIds = [], limit = 10 }) {
      const out = [];
      for (const [uid, p] of captainRepo._profiles) {
        const u = authRepo._users.find((x) => x.id === uid);
        const v = captainRepo._vehicles.get(uid);
        if (!u || u.status !== 'ACTIVE' || !v || p.approval_status !== 'APPROVED' || !p.is_online || !p.loc) continue;
        if (excludeIds.includes(uid) || captainBusy(uid)) continue;
        if (offers.some((o) => o.captain_id === uid && o.status === 'OFFERED')) continue;
        const d = haversineM({ lat, lng }, p.loc);
        if (d <= radiusM) out.push({ userId: uid, vehicleId: v.id, lat: p.loc.lat, lng: p.loc.lng, distanceM: Math.round(d) });
      }
      return out.sort((a, b) => a.distanceM - b.distanceM).slice(0, limit);
    },
    async createOffer({ rideId, captainId, distanceM, expiresAt }) {
      const o = { id: seq++, ride_id: rideId, captain_id: captainId, status: 'OFFERED', distance_to_pickup_m: distanceM, expires_at: expiresAt, offered_at: new Date(now()) };
      offers.push(o);
      return clone(o);
    },
    findOfferById: async (id) => clone(offers.find((o) => o.id === id)),
    findOpenOfferForCaptain: async (uid) => clone(offers.find((o) => o.captain_id === uid && o.status === 'OFFERED' && o.expires_at.getTime() > now())),
    offeredCaptainIds: async (rideId) => offers.filter((o) => o.ride_id === rideId).map((o) => o.captain_id),
    async updateOfferStatus(id, from, to) {
      const o = offers.find((x) => x.id === id);
      if (!o || o.status !== from) return false;
      o.status = to;
      return true;
    },
    async acceptOffer({ offerId, rideId, captainId, vehicleId, version }) {
      const o = offers.find((x) => x.id === offerId);
      const r = rides.find((x) => x.id === rideId);
      if (!o || o.status !== 'OFFERED' || o.captain_id !== captainId || o.expires_at.getTime() <= now()) return false;
      if (!r || r.status !== 'SEARCHING' || r.version !== version || r.captain_id) return false;
      if (captainBusy(captainId, rideId)) return false;
      o.status = 'ACCEPTED';
      Object.assign(r, { status: 'ACCEPTED', captain_id: captainId, vehicle_id: vehicleId, accepted_at: new Date(now()), version: version + 1 });
      return true;
    },
    async updateCaptainLocation(uid, lat, lng) {
      const p = captainRepo._profiles.get(uid);
      if (p) p.loc = { lat, lng };
    },
    async insertRideLocation(row) {
      locs.push({ ...row });
    },
    listRideLocations: async (rideId, since) =>
      locs.filter((l) => l.ride_id === rideId && l.recorded_at >= since).map((l) => ({ lat: l.lat, lng: l.lng, ts: l.recorded_at.getTime() })),
  };
}

// Deterministic scheduler + clock for matching timeouts.
function createManualClock(start = Date.now()) {
  let t = start;
  let id = 1;
  const tasks = new Map();
  return {
    now: () => t,
    scheduler: {
      set: (fn, ms) => { const k = id++; tasks.set(k, { fn, at: t + ms }); return k; },
      clear: (k) => tasks.delete(k),
    },
    async advance(ms) {
      const target = t + ms;
      for (;;) {
        const due = [...tasks.entries()].filter(([, v]) => v.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        tasks.delete(due[0]);
        t = due[1].at;
        await due[1].fn();
      }
      t = target;
    },
    pending: () => tasks.size,
  };
}

function createRecordingNotifier() {
  const events = [];
  return {
    events,
    toUser: (userId, event, payload) => events.push({ to: `user:${userId}`, event, payload }),
    toRide: (rideId, event, payload) => events.push({ to: `ride:${rideId}`, event, payload }),
    last: (event, to) => [...events].reverse().find((e) => e.event === event && (!to || e.to === to)),
    clear: () => events.splice(0),
  };
}

module.exports = { createMemoryRideRepo, createManualClock, createRecordingNotifier };
