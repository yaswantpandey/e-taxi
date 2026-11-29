'use strict';

// Rider features: saved places, scheduled rides, SOS, trip sharing, promo codes, referrals, in-ride chat.
// Ratings already live in `ratings` + passenger/captain_profiles.rating_avg (migration 000005), so no
// second ratings table is created here.
const WALLET_REASONS = ['TOPUP', 'RIDE_PAYMENT', 'REFUND', 'CANCELLATION_FEE', 'ADJUSTMENT'];
const enumSql = (vals) => vals.map((v) => `'${v}'`).join(',');

exports.up = async (knex) => {
  await knex.schema.createTable('saved_places', (t) => {
    t.bigIncrements('id').primary();
    t.specificType('public_id', 'CHAR(36)').notNullable().unique();
    t.bigInteger('user_id').unsigned().notNullable().references('users.id').onDelete('CASCADE');
    t.enum('label', ['HOME', 'WORK', 'CUSTOM']).notNullable();
    t.string('name', 60).notNullable();
    t.decimal('lat', 9, 6).notNullable();
    t.decimal('lng', 9, 6).notNullable();
    t.string('address', 300).nullable();
    t.timestamps(true, true);
    t.index(['user_id']);
  });
  // At most one HOME and one WORK per user (CUSTOM maps to NULL, which never collides).
  await knex.raw("ALTER TABLE saved_places ADD COLUMN fixed_label VARCHAR(8) AS (IF(label IN ('HOME','WORK'), label, NULL)) STORED, ADD UNIQUE KEY uq_saved_fixed_label (user_id, fixed_label)");

  await knex.schema.createTable('promo_codes', (t) => {
    t.bigIncrements('id').primary();
    t.specificType('public_id', 'CHAR(36)').notNullable().unique();
    t.string('code', 20).notNullable().unique(); // stored uppercase
    t.enum('type', ['PERCENT', 'FLAT']).notNullable();
    t.integer('value').unsigned().notNullable(); // percent (1-100) or paise
    t.integer('max_discount_paise').unsigned().nullable();
    t.integer('min_fare_paise').unsigned().notNullable().defaultTo(0);
    t.timestamp('valid_from').nullable();
    t.timestamp('valid_to').nullable();
    t.integer('max_redemptions').unsigned().nullable();
    t.integer('per_user_limit').unsigned().notNullable().defaultTo(1);
    t.boolean('active').notNullable().defaultTo(true);
    t.bigInteger('created_by').unsigned().notNullable().references('users.id');
    t.timestamps(true, true);
  });
  await knex.raw("ALTER TABLE promo_codes ADD CONSTRAINT chk_promo_value CHECK (value > 0 AND (type <> 'PERCENT' OR value <= 100))");

  await knex.schema.alterTable('rides', (t) => {
    t.bigInteger('promo_id').unsigned().nullable().references('promo_codes.id');
    t.integer('discount_paise').unsigned().notNullable().defaultTo(0);
  });

  await knex.schema.createTable('promo_redemptions', (t) => {
    t.bigIncrements('id').primary();
    t.bigInteger('promo_id').unsigned().notNullable().references('promo_codes.id');
    t.bigInteger('user_id').unsigned().notNullable().references('users.id');
    t.bigInteger('ride_id').unsigned().notNullable().unique().references('rides.id'); // one discount per ride
    t.integer('discount_paise').unsigned().notNullable();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.index(['promo_id', 'user_id']);
  });

  await knex.schema.createTable('scheduled_rides', (t) => {
    t.bigIncrements('id').primary();
    t.specificType('public_id', 'CHAR(36)').notNullable().unique();
    t.bigInteger('passenger_id').unsigned().notNullable().references('users.id');
    t.decimal('pickup_lat', 9, 6).notNullable();
    t.decimal('pickup_lng', 9, 6).notNullable();
    t.string('pickup_address', 300).nullable();
    t.decimal('drop_lat', 9, 6).notNullable();
    t.decimal('drop_lng', 9, 6).notNullable();
    t.string('drop_address', 300).nullable();
    t.enum('payment_method', ['CASH', 'UPI', 'WALLET']).notNullable();
    t.string('promo_code', 20).nullable();
    t.timestamp('pickup_at').notNullable();
    t.enum('status', ['SCHEDULED', 'DISPATCHED', 'CANCELLED', 'FAILED']).notNullable().defaultTo('SCHEDULED');
    t.bigInteger('ride_id').unsigned().nullable().references('rides.id');
    t.string('fail_reason', 255).nullable();
    t.timestamps(true, true);
    t.index(['status', 'pickup_at']);
    t.index(['passenger_id', 'status']);
  });

  await knex.schema.createTable('sos_alerts', (t) => {
    t.bigIncrements('id').primary();
    t.specificType('public_id', 'CHAR(36)').notNullable().unique();
    t.bigInteger('ride_id').unsigned().notNullable().references('rides.id');
    t.bigInteger('user_id').unsigned().notNullable().references('users.id');
    t.enum('role', ['PASSENGER', 'CAPTAIN']).notNullable();
    t.decimal('lat', 9, 6).nullable();
    t.decimal('lng', 9, 6).nullable();
    t.enum('status', ['OPEN', 'RESOLVED']).notNullable().defaultTo('OPEN');
    t.bigInteger('resolved_by').unsigned().nullable().references('users.id');
    t.timestamp('resolved_at').nullable();
    t.string('note', 500).nullable();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.index(['status', 'created_at']);
    t.index(['ride_id']);
  });

  await knex.schema.createTable('ride_shares', (t) => {
    t.bigIncrements('id').primary();
    t.bigInteger('ride_id').unsigned().notNullable().references('rides.id').onDelete('CASCADE');
    t.specificType('token_hash', 'CHAR(64)').notNullable().unique(); // SHA-256; raw token never stored
    t.timestamp('expires_at').nullable();
    t.timestamp('revoked_at').nullable();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.index(['ride_id']);
  });

  await knex.schema.alterTable('users', (t) => {
    t.specificType('referral_code', 'CHAR(8)').nullable().unique();
    t.bigInteger('referred_by').unsigned().nullable().references('users.id');
  });
  await knex.schema.createTable('referral_rewards', (t) => {
    t.bigIncrements('id').primary();
    t.bigInteger('referrer_id').unsigned().notNullable().references('users.id');
    t.bigInteger('referee_id').unsigned().notNullable().unique().references('users.id'); // rewarded once
    t.bigInteger('ride_id').unsigned().notNullable().references('rides.id');
    t.integer('amount_paise').unsigned().notNullable(); // credited to each party
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.index(['referrer_id']);
  });
  await knex.raw(`ALTER TABLE wallet_transactions MODIFY reason ENUM(${enumSql([...WALLET_REASONS, 'REFERRAL'])}) NOT NULL`);

  await knex.schema.createTable('ride_messages', (t) => {
    t.bigIncrements('id').primary();
    t.bigInteger('ride_id').unsigned().notNullable().references('rides.id').onDelete('CASCADE');
    t.bigInteger('sender_id').unsigned().notNullable().references('users.id');
    t.enum('sender_role', ['PASSENGER', 'CAPTAIN']).notNullable();
    t.string('body', 500).notNullable();
    t.timestamp('created_at', { precision: 3 }).notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    t.index(['ride_id']);
  });
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('ride_messages');
  await knex('wallet_transactions').where({ reason: 'REFERRAL' }).del();
  await knex.raw(`ALTER TABLE wallet_transactions MODIFY reason ENUM(${enumSql(WALLET_REASONS)}) NOT NULL`);
  await knex.schema.dropTableIfExists('referral_rewards');
  await knex.schema.alterTable('users', (t) => {
    t.dropForeign(['referred_by']);
    t.dropUnique(['referral_code']);
    t.dropColumn('referred_by');
    t.dropColumn('referral_code');
  });
  await knex.schema.dropTableIfExists('ride_shares');
  await knex.schema.dropTableIfExists('sos_alerts');
  await knex.schema.dropTableIfExists('scheduled_rides');
  await knex.schema.dropTableIfExists('promo_redemptions');
  await knex.schema.alterTable('rides', (t) => {
    t.dropForeign(['promo_id']);
    t.dropColumn('promo_id');
    t.dropColumn('discount_paise');
  });
  await knex.schema.dropTableIfExists('promo_codes');
  await knex.schema.dropTableIfExists('saved_places');
};
