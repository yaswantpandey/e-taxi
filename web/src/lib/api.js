// Access token lives in memory only (never localStorage) so XSS can't lift a long-lived credential.
// The refresh token is an httpOnly cookie scoped to /api/<role>/auth; CSRF token is echoed from its cookie.
const sessions = { passenger: null, captain: null, admin: null };

const readCookie = (name) =>
  document.cookie.split('; ').find((c) => c.startsWith(`${name}=`))?.split('=')[1] || '';

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function raw(path, { method = 'GET', body, token, headers = {} } = {}) {
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  let res;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: {
        ...(body && !isForm ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Network error. Check your connection and try again.');
  }
  const json = await res.json().catch(() => null);
  // No JSON envelope means the API itself didn't answer (proxy/gateway error while it is down or restarting).
  if (!json) throw new ApiError(res.status, 'SERVER_UNREACHABLE', 'Server is not responding right now. Please try again in a moment.');
  if (!res.ok || json.success === false) {
    const e = json.error || {};
    throw new ApiError(res.status, e.code || 'HTTP_ERROR', e.message || 'Request failed', e.details);
  }
  return json.data;
}

const csrfHeader = (role) => ({ 'X-CSRF-Token': readCookie(`etaxi_csrf_${role}`) });

export const auth = {
  getSession: (role) => sessions[role],
  setSession: (role, data) => (sessions[role] = data ? { user: data.user, accessToken: data.accessToken } : null),

  googleLogin: (role, idToken) => raw(`/api/${role}/auth/google`, { method: 'POST', body: { idToken, client: 'WEB' } }),
  totpEnroll: (mfaToken) => raw('/api/admin/auth/totp/enroll', { method: 'POST', body: { mfaToken } }),
  totpVerify: (mfaToken, code) => raw('/api/admin/auth/totp/verify', { method: 'POST', body: { mfaToken, code, client: 'WEB' } }),

  async refresh(role) {
    const data = await raw(`/api/${role}/auth/refresh`, { method: 'POST', body: { client: 'WEB' }, headers: csrfHeader(role) });
    auth.setSession(role, data);
    return data;
  },
  async logout(role) {
    try {
      await raw(`/api/${role}/auth/logout`, { method: 'POST', body: { client: 'WEB' }, headers: csrfHeader(role) });
    } finally {
      auth.setSession(role, null);
    }
  },
};

// Authenticated call for a role; transparently refreshes once on 401.
let refreshing = {};
export async function api(role, path, opts = {}) {
  const call = () => raw(`/api/${role}${path}`, { ...opts, token: sessions[role]?.accessToken });
  try {
    return await call();
  } catch (e) {
    if (e.status !== 401) throw e;
    refreshing[role] ||= auth.refresh(role).finally(() => delete refreshing[role]);
    await refreshing[role];
    return call();
  }
}
