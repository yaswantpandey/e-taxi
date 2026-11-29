import { io } from 'socket.io-client';
import { config } from './config';
import { auth } from './api';

let socket = null;
let socketRole = null;

// One authenticated socket for the signed-in role. The token is read on every (re)connect.
export function getSocket() {
  const { role } = auth.get();
  if (socket && socketRole === role) return socket;
  if (socket) socket.close();
  socketRole = role;
  socket = io(config.API_URL, {
    path: '/socket.io',
    transports: ['websocket'],
    auth: (cb) => cb({ token: auth.get().accessToken, role }),
  });
  let retried = false;
  socket.on('connect', () => { retried = false; });
  socket.on('connect_error', async (err) => {
    if (err.message !== 'UNAUTHORIZED' || retried) return;
    retried = true;
    try { await auth.refresh(role); socket.connect(); } catch { /* signed out */ }
  });
  socket.on('disconnect', async (reason) => {
    if (reason !== 'io server disconnect') return; // server drops the socket when the token expires
    try { await auth.refresh(role); socket.connect(); } catch { /* signed out */ }
  });
  return socket;
}

export const emitAck = (s, event, payload) =>
  new Promise((resolve) => s.timeout(5000).emit(event, payload, (err, res) => resolve(err ? { ok: false, error: 'TIMEOUT' } : res)));

export function closeSocket() {
  if (socket) socket.close();
  socket = null;
  socketRole = null;
}
