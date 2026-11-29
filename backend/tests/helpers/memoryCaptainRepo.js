'use strict';
const { randomUUID } = require('crypto');
const { AppError } = require('../../src/lib/response');

// In-memory captain repository sharing the user list of the memory auth repo.
function createMemoryCaptainRepo(authRepo) {
  const profiles = new Map();
  const vehicles = new Map();
  const docs = [];
  let seq = 1000;
  const prof = (uid) => {
    if (!profiles.has(uid)) profiles.set(uid, { user_id: uid, approval_status: 'PENDING', rejection_reason: null, is_online: false, loc: null });
    return profiles.get(uid);
  };
  const clone = (o) => (o ? { ...o } : undefined);

  return {
    _profiles: profiles,
    _vehicles: vehicles,
    _docs: docs,
    getProfile: async (uid) => clone(prof(uid)),
    getVehicle: async (uid) => clone(vehicles.get(uid)),
    async upsertVehicle(uid, v) {
      for (const [other, ov] of vehicles) if (other !== uid && ov.vehicle_number === v.vehicleNumber) throw new AppError(409, 'VEHICLE_NUMBER_TAKEN', 'taken');
      vehicles.set(uid, { id: vehicles.get(uid)?.id || seq++, captain_id: uid, vehicle_number: v.vehicleNumber, model: v.model, fuel_type: 'ELECTRIC', ev_type: v.evType, battery_kwh: v.batteryKwh ?? null, color: v.color ?? null, seats: v.seats });
      return clone(vehicles.get(uid));
    },
    listCurrentDocuments: async (uid) => docs.filter((d) => d.captain_id === uid && d.status !== 'SUPERSEDED').map(clone),
    async insertDocument(uid, d) {
      docs.filter((x) => x.captain_id === uid && x.type === d.type && x.status !== 'SUPERSEDED').forEach((x) => (x.status = 'SUPERSEDED'));
      const row = { id: seq++, public_id: randomUUID(), captain_id: uid, type: d.type, storage_key: d.storageKey, mime_type: d.mime, size_bytes: d.size, sha256: d.sha256, status: 'PENDING', created_at: new Date() };
      docs.push(row);
      const p = prof(uid);
      if (p.approval_status === 'REJECTED') Object.assign(p, { approval_status: 'PENDING', rejection_reason: null });
      return clone(row);
    },
    findDocumentByPublicId: async (pid) => clone(docs.find((d) => d.public_id === pid)),
    async setOnline(uid, online, loc) {
      Object.assign(prof(uid), { is_online: online }, loc ? { loc } : {});
    },
    async listCaptains({ status, limit, offset }) {
      return authRepo._users
        .filter((u) => u.role === 'CAPTAIN')
        .map((u) => ({ id: u.id, public_id: u.public_id, name: u.name, email: u.email, account_status: u.status, ...prof(u.id), vehicle_number: vehicles.get(u.id)?.vehicle_number, model: vehicles.get(u.id)?.model }))
        .filter((r) => !status || r.approval_status === status)
        .slice(offset, offset + limit);
    },
    async findCaptainByPublicId(pid) {
      const u = authRepo._users.find((x) => x.public_id === pid && x.role === 'CAPTAIN');
      return u && { id: u.id, public_id: u.public_id, name: u.name, email: u.email, account_status: u.status, ...prof(u.id) };
    },
    async setApproval(uid, { status, reason, adminId, docStatus }, auditFn) {
      const p = prof(uid);
      const before = { approval_status: p.approval_status };
      Object.assign(p, { approval_status: status, rejection_reason: reason ?? null });
      if (status !== 'APPROVED') p.is_online = false;
      if (docStatus) docs.filter((d) => d.captain_id === uid && d.status === 'PENDING').forEach((d) => Object.assign(d, { status: docStatus, reviewed_by: adminId }));
      await auditFn(null, before);
    },
    async reviewDocument(id, { status, note, adminId }, auditFn) {
      const d = docs.find((x) => x.id === id);
      const before = { status: d.status };
      Object.assign(d, { status, review_note: note ?? null, reviewed_by: adminId });
      await auditFn(null, before);
    },
  };
}

module.exports = { createMemoryCaptainRepo };
