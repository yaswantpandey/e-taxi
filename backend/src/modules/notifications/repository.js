'use strict';
const { randomUUID } = require('crypto');

const isDup = (e) => e && (e.code === 'ER_DUP_ENTRY' || e.errno === 1062);
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v || null);

// Persisted in-app notifications (inbox) and FCM web push tokens.
function createNotificationsRepository(db) {
  const notes = () => db('notifications');
  return {
    async create(row) {
      const public_id = randomUUID();
      await notes().insert({ public_id, ...row, data: row.data ? JSON.stringify(row.data) : null });
      const n = await notes().where({ public_id }).first();
      return { ...n, data: parse(n.data) };
    },
    findByPublicId: (userId, pid) => notes().where({ user_id: userId, public_id: pid }).first(),
    async listForUser(userId, { limit, beforeId }) {
      const q = notes().where({ user_id: userId }).orderBy('id', 'desc').limit(limit);
      if (beforeId) q.where('id', '<', beforeId);
      return (await q).map((n) => ({ ...n, data: parse(n.data) }));
    },
    unreadCount: async (userId) => Number((await notes().where({ user_id: userId }).whereNull('read_at').count({ n: '*' }).first()).n),
    // Owner-scoped: ids belonging to someone else simply match nothing.
    markRead(userId, publicIds) {
      const q = notes().where({ user_id: userId }).whereNull('read_at');
      if (publicIds) q.whereIn('public_id', publicIds);
      return q.update({ read_at: db.fn.now() });
    },
  };
}

function createPushTokensRepository(db) {
  const tokens = () => db('push_tokens');
  return {
    // A token belongs to one browser; re-registering it under another user moves it.
    async upsert(userId, token) {
      try {
        await tokens().insert({ user_id: userId, token, platform: 'web' });
      } catch (e) {
        if (!isDup(e)) throw e;
        await tokens().where({ token }).update({ user_id: userId, last_seen_at: db.fn.now() });
      }
    },
    listForUser: async (userId) => (await tokens().where({ user_id: userId }).orderBy('id', 'desc').limit(10).select('token')).map((r) => r.token),
    removeForUser: (userId, token) => tokens().where({ user_id: userId, token }).del(),
    removeTokens: (list) => (list.length ? tokens().whereIn('token', list).del() : 0),
  };
}

module.exports = { createNotificationsRepository, createPushTokensRepository };
