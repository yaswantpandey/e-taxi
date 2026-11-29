'use strict';
const { randomUUID } = require('crypto');

// The ONLY way the first admin is created. google_sub is bound on first Google login
// (email must match & be Google-verified); TOTP enrollment is forced on that first login.
exports.seed = async (knex) => {
  const email = (process.env.SEED_ADMIN_EMAIL || '').trim().toLowerCase();
  if (!email) {
    console.warn('[seed] SEED_ADMIN_EMAIL not set - skipping admin seed');
    return;
  }
  const existing = await knex('users').where({ email }).first();
  if (existing) {
    if (existing.role !== 'ADMIN') {
      throw new Error(`[seed] ${email} already exists with role ${existing.role}; refusing to change role`);
    }
    return;
  }
  await knex('users').insert({
    public_id: randomUUID(),
    email,
    email_verified: false,
    name: process.env.SEED_ADMIN_NAME || 'Admin',
    role: 'ADMIN',
    status: 'ACTIVE',
  });
  console.log(`[seed] admin created for ${email}`);
};
