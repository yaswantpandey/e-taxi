import { io } from 'socket.io-client';
import { auth } from './api';

// One socket per role. The handshake reads the current in-memory access token each time it
// (re)connects; on UNAUTHORIZED it refreshes once via the httpOnly cookie and retries.
const sockets = {};

export function getSocket(role) {
  if (sockets[role]) return sockets[role];
  const s = io({
    path: '/socket.io',
    transports: ['websocket'],
    autoConnect: false,
    auth: (cb) => cb({ token: auth.getSession(role)?.accessToken, role }),
  });
  let retried = false;
  s.on('connect', () => { retried = false; });
  s.on('connect_error', async (err) => {
    if (err.message !== 'UNAUTHORIZED' || retried) return;
    retried = true;
    try {
      await auth.refresh(role);
      s.connect();
    } catch { /* RequireRole will send the user to login */ }
  });
  // Server disconnects when the access token expires: refresh and reconnect.
  s.on('disconnect', async (reason) => {
    if (reason !== 'io server disconnect') return;
    try {
      await auth.refresh(role);
      s.connect();
    } catch { /* logged out */ }
  });
  s.connect();
  sockets[role] = s;
  return s;
}

export const emitAck = (s, event, payload) =>
  new Promise((resolve) => s.timeout(5000).emit(event, payload, (err, res) => resolve(err ? { ok: false, error: 'TIMEOUT' } : res)));

export function closeSocket(role) {
  sockets[role]?.close();
  delete sockets[role];
}
