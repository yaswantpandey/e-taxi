import { api } from './api';
import { app, firebaseConfig } from './firebase';

// Browser push via FCM. Offered only when the server has push enabled, a VAPID key is configured
// and the browser supports service workers + notifications. firebase/messaging is loaded lazily.
const VAPID_KEY = import.meta.env.VITE_FIREBASE_VAPID_KEY;
const tokenKey = (role) => `etaxi_push_${role}`;
let configPromise = null;

export function pushAvailable() {
  if (!VAPID_KEY || typeof window === 'undefined' || !('serviceWorker' in navigator) || !('Notification' in window) || !window.isSecureContext) {
    return Promise.resolve(false);
  }
  configPromise ||= (async () => {
    try {
      const { isSupported } = await import('firebase/messaging');
      if (!(await isSupported())) return false;
      const res = await fetch('/api/public/push-config', { credentials: 'same-origin' });
      const json = await res.json();
      return Boolean((json.data ?? json)?.enabled);
    } catch {
      return false;
    }
  })();
  return configPromise;
}

export const pushPermission = () => (typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);
export const hasPushToken = (role) => { try { return Boolean(localStorage.getItem(tokenKey(role))); } catch { return false; } };

// The SW cannot read Vite env, so the (public) Firebase config is passed as query params.
function registerWorker() {
  const params = new URLSearchParams();
  Object.entries(firebaseConfig).forEach(([k, v]) => v && params.set(k, v));
  return navigator.serviceWorker.register(`/firebase-messaging-sw.js?${params}`, { scope: '/firebase-cloud-messaging-push-scope' });
}

export async function enablePush(role) {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw Object.assign(new Error('PERMISSION_DENIED'), { code: 'PERMISSION_DENIED' });
  const { getMessaging, getToken } = await import('firebase/messaging');
  const registration = await registerWorker();
  const token = await getToken(getMessaging(app), { vapidKey: VAPID_KEY, serviceWorkerRegistration: registration });
  if (!token) throw new Error('NO_TOKEN');
  await api(role, '/push-tokens', { method: 'POST', body: { token } });
  try { localStorage.setItem(tokenKey(role), token); } catch { /* ignore */ }
  return token;
}

// Called before logout while the session is still valid. Best-effort: never blocks logout.
export async function disablePush(role) {
  let token = null;
  try { token = localStorage.getItem(tokenKey(role)); } catch { /* ignore */ }
  if (!token) return;
  try {
    await api(role, '/push-tokens', { method: 'DELETE', body: { token } });
  } catch { /* server prunes stale tokens */ }
  try { localStorage.removeItem(tokenKey(role)); } catch { /* ignore */ }
}
