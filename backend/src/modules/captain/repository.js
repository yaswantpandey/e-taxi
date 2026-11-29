'use strict';
const { randomUUID } = require('crypto');
const { AppError } = require('../../lib/response');

const REQUIRED_DOCS = ['DRIVING_LICENSE', 'VEHICLE_RC', 'VEHICLE_PHOTO'];

function createCaptainRepository(db) {
  const isDup = (e) => e && (e.code === 'ER_DUP_ENTRY' || e.errno === 1062);

  return {
    getProfile: (userId) => db('captain_profiles').where({ user_id: userId }).first(),
    getVehicle: (userId) => db('vehicles').where({ captain_id: userId }).first(),

    async upsertVehicle(userId, v) {
      const row = {
        vehicle_number: v.vehicleNumber, model: v.model, battery_kwh: v.batteryKwh ?? null,
        color: v.color ?? null, seats: v.seats, ev_type: v.evType, fuel_type: 'ELECTRIC',
      };
      try {
        const existing = await db('vehicles').where({ captain_id: userId }).first();
        if (existing) await db('vehicles').where({ id: existing.id }).update(row);
        else await db('vehicles').insert({ captain_id: userId, ...row });
      } catch (e) {
        if (isDup(e)) throw new AppError(409, 'VEHICLE_NUMBER_TAKEN', 'This vehicle number is already registered');
        throw e;
      }
      return db('vehicles').where({ captain_id: userId }).first();
    },

    listCurrentDocuments: (userId) =>
      db('documents').where({ captain_id: userId }).whereNot({ status: 'SUPERSEDED' }).orderBy('created_at', 'desc'),

    // New upload replaces the previous document of the same type; a rejected captain goes back to PENDING.
    async insertDocument(userId, doc) {
      return db.transaction(async (trx) => {
        await trx('documents').where({ captain_id: userId, type: doc.type }).whereNot({ status: 'SUPERSEDED' }).update({ status: 'SUPERSEDED' });
        const publicId = randomUUID();
        await trx('documents').insert({
          public_id: publicId, captain_id: userId, type: doc.type, storage_key: doc.storageKey,
          mime_type: doc.mime, size_bytes: doc.size, sha256: doc.sha256, status: 'PENDING',
        });
        await trx('captain_profiles').where({ user_id: userId, approval_status: 'REJECTED' }).update({ approval_status: 'PENDING', rejection_reason: null });
        return trx('documents').where({ public_id: publicId }).first();
      });
    },

    findDocumentByPublicId: (pid) => db('documents').where({ public_id: pid }).first(),

    async setOnline(userId, online, loc) {
      const upd = { is_online: online };
      if (loc) {
        upd.current_location = db.raw("ST_PointFromText(?, 4326, 'axis-order=long-lat')", [`POINT(${Number(loc.lng)} ${Number(loc.lat)})`]);
        upd.location_updated_at = db.fn.now();
      }
      await db('captain_profiles').where({ user_id: userId }).update(upd);
    },

    // ---------- admin side ----------
    async listCaptains({ status, limit, offset }) {
      const q = db('users as u')
        .join('captain_profiles as cp', 'cp.user_id', 'u.id')
        .leftJoin('vehicles as v', 'v.captain_id', 'u.id')
        .where('u.role', 'CAPTAIN')
        .select('u.id', 'u.public_id', 'u.name', 'u.email', 'u.status as account_status', 'cp.approval_status', 'cp.is_online', 'cp.created_at', 'v.vehicle_number', 'v.model')
        .orderBy('cp.created_at', 'asc')
        .limit(limit)
        .offset(offset);
      if (status) q.where('cp.approval_status', status);
      return q;
    },

    findCaptainByPublicId: (pid) =>
      db('users as u')
        .join('captain_profiles as cp', 'cp.user_id', 'u.id')
        .where({ 'u.public_id': pid, 'u.role': 'CAPTAIN' })
        .select('u.id', 'u.public_id', 'u.name', 'u.email', 'u.status as account_status', 'cp.approval_status', 'cp.rejection_reason', 'cp.is_online')
        .first(),

    // Runs approval/rejection/suspension + audit entry atomically.
    async setApproval(userId, { status, reason, adminId, docStatus }, auditFn) {
      return db.transaction(async (trx) => {
        const before = await trx('captain_profiles').where({ user_id: userId }).forUpdate().first();
        const upd = { approval_status: status, rejection_reason: reason ?? null };
        if (status === 'APPROVED') Object.assign(upd, { approved_by: adminId, approved_at: trx.fn.now() });
        if (status !== 'APPROVED') upd.is_online = false; // suspended/rejected captains are forced offline
        await trx('captain_profiles').where({ user_id: userId }).update(upd);
        if (docStatus) {
          await trx('documents').where({ captain_id: userId, status: 'PENDING' })
            .update({ status: docStatus, reviewed_by: adminId, reviewed_at: trx.fn.now() });
        }
        await auditFn(trx, { approval_status: before.approval_status });
      });
    },

    async reviewDocument(docId, { status, note, adminId }, auditFn) {
      return db.transaction(async (trx) => {
        const before = await trx('documents').where({ id: docId }).forUpdate().first();
        await trx('documents').where({ id: docId }).update({ status, review_note: note ?? null, reviewed_by: adminId, reviewed_at: trx.fn.now() });
        await auditFn(trx, { status: before.status });
      });
    },
  };
}

module.exports = { createCaptainRepository, REQUIRED_DOCS };
