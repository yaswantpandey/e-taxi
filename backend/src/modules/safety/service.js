'use strict';
const { AppError } = require('../../lib/response');
const { sha256, randomToken } = require('../../lib/crypto');
const { ACTIVE_STATUSES } = require('../rides/stateMachine');
const logger = require('../../lib/logger');

const SOS_STATUSES = ['ACCEPTED', 'ARRIVED', 'STARTED'];
const MAX_SOS_PER_RIDE = 3;
const SHARE_GRACE_MS = 3600000; // link keeps working for 1 h after the ride ends
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

function createSafetyService({ safetyRepo, rideService, rideRepo, userRepo, captainRepo, locationGuard, notifier, audit, now = () => Date.now() }) {
  const shareNotFound = () => new AppError(404, 'SHARE_NOT_FOUND', 'This trip link is invalid or has expired');
  const endedAt = (r) => new Date(r.completed_at || r.cancelled_at || r.updated_at || now()).getTime();

  return {
    // ---------- SOS ----------
    async raiseSos(req, publicId, { lat, lng }) {
      const ride = await rideService.loadOwned(req.user, publicId);
      if (!SOS_STATUSES.includes(ride.status)) throw new AppError(409, 'RIDE_NOT_ACTIVE', 'SOS is available during an active trip');
      if ((await safetyRepo.countSosForRide(ride.id)) >= MAX_SOS_PER_RIDE) throw new AppError(429, 'SOS_LIMIT', 'SOS already raised for this trip. Support has been alerted.');
      // Fall back to the captain's last trusted fix when the device sends no position.
      const fix = lat === undefined && ride.captain_id ? locationGuard.lastFix(ride.captain_id) : null;
      const sos = await safetyRepo.createSos({
        ride_id: ride.id, user_id: req.user.id, role: req.user.role,
        lat: lat ?? (fix ? fix.lat : null), lng: lng ?? (fix ? fix.lng : null), status: 'OPEN',
      });
      await audit.record(req, { action: 'SOS_RAISED', targetType: 'RIDE', targetId: ride.public_id, after: { sosId: sos.public_id, role: req.user.role } });
      logger.warn({ sosId: sos.public_id, rideId: ride.public_id, role: req.user.role }, 'SOS raised');
      notifier.toUser(req.user.id, 'sos:update', { id: sos.public_id, rideId: ride.public_id, status: 'OPEN' });
      return { id: sos.public_id };
    },

    async listSos({ status }) {
      return (await safetyRepo.listSos({ status })).map((x) => ({
        id: x.public_id, rideId: x.ride_public_id, rideStatus: x.ride_status, status: x.status,
        user: { name: x.user_name, email: x.user_email, role: x.role },
        lat: x.lat, lng: x.lng, note: x.note || null, createdAt: x.created_at, resolvedAt: x.resolved_at || null,
      }));
    },

    async resolveSos(req, publicId, note) {
      const sos = await safetyRepo.findSosByPublicId(publicId);
      if (!sos) throw new AppError(404, 'SOS_NOT_FOUND', 'SOS alert not found');
      if (!(await safetyRepo.resolveSos(sos.id, { adminId: req.user.id, note }))) throw new AppError(409, 'ALREADY_RESOLVED', 'This alert is already resolved');
      await audit.record(req, { action: 'SOS_RESOLVE', targetType: 'SOS', targetId: sos.public_id, before: { status: 'OPEN' }, after: { status: 'RESOLVED', note: note || null } });
      notifier.toUser(sos.user_id, 'sos:update', { id: sos.public_id, status: 'RESOLVED' });
      return { id: sos.public_id, status: 'RESOLVED' };
    },

    // ---------- trip sharing ----------
    async createShare(user, publicId) {
      const ride = await rideService.loadOwned(user, publicId);
      if (!ACTIVE_STATUSES.includes(ride.status)) throw new AppError(409, 'RIDE_NOT_ACTIVE', 'Only an ongoing trip can be shared');
      const token = randomToken(32);
      await safetyRepo.replaceShare(ride.id, sha256(token)); // only the hash is stored
      return { token, expiresAt: null }; // valid until 1 h after the trip ends, or until revoked
    },

    async revokeShare(user, publicId) {
      const ride = await rideService.loadOwned(user, publicId);
      await safetyRepo.revokeShares(ride.id);
      return { revoked: true };
    },

    // Unauthenticated. Deliberately minimal: no phone, email, OTP, fare or ids beyond the trip itself.
    async publicView(token) {
      if (!TOKEN_RE.test(String(token || ''))) throw shareNotFound();
      const share = await safetyRepo.findShareByHash(sha256(token));
      if (!share || share.revoked_at || (share.expires_at && new Date(share.expires_at).getTime() <= now())) throw shareNotFound();
      const ride = await rideRepo.findRideById(share.ride_id);
      if (!ride) throw shareNotFound();
      const active = ACTIVE_STATUSES.includes(ride.status);
      if (!active && now() - endedAt(ride) > SHARE_GRACE_MS) throw shareNotFound();

      let captainFirstName = null;
      let vehicle = null;
      let location = null;
      if (ride.captain_id) {
        const [cap, veh] = await Promise.all([userRepo.findUserById(ride.captain_id), captainRepo.getVehicle(ride.captain_id)]);
        captainFirstName = cap ? cap.name.split(' ')[0] : null;
        vehicle = veh ? { model: veh.model, plate: veh.vehicle_number, color: veh.color || null } : null;
        const fix = active ? locationGuard.lastFix(ride.captain_id) : null;
        if (fix) location = { lat: fix.lat, lng: fix.lng, at: new Date(fix.ts).toISOString() };
      }
      return {
        status: ride.status, captainFirstName, vehicle, location,
        pickup: { lat: ride.pickup_lat, lng: ride.pickup_lng, address: ride.pickup_address || null },
        drop: { lat: ride.drop_lat, lng: ride.drop_lng, address: ride.drop_address || null },
        updatedAt: ride.updated_at || ride.completed_at || ride.cancelled_at || ride.started_at || ride.accepted_at || ride.requested_at || null,
      };
    },
  };
}

module.exports = { createSafetyService, MAX_SOS_PER_RIDE, SHARE_GRACE_MS };
