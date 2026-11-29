'use strict';
const { randomUUID } = require('crypto');

// All queries are parameterized via Knex bindings.
function createAuthRepository(db) {
  const users = () => db('users');

  return {
    findUserByGoogleSub: (sub) => users().where({ google_sub: sub }).first(),
    findUserByEmail: (email) => users().where({ email }).first(),
    findUserByPublicId: (publicId) => users().where({ public_id: publicId }).first(),
    findUserById: (id) => users().where({ id }).first(),
    setLang: (id, lang) => users().where({ id }).update({ lang }),

    async createUserWithProfile({ googleSub, email, name, avatarUrl, role }) {
      return db.transaction(async (trx) => {
        const publicId = randomUUID();
        const [id] = await trx('users').insert({
          public_id: publicId, google_sub: googleSub, email, email_verified: true, name, avatar_url: avatarUrl, role,
        });
        if (role === 'PASSENGER') await trx('passenger_profiles').insert({ user_id: id });
        if (role === 'CAPTAIN') await trx('captain_profiles').insert({ user_id: id });
        if (role !== 'ADMIN') await trx('wallets').insert({ user_id: id });
        return trx('users').where({ id }).first();
      });
    },

    async createAdmin({ email, name }) {
      const publicId = randomUUID();
      const [id] = await users().insert({ public_id: publicId, email, name, role: 'ADMIN', email_verified: false });
      return users().where({ id }).first();
    },

    // Binds a seeded admin to its Google identity only if not already bound.
    async bindGoogleSub(userId, sub) {
      const n = await users().where({ id: userId }).whereNull('google_sub').update({ google_sub: sub, email_verified: true });
      return n === 1;
    },

    touchLogin: (userId) => users().where({ id: userId }).update({ last_login_at: db.fn.now() }),
    setTotpSecret: (userId, enc) => users().where({ id: userId, totp_enabled: false }).update({ totp_secret_enc: enc }),
    enableTotp: (userId) => users().where({ id: userId }).update({ totp_enabled: true }),

    // Atomic: succeeds only if this time-step is newer than the last accepted one.
    async consumeTotpStep(userId, step) {
      const n = await users()
        .where({ id: userId })
        .andWhere((q) => q.whereNull('totp_last_step').orWhere('totp_last_step', '<', step))
        .update({ totp_last_step: step });
      return n === 1;
    },

    insertRefreshToken: (row) => db('refresh_tokens').insert(row),

    // Locks the presented token row so two concurrent refreshes cannot both rotate it.
    async rotateRefreshToken(tokenHash, buildNewRow) {
      return db.transaction(async (trx) => {
        const row = await trx('refresh_tokens').where({ token_hash: tokenHash }).forUpdate().first();
        if (!row) return { status: 'NOT_FOUND' };
        if (row.revoked_at) return { status: 'REUSED', row };
        if (new Date(row.expires_at) <= new Date()) return { status: 'EXPIRED', row };
        const newRow = buildNewRow(row);
        if (!newRow) return { status: 'ROLE_MISMATCH', row };
        const [newId] = await trx('refresh_tokens').insert(newRow);
        await trx('refresh_tokens').where({ id: row.id }).update({ revoked_at: trx.fn.now(), revoke_reason: 'ROTATED', replaced_by_id: newId });
        return { status: 'OK', row, newRow };
      });
    },

    revokeFamily: (familyId, reason) =>
      db('refresh_tokens').where({ family_id: familyId }).whereNull('revoked_at').update({ revoked_at: db.fn.now(), revoke_reason: reason }),
    revokeByHash: (tokenHash, reason) =>
      db('refresh_tokens').where({ token_hash: tokenHash }).whereNull('revoked_at').update({ revoked_at: db.fn.now(), revoke_reason: reason }),
    revokeAllForUser: (userId, reason) =>
      db('refresh_tokens').where({ user_id: userId }).whereNull('revoked_at').update({ revoked_at: db.fn.now(), revoke_reason: reason }),
  };
}

module.exports = { createAuthRepository };
