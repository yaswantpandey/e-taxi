'use strict';
const crypto = require('crypto');
const { AppError } = require('../../lib/response');
const { sniff, containsActiveContent } = require('../../lib/fileSniff');
const { REQUIRED_DOCS } = require('./repository');

const ONLINE_ALLOWED = 'APPROVED';
// Admin transitions on captain approval status. Anything else is rejected with 409.
const APPROVAL_TRANSITIONS = {
  approve: { from: ['PENDING', 'REJECTED'], to: 'APPROVED', audit: 'CAPTAIN_APPROVE' },
  reject: { from: ['PENDING', 'APPROVED'], to: 'REJECTED', audit: 'CAPTAIN_REJECT' },
  suspend: { from: ['APPROVED', 'PENDING'], to: 'SUSPENDED', audit: 'CAPTAIN_SUSPEND' },
  reinstate: { from: ['SUSPENDED'], to: 'APPROVED', audit: 'CAPTAIN_REINSTATE' },
};

function createCaptainService({ captainRepo, userRepo, storage, signedUrls, audit, availabilityHooks = {} }) {
  const docView = (d, viewerPublicId) => ({
    id: d.public_id, type: d.type, status: d.status, reviewNote: d.review_note || null,
    mimeType: d.mime_type, sizeBytes: d.size_bytes, uploadedAt: d.created_at,
    url: signedUrls.sign(d.public_id, viewerPublicId),
  });
  const vehicleView = (v) =>
    v && { vehicleNumber: v.vehicle_number, model: v.model, fuelType: v.fuel_type, evType: v.ev_type, batteryKwh: v.battery_kwh === null ? null : Number(v.battery_kwh), color: v.color, seats: v.seats };

  function checklist(profile, vehicle, docs) {
    const byType = Object.fromEntries(docs.map((d) => [d.type, d]));
    const missing = REQUIRED_DOCS.filter((t) => !byType[t]);
    return { vehicleSubmitted: Boolean(vehicle), missingDocuments: missing, readyForReview: Boolean(vehicle) && missing.length === 0 };
  }

  async function onboarding(user) {
    const [profile, vehicle, docs] = await Promise.all([
      captainRepo.getProfile(user.id), captainRepo.getVehicle(user.id), captainRepo.listCurrentDocuments(user.id),
    ]);
    return {
      approvalStatus: profile.approval_status,
      rejectionReason: profile.rejection_reason || null,
      isOnline: Boolean(profile.is_online),
      vehicle: vehicleView(vehicle),
      documents: docs.map((d) => docView(d, user.publicId)),
      checklist: checklist(profile, vehicle, docs),
    };
  }

  async function saveVehicle(user, input) {
    const profile = await captainRepo.getProfile(user.id);
    // Approved vehicle details are locked; changes would bypass review.
    if (['APPROVED', 'SUSPENDED'].includes(profile.approval_status)) {
      throw new AppError(409, 'VEHICLE_LOCKED', 'Vehicle details cannot be changed after approval. Contact support.');
    }
    return vehicleView(await captainRepo.upsertVehicle(user.id, input));
  }

  async function uploadDocument(user, type, file) {
    const profile = await captainRepo.getProfile(user.id);
    if (profile.approval_status === 'SUSPENDED') throw new AppError(403, 'CAPTAIN_SUSPENDED', 'Account suspended');
    if (profile.approval_status === 'APPROVED') {
      throw new AppError(409, 'DOCUMENTS_LOCKED', 'Documents are locked after approval. Contact support to update them.');
    }

    const detected = sniff(file.buffer);
    if (!detected) throw new AppError(415, 'UNSUPPORTED_FILE_TYPE', 'File content is not a valid JPEG, PNG or PDF');
    if (detected.mime !== file.mimetype) throw new AppError(415, 'FILE_TYPE_MISMATCH', 'File content does not match its declared type');
    if (type === 'VEHICLE_PHOTO' && detected.mime === 'application/pdf') {
      throw new AppError(415, 'PHOTO_REQUIRED', 'Vehicle photo must be a JPEG or PNG image');
    }
    if (containsActiveContent(file.buffer, detected.mime)) throw new AppError(415, 'UNSAFE_FILE', 'File rejected for security reasons');

    const storageKey = storage.newKey(detected.ext); // random name; original filename is discarded
    await storage.put(storageKey, file.buffer);
    try {
      const doc = await captainRepo.insertDocument(user.id, {
        type, storageKey, mime: detected.mime, size: file.buffer.length,
        sha256: crypto.createHash('sha256').update(file.buffer).digest('hex'),
      });
      return docView(doc, user.publicId);
    } catch (e) {
      await storage.remove(storageKey).catch(() => {});
      throw e;
    }
  }

  async function setAvailability(user, { online, lat, lng }) {
    const profile = await captainRepo.getProfile(user.id);
    if (online) {
      if (profile.approval_status !== ONLINE_ALLOWED) {
        throw new AppError(403, 'CAPTAIN_NOT_APPROVED', profile.approval_status === 'SUSPENDED'
          ? 'Your account is suspended' : 'Your account must be approved before you can go online');
      }
      const vehicle = await captainRepo.getVehicle(user.id);
      if (!vehicle || vehicle.fuel_type !== 'ELECTRIC') throw new AppError(403, 'VEHICLE_REQUIRED', 'An approved electric vehicle is required');
      await captainRepo.setOnline(user.id, true, { lat, lng });
    } else {
      if (availabilityHooks.hasActiveRide && (await availabilityHooks.hasActiveRide(user.id))) {
        throw new AppError(409, 'RIDE_IN_PROGRESS', 'Finish or cancel your current ride before going offline');
      }
      await captainRepo.setOnline(user.id, false);
      if (availabilityHooks.onOffline) availabilityHooks.onOffline(user.id); // stop location history
    }
    return { isOnline: online };
  }

  // ---------- admin ----------
  async function listCaptains(q) {
    const rows = await captainRepo.listCaptains({ status: q.status, limit: q.limit, offset: (q.page - 1) * q.limit });
    return rows.map((r) => ({
      id: r.public_id, name: r.name, email: r.email, accountStatus: r.account_status,
      approvalStatus: r.approval_status, isOnline: Boolean(r.is_online), vehicleNumber: r.vehicle_number || null,
      model: r.model || null, signedUpAt: r.created_at,
    }));
  }

  async function mustFindCaptain(publicId) {
    const c = await captainRepo.findCaptainByPublicId(publicId);
    if (!c) throw new AppError(404, 'CAPTAIN_NOT_FOUND', 'Captain not found');
    return c;
  }

  async function captainDetail(admin, publicId) {
    const c = await mustFindCaptain(publicId);
    const [vehicle, docs] = await Promise.all([captainRepo.getVehicle(c.id), captainRepo.listCurrentDocuments(c.id)]);
    return {
      id: c.public_id, name: c.name, email: c.email, accountStatus: c.account_status,
      approvalStatus: c.approval_status, rejectionReason: c.rejection_reason || null, isOnline: Boolean(c.is_online),
      vehicle: vehicleView(vehicle),
      documents: docs.map((d) => docView(d, admin.publicId)),
      checklist: checklist(c, vehicle, docs),
    };
  }

  async function changeApproval(req, publicId, action, reason) {
    const t = APPROVAL_TRANSITIONS[action];
    const c = await mustFindCaptain(publicId);
    if (!t.from.includes(c.approval_status)) {
      throw new AppError(409, 'INVALID_APPROVAL_TRANSITION', `Cannot ${action} a captain who is ${c.approval_status.toLowerCase()}`);
    }
    if (t.to === 'APPROVED' && action === 'approve') {
      const [vehicle, docs] = await Promise.all([captainRepo.getVehicle(c.id), captainRepo.listCurrentDocuments(c.id)]);
      const cl = checklist(c, vehicle, docs);
      if (!cl.readyForReview) throw new AppError(409, 'ONBOARDING_INCOMPLETE', 'Vehicle and all documents are required', cl);
      if (docs.some((d) => d.status === 'REJECTED')) throw new AppError(409, 'DOCUMENT_REJECTED', 'A document is rejected; captain must re-upload it');
    }
    const docStatus = action === 'approve' ? 'APPROVED' : action === 'reject' ? 'REJECTED' : null;
    await captainRepo.setApproval(
      c.id,
      { status: t.to, reason: reason || null, adminId: req.user.id, docStatus },
      (trx, before) => audit.record(req, { action: t.audit, targetType: 'CAPTAIN', targetId: c.public_id, before, after: { approval_status: t.to, reason: reason || null } }, trx)
    );
    return { id: c.public_id, approvalStatus: t.to };
  }

  async function reviewDocument(req, docPublicId, { status, note }) {
    const doc = await captainRepo.findDocumentByPublicId(docPublicId);
    if (!doc || doc.status === 'SUPERSEDED') throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
    await captainRepo.reviewDocument(doc.id, { status, note, adminId: req.user.id }, (trx, before) =>
      audit.record(req, { action: `DOCUMENT_${status}`, targetType: 'DOCUMENT', targetId: doc.public_id, before, after: { status, note: note || null } }, trx)
    );
    return { id: doc.public_id, status };
  }

  // ---------- signed file access ----------
  // Object-level authorization: only the owning captain or an admin may open a document,
  // and the link must carry a valid, unexpired signature bound to that viewer.
  async function openDocument(docPublicId, { v, exp, sig }) {
    if (!signedUrls.verify(docPublicId, v, exp, sig)) throw new AppError(403, 'LINK_INVALID', 'This link is invalid or has expired');
    const [doc, viewer] = await Promise.all([captainRepo.findDocumentByPublicId(docPublicId), userRepo.findUserByPublicId(v)]);
    if (!doc || !viewer || viewer.status !== 'ACTIVE') throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
    const isOwner = viewer.role === 'CAPTAIN' && viewer.id === doc.captain_id;
    if (!isOwner && viewer.role !== 'ADMIN') throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
    return { doc, stream: storage.stream(doc.storage_key) };
  }

  return { onboarding, saveVehicle, uploadDocument, setAvailability, listCaptains, captainDetail, changeApproval, reviewDocument, openDocument };
}

module.exports = { createCaptainService, APPROVAL_TRANSITIONS };
