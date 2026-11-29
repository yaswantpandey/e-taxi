'use strict';

// TOTP replay protection: a code's time-step may be used at most once per admin.
exports.up = (knex) =>
  knex.schema.alterTable('users', (t) => {
    t.bigInteger('totp_last_step').unsigned().nullable().after('totp_enabled');
  });

exports.down = (knex) => knex.schema.alterTable('users', (t) => t.dropColumn('totp_last_step'));
