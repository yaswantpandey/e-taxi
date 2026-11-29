'use strict';
const { AppError } = require('../../lib/response');

const isDup = (e) => e && (e.code === 'ER_DUP_ENTRY' || e.errno === 1062);
const pointWkt = (lat, lng) => `POINT(${Number(lng)} ${Number(lat)})`;
const GEO = "ST_GeomFromText(?, 4326, 'axis-order=long-lat')";
const num = (r, keys) => {
  if (!r) return r;
  for (const k of keys) if (r[k] !== null && r[k] !== undefined) r[k] = Number(r[k]);
  return r;
};
const RIDE_NUMS = ['pickup_lat', 'pickup_lng', 'drop_lat', 'drop_lng', 'est_fare_paise', 'final_fare_paise', 'est_distance_m', 'est_duration_s', 'discount_paise', 'promo_id'];

function createRideRepository(db) {
  const rides = () => db('rides');

  return {
    async createRide(row) {
      try {
        const [id] = await rides().insert(row);
        return num(await rides().where({ id }).first(), RIDE_NUMS);
      } catch (e) {
        // uq_rides_active_passenger: DB-level guarantee of one in-flight ride per passenger.
        if (isDup(e)) throw new AppError(409, 'ACTIVE_RIDE_EXISTS', 'You already have a ride in progress');
        throw e;
      }
    },
    findRideById: async (id) => num(await rides().where({ id }).first(), RIDE_NUMS),
    findRideByPublicId: async (pid) => num(await rides().where({ public_id: pid }).first(), RIDE_NUMS),
    findActiveRideForPassenger: async (uid) => num(await rides().where({ active_passenger_id: uid }).first(), RIDE_NUMS),
    findActiveRideForCaptain: async (uid) => num(await rides().where({ active_captain_id: uid }).first(), RIDE_NUMS),

    // Compare-and-set on (status, version). Returns false if someone else changed the ride first.
    async transition(id, fromStatus, version, patch) {
      try {
        const n = await rides().where({ id, status: fromStatus, version }).update({ ...patch, version: version + 1 });
        return n === 1;
      } catch (e) {
        if (isDup(e)) return false;
        throw e;
      }
    },
    incrementOtpAttempts: async (id) => {
      await rides().where({ id }).increment('otp_attempts', 1);
      return (await rides().where({ id }).first('otp_attempts')).otp_attempts;
    },

    // Spatial query: MBR prefilter uses the SPATIAL index, then exact sphere distance.
    async findNearbyCaptains({ lat, lng, radiusM, excludeIds = [], limit = 10, freshSec = 60 }) {
      const dLat = radiusM / 111320;
      const dLng = radiusM / (111320 * Math.cos((lat * Math.PI) / 180));
      const box = `POLYGON((${lng - dLng} ${lat - dLat}, ${lng + dLng} ${lat - dLat}, ${lng + dLng} ${lat + dLat}, ${lng - dLng} ${lat + dLat}, ${lng - dLng} ${lat - dLat}))`;
      const q = db('captain_profiles as cp')
        .join('users as u', 'u.id', 'cp.user_id')
        .join('vehicles as v', 'v.captain_id', 'cp.user_id')
        .select('cp.user_id', 'v.id as vehicle_id',
          db.raw('ST_Latitude(cp.current_location) as lat'), db.raw('ST_Longitude(cp.current_location) as lng'),
          db.raw(`ST_Distance_Sphere(cp.current_location, ${GEO}) as distance_m`, [pointWkt(lat, lng)]))
        .whereRaw(`MBRContains(${GEO}, cp.current_location)`, [box])
        .where({ 'cp.approval_status': 'APPROVED', 'cp.is_online': true, 'u.status': 'ACTIVE', 'v.fuel_type': 'ELECTRIC' })
        .whereRaw('cp.location_updated_at > (NOW() - INTERVAL ? SECOND)', [freshSec])
        .whereNotExists(db('rides').select(1).whereRaw('rides.active_captain_id = cp.user_id'))
        .whereNotExists(db('ride_offers').select(1).whereRaw("ride_offers.captain_id = cp.user_id AND ride_offers.status = 'OFFERED'"))
        .having('distance_m', '<=', radiusM)
        .orderBy('distance_m', 'asc')
        .limit(limit);
      if (excludeIds.length) q.whereNotIn('cp.user_id', excludeIds);
      return (await q).map((r) => ({ userId: r.user_id, vehicleId: r.vehicle_id, lat: Number(r.lat), lng: Number(r.lng), distanceM: Math.round(Number(r.distance_m)) }));
    },

    async createOffer({ rideId, captainId, distanceM, expiresAt }) {
      const [id] = await db('ride_offers').insert({ ride_id: rideId, captain_id: captainId, distance_to_pickup_m: distanceM, expires_at: expiresAt });
      return db('ride_offers').where({ id }).first();
    },
    findOfferById: (id) => db('ride_offers').where({ id }).first(),
    findOpenOfferForCaptain: (uid) => db('ride_offers').where({ captain_id: uid, status: 'OFFERED' }).where('expires_at', '>', db.fn.now()).first(),
    offeredCaptainIds: async (rideId) => (await db('ride_offers').where({ ride_id: rideId }).select('captain_id')).map((r) => r.captain_id),
    async updateOfferStatus(id, from, to) {
      return (await db('ride_offers').where({ id, status: from }).update({ status: to, responded_at: db.fn.now() })) === 1;
    },

    // Atomic accept: offer must still be open AND ride still SEARCHING; unique active_captain_id
    // prevents a captain holding two rides. All-or-nothing.
    async acceptOffer({ offerId, rideId, captainId, vehicleId, version }) {
      try {
        return await db.transaction(async (trx) => {
          const o = await trx('ride_offers').where({ id: offerId, ride_id: rideId, captain_id: captainId, status: 'OFFERED' })
            .where('expires_at', '>', trx.fn.now()).update({ status: 'ACCEPTED', responded_at: trx.fn.now() });
          if (o !== 1) throw new Error('offer_gone');
          const r = await trx('rides').where({ id: rideId, status: 'SEARCHING', version }).whereNull('captain_id')
            .update({ status: 'ACCEPTED', captain_id: captainId, vehicle_id: vehicleId, accepted_at: trx.fn.now(), version: version + 1 });
          if (r !== 1) throw new Error('ride_gone');
          return true;
        });
      } catch (e) {
        if (e.message === 'offer_gone' || e.message === 'ride_gone' || isDup(e)) return false;
        throw e;
      }
    },

    async updateCaptainLocation(uid, lat, lng) {
      await db('captain_profiles').where({ user_id: uid })
        .update({ current_location: db.raw(GEO, [pointWkt(lat, lng)]), location_updated_at: db.fn.now() });
    },
    insertRideLocation: (row) => db('ride_locations').insert(row),
    listRideLocations: (rideId, sinceDate) =>
      db('ride_locations').where({ ride_id: rideId }).where('recorded_at', '>=', sinceDate).orderBy('recorded_at', 'asc').select('lat', 'lng', 'recorded_at')
        .then((rows) => rows.map((r) => ({ lat: Number(r.lat), lng: Number(r.lng), ts: new Date(r.recorded_at).getTime() }))),
  };
}

module.exports = { createRideRepository };
