'use strict';

// Errors meaning the token is permanently unusable and should be forgotten.
const DEAD_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/invalid-argument',
]);

/**
 * FCM sender. Enabled only when a service-account file is configured (or a messaging client is
 * injected by tests). firebase-admin is lazy-loaded, mirroring auth/google.js.
 * send() resolves to { sent, deadTokens } and never throws.
 */
function createPushSender({ serviceAccountFile, messaging: injected, logger = require('../../lib/logger') }) {
  let messaging = injected || null;
  const enabled = Boolean(injected || serviceAccountFile);

  function client() {
    if (!messaging) {
      const fs = require('fs');
      const { initializeApp, getApps, cert } = require('firebase-admin/app');
      const { getMessaging } = require('firebase-admin/messaging');
      const account = JSON.parse(fs.readFileSync(serviceAccountFile, 'utf8'));
      const name = 'etaxi-fcm';
      const app = getApps().find((a) => a.name === name) || initializeApp({ credential: cert(account) }, name);
      messaging = getMessaging(app);
    }
    return messaging;
  }

  return {
    enabled,
    async send(tokens, { title, body, data }) {
      if (!enabled || !tokens.length) return { sent: 0, deadTokens: [] };
      try {
        // FCM data values must be strings.
        const strData = {};
        for (const [k, v] of Object.entries(data || {})) if (v !== null && v !== undefined) strData[k] = String(v);
        const res = await client().sendEachForMulticast({ tokens, notification: { title, body }, data: strData });
        const deadTokens = [];
        (res.responses || []).forEach((r, i) => {
          if (!r.success && r.error && DEAD_TOKEN_CODES.has(r.error.code)) deadTokens.push(tokens[i]);
        });
        return { sent: Number(res.successCount || 0), deadTokens };
      } catch (e) {
        logger.warn({ err: e.message }, 'push send failed');
        return { sent: 0, deadTokens: [] };
      }
    },
  };
}

module.exports = { createPushSender, DEAD_TOKEN_CODES };
