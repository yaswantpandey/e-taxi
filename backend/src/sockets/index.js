'use strict';
const { Server } = require('socket.io');
const logger = require('../lib/logger');
const s = require('../modules/rides/schemas');

const ROLES = ['PASSENGER', 'CAPTAIN'];
const userRoom = (id) => `user:${id}`;
const rideRoom = (publicId) => `ride:${publicId}`;

// Token bucket per socket: `rate` events/sec, burst `burst`.
function bucket(rate, burst) {
  let tokens = burst;
  let last = Date.now();
  return () => {
    const t = Date.now();
    tokens = Math.min(burst, tokens + ((t - last) / 1000) * rate);
    last = t;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}

/**
 * Socket.io security model:
 *  - Handshake must carry a valid access token for an allowed role (verified like REST, incl. audience).
 *  - User is re-loaded; blocked users are refused. Socket is disconnected when the token expires.
 *  - Every inbound event is role-checked, rate-limited and Zod-validated; unknown events are ignored.
 *  - Ride rooms are joined only after an ownership check (passenger or assigned captain of an active ride).
 *  - Clients can never emit to rooms: all broadcasts originate server-side.
 */
function attachSockets(httpServer, { config, tokens, repo, rideService, captainService, chatService }) {
  const io = new Server(httpServer, {
    cors: { origin: config.CORS_ORIGINS, credentials: true },
    maxHttpBufferSize: 16 * 1024,
    pingInterval: 20000,
    pingTimeout: 20000,
  });

  io.use(async (socket, next) => {
    try {
      const { token, role } = socket.handshake.auth || {};
      const R = String(role || '').toUpperCase();
      if (!ROLES.includes(R) || typeof token !== 'string') throw new Error('unauthorized');
      const payload = tokens.verifyAccess(token, R);
      const user = await repo.findUserByPublicId(payload.sub);
      if (!user || user.role !== R || user.status !== 'ACTIVE') throw new Error('unauthorized');
      socket.data.user = { id: user.id, publicId: user.public_id, role: user.role, name: user.name };
      socket.data.exp = payload.exp * 1000;
      next();
    } catch {
      next(new Error('UNAUTHORIZED'));
    }
  });

  io.on('connection', (socket) => {
    const user = socket.data.user;
    socket.join(userRoom(user.id));
    const allow = bucket(3, 6);
    const chatAllow = bucket(1, 5); // chat gets its own tighter budget on top of the shared one
    const expiryTimer = setTimeout(() => socket.disconnect(true), Math.max(0, socket.data.exp - Date.now()));

    // Wraps a handler with expiry + rate limit + role + schema checks and a safe ack.
    const on = (event, roles, schema, handler) =>
      socket.on(event, async (raw, ack) => {
        const reply = typeof ack === 'function' ? ack : () => {};
        if (Date.now() >= socket.data.exp) return socket.disconnect(true);
        if (!roles.includes(user.role)) return reply({ ok: false, error: 'FORBIDDEN' });
        if (!allow()) return reply({ ok: false, error: 'RATE_LIMITED' });
        const parsed = schema.safeParse(raw);
        if (!parsed.success) return reply({ ok: false, error: 'INVALID_PAYLOAD' });
        try {
          reply(await handler(parsed.data));
        } catch (e) {
          logger.warn({ event, err: e.message, uid: user.id }, 'socket handler error');
          reply({ ok: false, error: 'SERVER_ERROR' });
        }
      });

    on('ride:subscribe', ['PASSENGER', 'CAPTAIN'], s.subscribe, async ({ rideId }) => {
      const ride = await rideService.canSubscribe(user, rideId);
      if (!ride) return { ok: false, error: 'NOT_FOUND' };
      socket.join(rideRoom(ride.public_id));
      return { ok: true };
    });
    on('ride:unsubscribe', ['PASSENGER', 'CAPTAIN'], s.subscribe, async ({ rideId }) => {
      socket.leave(rideRoom(rideId));
      return { ok: true };
    });
    on('captain:location', ['CAPTAIN'], s.location, async (fix) => {
      const r = await rideService.captainLocation(user, fix);
      return r.ok ? { ok: true } : { ok: false, error: r.reason };
    });

    on('chat:send', ['PASSENGER', 'CAPTAIN'], s.chatSend, async ({ rideId, body }) => {
      if (!chatAllow()) return { ok: false, error: 'RATE_LIMITED' };
      return chatService.send(user, rideId, body);
    });

    socket.on('disconnect', () => clearTimeout(expiryTimer));
  });

  // Ride rooms close when a ride ends.
  const notifier = {
    toUser: (userId, event, payload) => io.to(userRoom(userId)).emit(event, payload),
    toRide: (ridePublicId, event, payload) => io.to(rideRoom(ridePublicId)).emit(event, payload),
  };
  return { io, notifier };
}

// Late-bound notifier so services can be built before the HTTP server exists.
function createDeferredNotifier() {
  let impl = { toUser() {}, toRide() {} };
  return { bind: (n) => { impl = n; }, toUser: (...a) => impl.toUser(...a), toRide: (...a) => impl.toRide(...a) };
}

module.exports = { attachSockets, createDeferredNotifier, userRoom, rideRoom };
