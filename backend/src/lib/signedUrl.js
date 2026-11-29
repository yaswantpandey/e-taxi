'use strict';
const { hmac, safeEqual } = require('./crypto');

// Short-lived, viewer-bound document links. The signature covers doc id + viewer + expiry,
// so a leaked URL expires quickly and can't be re-pointed at another document.
function createSignedUrls(secretB64, { ttlSec = 300, now = () => Date.now() } = {}) {
  const key = Buffer.from(secretB64, 'base64');
  const payload = (docId, viewerId, exp) => `doc:${docId}:${viewerId}:${exp}`;

  return {
    sign(docId, viewerId) {
      const exp = Math.floor(now() / 1000) + ttlSec;
      const sig = hmac(key, payload(docId, viewerId, exp));
      return `/api/files/${docId}?v=${encodeURIComponent(viewerId)}&exp=${exp}&sig=${sig}`;
    },
    verify(docId, viewerId, exp, sig) {
      const e = Number(exp);
      if (!Number.isInteger(e) || e < Math.floor(now() / 1000)) return false;
      return safeEqual(hmac(key, payload(docId, viewerId, e)), String(sig || ''));
    },
  };
}

module.exports = { createSignedUrls };
