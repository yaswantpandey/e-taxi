'use strict';

// Refund ledger: every refund (to wallet or back to the original UPI source) is one row,
// idempotent per (payment, idempotency key). payments.refunded_paise is the running total,
// guarded by CHECK (refunded_paise <= amount_paise).
exports.up = async (knex) => {
  await knex.schema.createTable('payment_refunds', (t) => {
    t.bigIncrements('id').primary();
    t.specificType('public_id', 'CHAR(36)').notNullable().unique();
    t.bigInteger('payment_id').unsigned().notNullable().references('payments.id');
    t.integer('amount_paise').unsigned().notNullable();
    t.enum('destination', ['WALLET', 'SOURCE']).notNullable();
    t.string('provider_refund_id', 64).nullable().unique();
    t.string('idempotency_key', 64).notNullable();
    t.string('reason', 255).notNullable();
    t.bigInteger('dispute_id').unsigned().nullable().references('disputes.id');
    t.bigInteger('created_by').unsigned().notNullable().references('users.id');
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.unique(['payment_id', 'idempotency_key']);
    t.index(['payment_id']);
  });
  await knex.raw('ALTER TABLE payment_refunds ADD CONSTRAINT chk_refund_amount CHECK (amount_paise > 0)');
  // Helpful indexes for admin lists and history/earnings queries.
  await knex.schema.alterTable('rides', (t) => {
    t.index(['captain_id', 'status', 'completed_at'], 'idx_rides_captain_earnings');
  });
  await knex.schema.alterTable('users', (t) => {
    t.index(['created_at'], 'idx_users_created');
  });
};

exports.down = async (knex) => {
  await knex.schema.alterTable('users', (t) => t.dropIndex(['created_at'], 'idx_users_created'));
  await knex.schema.alterTable('rides', (t) => t.dropIndex(['captain_id', 'status', 'completed_at'], 'idx_rides_captain_earnings'));
  await knex.schema.dropTableIfExists('payment_refunds');
};
