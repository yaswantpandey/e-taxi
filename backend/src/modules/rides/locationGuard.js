'use strict';
const { haversineM } = require('../maps/service');

/**
 * Location anti-spoofing. Each captain's last accepted fix is kept in memory; a new fix is rejected if:
 *  - its device timestamp is not newer than the previous one, or drifts > 30 s from server time
 *  - implied speed exceeds MAX_SPEED_KMH (e.g. teleporting / mock-location apps)
 *  - it jumps more than JUMP_M within JUMP_WINDOW_MS
 * Repeated violations flag the captain (surfaced to admins) and further fixes are dropped.
 */
const LIMITS = Object.freeze({
  MAX_SPEED_KMH: 150,
  JUMP_M: 2000,
  JUMP_WINDOW_MS: 5000,
  MAX_CLOCK_SKEW_MS: 30000,
  MIN_INTERVAL_MS: 800,
  FLAG_AFTER: 5,
});

function createLocationGuard({ now = () => Date.now(), onFlag = () => {} } = {}) {
  const last = new Map(); // captainId -> { lat, lng, ts }
  const strikes = new Map();

  function check(captainId, fix) {
    const serverNow = now();
    if (Math.abs(fix.ts - serverNow) > LIMITS.MAX_CLOCK_SKEW_MS) return reject(captainId, 'CLOCK_SKEW');
    const prev = last.get(captainId);
    if (prev) {
      const dt = fix.ts - prev.ts;
      if (dt <= 0) return reject(captainId, 'NON_MONOTONIC');
      if (dt < LIMITS.MIN_INTERVAL_MS) return { ok: false, reason: 'TOO_FREQUENT', silent: true };
      const d = haversineM(prev, fix);
      if (d > LIMITS.JUMP_M && dt <= LIMITS.JUMP_WINDOW_MS) return reject(captainId, 'JUMP');
      const kmh = (d / 1000) / (dt / 3600000);
      if (d > 50 && kmh > LIMITS.MAX_SPEED_KMH) return reject(captainId, 'SPEED');
    }
    last.set(captainId, { lat: fix.lat, lng: fix.lng, ts: fix.ts });
    if (strikes.get(captainId)) strikes.set(captainId, Math.max(0, strikes.get(captainId) - 1));
    return { ok: true, prev };
  }

  function reject(captainId, reason) {
    const n = (strikes.get(captainId) || 0) + 1;
    strikes.set(captainId, n);
    if (n === LIMITS.FLAG_AFTER) onFlag(captainId, reason);
    return { ok: false, reason, flagged: n >= LIMITS.FLAG_AFTER };
  }

  return {
    check,
    lastFix: (captainId) => last.get(captainId),
    // Going offline clears history so the next session starts fresh (no false "jump").
    reset: (captainId) => { last.delete(captainId); strikes.delete(captainId); },
    isFlagged: (captainId) => (strikes.get(captainId) || 0) >= LIMITS.FLAG_AFTER,
  };
}

module.exports = { createLocationGuard, LIMITS };
