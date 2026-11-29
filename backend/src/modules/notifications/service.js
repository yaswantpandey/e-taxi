'use strict';
const { AppError } = require('../../lib/response');
const { t, rupees } = require('../../lib/i18n');
const logger = require('../../lib/logger');

const PAGE = 30;
const iso = (d) => (d ? new Date(d).toISOString() : null);
const view = (n) => ({
  id: n.public_id, type: n.type, title: n.title, body: n.body, data: n.data || null, readAt: iso(n.read_at), createdAt: iso(n.created_at),
});

/**
 * Wraps the socket notifier: every event is forwarded unchanged, and the user-facing ones are also
 * persisted to the inbox (localized by users.lang), pushed live as 'notification:new' and sent via
 * FCM when configured. Persistence/push run off the request path and can never throw into callers.
 * Without a notificationsRepo (unit tests) it is a transparent pass-through.
 */
function createNotificationService({ inner, notificationsRepo, pushTokensRepo, push, userRepo, rideRepo, now = () => Date.now() }) {
  const pending = new Set();
  const track = (p) => {
    const run = p.catch((e) => logger.error({ err: e }, 'notification failed')).finally(() => pending.delete(run));
    pending.add(run);
    return run;
  };

  async function deliver(userId, type, vars, data) {
    const u = await userRepo.findUserById(userId);
    if (!u) return null;
    const { title, body } = t(u.lang, type, vars);
    const n = await notificationsRepo.create({ user_id: userId, type, title, body, data, created_at: new Date(now()) });
    inner.toUser(userId, 'notification:new', { id: n.public_id, type, title, body, data: n.data || null, createdAt: iso(n.created_at) });
    if (push && push.enabled && pushTokensRepo) {
      try {
        const tokens = await pushTokensRepo.listForUser(userId);
        const r = await push.send(tokens, { title, body, data: { type, notificationId: n.public_id, ...(data || {}) } });
        if (r.deadTokens.length) await pushTokensRepo.removeTokens(r.deadTokens);
      } catch (e) {
        logger.warn({ err: e.message, userId }, 'push delivery failed');
      }
    }
    return n;
  }

  const firstName = async (id) => { const u = id ? await userRepo.findUserById(id) : null; return u ? u.name.split(' ')[0] : 'Your captain'; };

  // Maps a raw socket event to zero or one inbox notification for this recipient.
  async function fromUserEvent(userId, event, p = {}) {
    if (event === 'ride:update' && p.rideId) {
      const ride = await rideRepo.findRideByPublicId(p.rideId);
      if (!ride) return;
      const isPassenger = ride.passenger_id === userId;
      const data = { rideId: ride.public_id, status: p.status };
      if (p.status === 'ACCEPTED' && isPassenger) return deliver(userId, 'RIDE_ACCEPTED', { captain: await firstName(ride.captain_id) }, data);
      if (p.status === 'ARRIVED' && isPassenger) return deliver(userId, 'CAPTAIN_ARRIVED', {}, data);
      if (p.status === 'STARTED' && isPassenger) return deliver(userId, 'RIDE_STARTED', {}, data);
      if (p.status === 'COMPLETED') return deliver(userId, 'RIDE_COMPLETED', { fare: rupees(ride.final_fare_paise) }, data);
      if (p.status === 'CANCELLED') {
        const actorIsMe = (ride.cancelled_by === 'PASSENGER' && isPassenger) || (ride.cancelled_by === 'CAPTAIN' && !isPassenger);
        if (!actorIsMe) return deliver(userId, 'RIDE_CANCELLED', {}, data);
      }
      return;
    }
    if (event === 'payment:required') return deliver(userId, 'PAYMENT_REQUIRED', { amount: rupees(p.amountPaise) }, { rideId: p.rideId });
    if (event === 'scheduled:update' && ['DISPATCHED', 'FAILED'].includes(p.status)) {
      return deliver(userId, p.status === 'DISPATCHED' ? 'SCHEDULED_DISPATCHED' : 'SCHEDULED_FAILED', {}, { scheduledId: p.id, rideId: p.rideId || null });
    }
    if (event === 'wallet:update' && p.reason === 'REFERRAL') return deliver(userId, 'REFERRAL_REWARD', { amount: rupees(p.amountPaise) }, { amountPaise: p.amountPaise });
    if (event === 'tip:received') return deliver(userId, 'TIP_RECEIVED', { amount: rupees(p.amountPaise) }, { rideId: p.rideId, amountPaise: p.amountPaise });
  }

  async function fromRideEvent(ridePublicId, event, p = {}) {
    if (event !== 'chat:message') return;
    const ride = await rideRepo.findRideByPublicId(ridePublicId);
    if (!ride) return;
    const to = p.senderRole === 'PASSENGER' ? ride.captain_id : ride.passenger_id; // the other party only
    if (to) await deliver(to, 'CHAT_MESSAGE', { body: String(p.body || '').slice(0, 300) }, { rideId: ride.public_id });
  }

  const notifier = {
    toUser(userId, event, payload) {
      inner.toUser(userId, event, payload);
      if (notificationsRepo) track(fromUserEvent(userId, event, payload));
    },
    toRide(ridePublicId, event, payload) {
      inner.toRide(ridePublicId, event, payload);
      if (notificationsRepo) track(fromRideEvent(ridePublicId, event, payload));
    },
    bind: (n) => inner.bind && inner.bind(n),
    idle: () => Promise.all([...pending]),
  };

  // ---------------- inbox API ----------------
  const api = {
    async list(user, { before }) {
      let beforeId;
      if (before) {
        const b = await notificationsRepo.findByPublicId(user.id, before);
        if (!b) throw new AppError(404, 'NOTIFICATION_NOT_FOUND', 'Notification not found');
        beforeId = b.id;
      }
      const [rows, unreadCount] = await Promise.all([notificationsRepo.listForUser(user.id, { limit: PAGE, beforeId }), notificationsRepo.unreadCount(user.id)]);
      return { items: rows.map(view), unreadCount };
    },
    async markRead(user, ids) {
      await notificationsRepo.markRead(user.id, ids && ids.length ? ids : null);
      return { unreadCount: await notificationsRepo.unreadCount(user.id) };
    },
    async addToken(user, token) {
      await pushTokensRepo.upsert(user.id, token);
      return { ok: true };
    },
    async removeToken(user, token) {
      await pushTokensRepo.removeForUser(user.id, token);
      return { ok: true };
    },
    pushConfig: () => ({ enabled: Boolean(push && push.enabled) }),
  };

  return { notifier, ...api, deliver };
}

module.exports = { createNotificationService, PAGE };
