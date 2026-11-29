import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import { config } from './config';

/**
 * Mobile session model:
 *  - access token: memory only (lost on app kill; restored via refresh)
 *  - refresh token: expo-secure-store (Keychain / Android Keystore), one per role, rotated on every refresh
 *  - the API is called with `client: "MOBILE"`, so no cookies are used and CSRF does not apply
 */
const RT_KEY = (role) => `etaxi_rt_${role}`;
const ROLE_KEY = 'etaxi_last_role';
const session = { role: null, accessToken: null, user: null };
let refreshing = null;
const listeners = new Set();

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    Object.assign(this, { status, code, details });
  }
}

async function raw(path, { method = 'GET', body, token, headers = {}, form } = {}) {
  let res;
  try {
    res = await fetch(`${config.API_URL}${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: form || (body ? JSON.stringify(body) : undefined),
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'No connection. Check your internet and try again.');
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.success === false) {
    const e = json.error || {};
    throw new ApiError(res.status, e.code || 'HTTP_ERROR', e.message || 'Request failed', e.details);
  }
  return json.data;
}

function setSession(role, data) {
  session.role = role;
  session.accessToken = data ? data.accessToken : null;
  session.user = data ? data.user : null;
  listeners.forEach((fn) => fn({ ...session }));
}

export const auth = {
  get: () => ({ ...session }),
  subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },

  async signInWithGoogle(role, idToken) {
    const data = await raw(`/api/${role}/auth/google`, { method: 'POST', body: { idToken, client: 'MOBILE' } });
    await SecureStore.setItemAsync(RT_KEY(role), data.refreshToken, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
    await SecureStore.setItemAsync(ROLE_KEY, role);
    setSession(role, data);
    return data;
  },

  // Called on launch: if a refresh token exists for the last role, rotate it to get a session.
  async restore() {
    const role = await SecureStore.getItemAsync(ROLE_KEY);
    if (!role) return null;
    try {
      return await auth.refresh(role);
    } catch {
      return null;
    }
  },

  async refresh(role = session.role) {
    const rt = await SecureStore.getItemAsync(RT_KEY(role));
    if (!rt) throw new ApiError(401, 'NO_SESSION', 'Please sign in');
    try {
      const data = await raw(`/api/${role}/auth/refresh`, { method: 'POST', body: { client: 'MOBILE', refreshToken: rt } });
      await SecureStore.setItemAsync(RT_KEY(role), data.refreshToken, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
      setSession(role, data);
      return data;
    } catch (e) {
      if (e.status === 401 || e.status === 403) {
        await SecureStore.deleteItemAsync(RT_KEY(role));
        setSession(null, null);
      }
      throw e;
    }
  },

  async signOut() {
    const role = session.role;
    if (role) {
      const rt = await SecureStore.getItemAsync(RT_KEY(role));
      if (rt) await raw(`/api/${role}/auth/logout`, { method: 'POST', body: { client: 'MOBILE', refreshToken: rt } }).catch(() => {});
      await SecureStore.deleteItemAsync(RT_KEY(role));
    }
    await SecureStore.deleteItemAsync(ROLE_KEY);
    setSession(null, null);
  },
};

// Authenticated call for the current role; refreshes once on 401 (concurrent calls share one refresh).
export async function api(path, opts = {}) {
  const role = session.role;
  if (!role) throw new ApiError(401, 'NO_SESSION', 'Please sign in');
  const call = () => raw(`/api/${role}${path}`, { ...opts, token: session.accessToken });
  try {
    return await call();
  } catch (e) {
    if (e.status !== 401) throw e;
    refreshing ||= auth.refresh(role).finally(() => { refreshing = null; });
    await refreshing;
    return call();
  }
}

export const newIdempotencyKey = () => Crypto.randomUUID();
