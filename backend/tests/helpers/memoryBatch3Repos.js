'use strict';
const { randomUUID } = require('crypto');

const clone = (o) => (o ? { ...o } : undefined);

// In-memory fakes for the batch-3 repos (notifications, push tokens, tips, captain goals), same
// contracts as the Knex versions. Tips are written by memoryPayRepo.payTip, so they're read from there.
function createMemoryBatch3Repos({ payRepo }) {
  let seq = 1;

  const notes = [];
  const notificationsRepo = {
    _rows: notes,
    async create(row) { const n = { id: seq++, public_id: randomUUID(), read_at: null, ...row, created_at: row.created_at || new Date() }; notes.push(n); return clone(n); },
    findByPublicId: async (uid, pid) => clone(notes.find((n) => n.user_id === uid && n.public_id === pid)),
    listForUser: async (uid, { limit, beforeId }) => notes.filter((n) => n.user_id === uid && (!beforeId || n.id < beforeId)).sort((a, b) => b.id - a.id).slice(0, limit).map(clone),
    unreadCount: async (uid) => notes.filter((n) => n.user_id === uid && !n.read_at).length,
    async markRead(uid, pids) {
      const hit = notes.filter((n) => n.user_id === uid && !n.read_at && (!pids || pids.includes(n.public_id)));
      hit.forEach((n) => (n.read_at = new Date()));
      return hit.length;
    },
  };

  const tokens = [];
  const pushTokensRepo = {
    _rows: tokens,
    async upsert(uid, token) {
      const t = tokens.find((x) => x.token === token);
      if (t) Object.assign(t, { user_id: uid, last_seen_at: new Date() });
      else tokens.push({ id: seq++, user_id: uid, token, platform: 'web', created_at: new Date(), last_seen_at: new Date() });
    },
    listForUser: async (uid) => tokens.filter((t) => t.user_id === uid).map((t) => t.token),
    async removeForUser(uid, token) { const i = tokens.findIndex((t) => t.user_id === uid && t.token === token); if (i >= 0) tokens.splice(i, 1); },
    async removeTokens(list) { for (const tk of list) { const i = tokens.findIndex((t) => t.token === tk); if (i >= 0) tokens.splice(i, 1); } },
  };

  const tipsRepo = {
    findByRide: async (rideId) => clone(payRepo._tips.find((t) => t.ride_id === rideId)),
    amountsForRides: async (ids) => new Map(payRepo._tips.filter((t) => ids.includes(t.ride_id)).map((t) => [t.ride_id, t.amount_paise])),
    async captainTotals(cid, since) {
      const mine = payRepo._tips.filter((t) => t.captain_id === cid);
      const sum = (rs) => rs.reduce((s, t) => s + t.amount_paise, 0);
      return { total: sum(mine), since: sum(mine.filter((t) => t.created_at >= since)) };
    },
  };

  const prefs = new Map();
  const row = (cid) => {
    if (!prefs.has(cid)) prefs.set(cid, { captain_id: cid, daily_goal_paise: null, dest_lat: null, dest_lng: null, dest_address: null, dest_radius_m: null, dest_active: false, dest_uses_date: null, dest_uses_count: 0 });
    return prefs.get(cid);
  };
  const goalsRepo = {
    _prefs: prefs,
    get: async (cid) => clone(prefs.get(cid)) || null,
    async setGoal(cid, goal) { row(cid).daily_goal_paise = goal; },
    async activateDestination(cid, { lat, lng, address, radiusM }, today, limit) {
      const p = row(cid);
      const used = p.dest_uses_date === today ? p.dest_uses_count : 0;
      if (used >= limit) return { status: 'LIMIT', usesCount: used };
      Object.assign(p, { dest_lat: lat, dest_lng: lng, dest_address: address || null, dest_radius_m: radiusM, dest_active: true, dest_uses_date: today, dest_uses_count: used + 1 });
      return { status: 'OK', usesCount: used + 1 };
    },
    async deactivateDestination(cid) { const p = prefs.get(cid); if (!p || !p.dest_active) return false; p.dest_active = false; return true; },
  };

  return { notificationsRepo, pushTokensRepo, tipsRepo, goalsRepo };
}

module.exports = { createMemoryBatch3Repos };
