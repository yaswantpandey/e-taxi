'use strict';
const { randomUUID } = require('crypto');

// In-memory implementation of the auth repository contract, for DB-free tests.
function createMemoryRepo() {
  const users = [];
  const tokens = [];
  let seq = 1;
  const clone = (o) => (o ? { ...o } : undefined);

  return {
    _users: users,
    _tokens: tokens,
    findUserByGoogleSub: async (sub) => clone(users.find((u) => u.google_sub === sub)),
    findUserByEmail: async (email) => clone(users.find((u) => u.email === email)),
    findUserByPublicId: async (pid) => clone(users.find((u) => u.public_id === pid)),
    findUserById: async (id) => clone(users.find((u) => u.id === id)),
    async createUserWithProfile({ googleSub, email, name, avatarUrl, role }) {
      const u = { id: seq++, public_id: randomUUID(), google_sub: googleSub, email, email_verified: true, name, avatar_url: avatarUrl, role, status: 'ACTIVE', totp_enabled: false, totp_secret_enc: null, totp_last_step: null };
      users.push(u);
      return clone(u);
    },
    async createAdmin({ email, name }) {
      const u = { id: seq++, public_id: randomUUID(), google_sub: null, email, name, role: 'ADMIN', status: 'ACTIVE', totp_enabled: false, totp_secret_enc: null, totp_last_step: null };
      users.push(u);
      return clone(u);
    },
    async bindGoogleSub(id, sub) {
      const u = users.find((x) => x.id === id);
      if (!u || u.google_sub) return false;
      u.google_sub = sub;
      return true;
    },
    touchLogin: async () => {},
    async setLang(id, lang) { users.find((x) => x.id === id).lang = lang; },
    async setTotpSecret(id, enc) {
      const u = users.find((x) => x.id === id);
      if (!u.totp_enabled) u.totp_secret_enc = enc;
    },
    async enableTotp(id) {
      users.find((x) => x.id === id).totp_enabled = true;
    },
    async consumeTotpStep(id, step) {
      const u = users.find((x) => x.id === id);
      if (u.totp_last_step !== null && u.totp_last_step >= step) return false;
      u.totp_last_step = step;
      return true;
    },
    async insertRefreshToken(row) {
      tokens.push({ id: seq++, revoked_at: null, ...row });
    },
    async rotateRefreshToken(hash, build) {
      const row = tokens.find((t) => t.token_hash === hash);
      if (!row) return { status: 'NOT_FOUND' };
      if (row.revoked_at) return { status: 'REUSED', row: clone(row) };
      if (row.expires_at <= new Date()) return { status: 'EXPIRED', row: clone(row) };
      const newRow = build(clone(row));
      if (!newRow) return { status: 'ROLE_MISMATCH', row: clone(row) };
      const id = seq++;
      tokens.push({ id, revoked_at: null, ...newRow });
      Object.assign(row, { revoked_at: new Date(), revoke_reason: 'ROTATED', replaced_by_id: id });
      return { status: 'OK', row: clone(row), newRow };
    },
    async revokeFamily(fid, reason) {
      tokens.filter((t) => t.family_id === fid && !t.revoked_at).forEach((t) => Object.assign(t, { revoked_at: new Date(), revoke_reason: reason }));
    },
    async revokeByHash(hash, reason) {
      const t = tokens.find((x) => x.token_hash === hash && !x.revoked_at);
      if (t) Object.assign(t, { revoked_at: new Date(), revoke_reason: reason });
    },
    async revokeAllForUser(uid, reason) {
      tokens.filter((t) => t.user_id === uid && !t.revoked_at).forEach((t) => Object.assign(t, { revoked_at: new Date(), revoke_reason: reason }));
    },
  };
}

// Fake Google verifier: idToken "fake.<sub>.<email>" (JWT-shaped so it passes schema validation).
function createFakeGoogle() {
  return async (idToken) => {
    const [, subB64, emailB64] = idToken.split('.');
    const sub = Buffer.from(subB64, 'base64url').toString();
    const email = Buffer.from(emailB64, 'base64url').toString();
    if (sub === 'bad') {
      const { AppError } = require('../../src/lib/response');
      throw new AppError(401, 'INVALID_GOOGLE_TOKEN', 'Google sign-in could not be verified');
    }
    return { sub, email, name: email.split('@')[0], picture: null };
  };
}
const fakeIdToken = (sub, email) =>
  `fakeheader.${Buffer.from(sub).toString('base64url')}.${Buffer.from(email).toString('base64url')}`;

module.exports = { createMemoryRepo, createFakeGoogle, fakeIdToken };
