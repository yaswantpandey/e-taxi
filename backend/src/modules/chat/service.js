'use strict';
const { AppError } = require('../../lib/response');

const CHAT_STATUSES = ['ACCEPTED', 'ARRIVED', 'STARTED'];
const MAX_LEN = 500;
// Control characters stripped (newlines kept); always rendered as text, never HTML.
const clean = (s) => String(s || '').replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '').trim();

function createChatService({ chatRepo, rideService, notifier, now = () => Date.now() }) {
  const view = (m, ridePublicId) => ({
    id: m.id, rideId: ridePublicId, senderRole: m.sender_role, body: m.body, createdAt: new Date(m.created_at).toISOString(),
  });

  return {
    // Socket path: returns an ack instead of throwing.
    async send(user, ridePublicId, rawBody) {
      const ride = await rideService.canSubscribe(user, ridePublicId); // same ownership check as room joins
      if (!ride) return { ok: false, error: 'NOT_FOUND' };
      if (!CHAT_STATUSES.includes(ride.status)) return { ok: false, error: 'RIDE_NOT_ACTIVE' };
      const body = clean(rawBody);
      if (body.length < 1 || body.length > MAX_LEN) return { ok: false, error: 'INVALID_PAYLOAD' };
      const m = await chatRepo.insert({ ride_id: ride.id, sender_id: user.id, sender_role: user.role, body, created_at: new Date(now()) });
      const message = view(m, ride.public_id);
      notifier.toRide(ride.public_id, 'chat:message', message);
      return { ok: true, message };
    },

    async list(user, ridePublicId) {
      const ride = await rideService.loadOwned(user, ridePublicId);
      return (await chatRepo.listForRide(ride.id)).map((m) => view(m, ride.public_id));
    },
  };
}

module.exports = { createChatService, CHAT_STATUSES };
