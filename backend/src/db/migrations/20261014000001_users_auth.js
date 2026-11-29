'use strict';

exports.up = async (knex) => {
  await knex.schema.createTable('users', (t) => {
    t.bigIncrements('id').primary();
    t.specificType('public_id', 'CHAR(36)').notNullable().unique(); // UUID exposed in APIs (no enumerable ids)
    t.string('google_sub', 255).nullable().unique(); // null only for seeded admin until first Google login
    t.string('email', 320).notNullable().unique();
    t.boolean('email_verified').notNullable().defaultTo(false);
    t.string('name', 120).notNullable();
    t.string('avatar_url', 500).nullable();
    // ONE role per account: a Google identity can never silently be both passenger and captain.
    t.enum('role', ['PASSENGER', 'CAPTAIN', 'ADMIN']).notNullable();
    t.enum('status', ['ACTIVE', 'BLOCKED']).notNullable().defaultTo('ACTIVE');
    t.string('blocked_reason', 255).nullable();
    t.specificType('totp_secret_enc', 'VARBINARY(255)').nullable(); // AES-256-GCM ciphertext
    t.boolean('totp_enabled').notNullable().defaultTo(false);
    t.timestamp('last_login_at').nullable();
    t.timestamps(true, true);
    t.index(['role', 'status']);
  });

  await knex.schema.createTable('refresh_tokens', (t) => {
    t.bigIncrements('id').primary();
    t.bigInteger('user_id').unsigned().notNullable().references('users.id').onDelete('CASCADE');
    t.specificType('token_hash', 'CHAR(64)').notNullable().unique(); // SHA-256; raw token never stored
    t.specificType('family_id', 'CHAR(36)').notNullable(); // rotation chain; reuse => revoke family
    t.enum('role', ['PASSENGER', 'CAPTAIN', 'ADMIN']).notNullable();
    t.enum('client', ['WEB', 'MOBILE']).notNullable();
    t.timestamp('expires_at').notNullable();
    t.timestamp('revoked_at').nullable();
    t.string('revoke_reason', 50).nullable();
    t.bigInteger('replaced_by_id').unsigned().nullable();
    t.string('created_ip', 45).nullable();
    t.string('user_agent', 255).nullable();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.index(['user_id']);
    t.index(['family_id']);
    t.index(['expires_at']);
  });
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('refresh_tokens');
  await knex.schema.dropTableIfExists('users');
};
