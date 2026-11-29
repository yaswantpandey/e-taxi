'use strict';

exports.up = async (knex) => {
  await knex.schema.createTable('wallets', (t) => {
    t.bigIncrements('id').primary();
    t.bigInteger('user_id').unsigned().notNullable().unique().references('users.id').onDelete('CASCADE');
    t.bigInteger('balance_paise').notNullable().defaultTo(0);
    t.specificType('currency', 'CHAR(3)').notNullable().defaultTo('INR');
    t.timestamps(true, true);
  });
  // Last line of defence against double-spend: balance can never go negative.
  await knex.raw('ALTER TABLE wallets ADD CONSTRAINT chk_wallet_nonneg CHECK (balance_paise >= 0)');

  await knex.schema.createTable('payments', (t) => {
    t.bigIncrements('id').primary();
    t.specificType('public_id', 'CHAR(36)').notNullable().unique();
    t.bigInteger('user_id').unsigned().notNullable().references('users.id');
    t.bigInteger('ride_id').unsigned().nullable().references('rides.id');
    t.enum('purpose', ['RIDE', 'WALLET_TOPUP', 'CANCELLATION_FEE']).notNullable();
    t.enum('method', ['CASH', 'UPI', 'WALLET']).notNullable();
    t.enum('provider', ['CASH', 'WALLET', 'RAZORPAY']).notNullable();
    t.integer('amount_paise').unsigned().notNullable();
    t.specificType('currency', 'CHAR(3)').notNullable().defaultTo('INR');
    t.enum('status', ['CREATED', 'PENDING', 'CAPTURED', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED']).notNullable().defaultTo('CREATED');
    t.string('provider_order_id', 64).nullable().unique();
    t.string('provider_payment_id', 64).nullable().unique();
    t.integer('refunded_paise').unsigned().notNullable().defaultTo(0);
    t.string('idempotency_key', 64).notNullable();
    t.string('failure_reason', 255).nullable();
    t.timestamps(true, true);
    t.unique(['user_id', 'idempotency_key']);
    t.index(['ride_id']);
    t.index(['status', 'created_at']);
  });
  await knex.raw('ALTER TABLE payments ADD CONSTRAINT chk_payment_amount CHECK (amount_paise > 0 AND refunded_paise <= amount_paise)');

  await knex.schema.createTable('wallet_transactions', (t) => {
    t.bigIncrements('id').primary();
    t.bigInteger('wallet_id').unsigned().notNullable().references('wallets.id');
    t.enum('direction', ['CREDIT', 'DEBIT']).notNullable();
    t.integer('amount_paise').unsigned().notNullable();
    t.bigInteger('balance_after_paise').notNullable();
    t.enum('reason', ['TOPUP', 'RIDE_PAYMENT', 'REFUND', 'CANCELLATION_FEE', 'ADJUSTMENT']).notNullable();
    t.string('reference_type', 30).notNullable();
    t.string('reference_id', 64).notNullable();
    t.bigInteger('created_by').unsigned().nullable().references('users.id');
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    // Same business event can never hit a wallet twice (idempotent ledger).
    t.unique(['wallet_id', 'reason', 'reference_type', 'reference_id'], { indexName: 'uq_wallet_txn_ref' });
    t.index(['wallet_id', 'created_at']);
  });
  await knex.raw('ALTER TABLE wallet_transactions ADD CONSTRAINT chk_wtx_amount CHECK (amount_paise > 0 AND balance_after_paise >= 0)');

  // Replay protection for provider webhooks.
  await knex.schema.createTable('payment_webhook_events', (t) => {
    t.bigIncrements('id').primary();
    t.string('provider', 20).notNullable();
    t.string('event_id', 100).notNullable();
    t.string('event_type', 60).notNullable();
    t.timestamp('received_at').notNullable().defaultTo(knex.fn.now());
    t.timestamp('processed_at').nullable();
    t.unique(['provider', 'event_id']);
  });
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('payment_webhook_events');
  await knex.schema.dropTableIfExists('wallet_transactions');
  await knex.schema.dropTableIfExists('payments');
  await knex.schema.dropTableIfExists('wallets');
};
