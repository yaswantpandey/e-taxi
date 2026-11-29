'use strict';

// Batch 3: persisted notifications + web push tokens, tips, multi-stop rides, captain goals and
// destination filter, user language preference.
const WALLET_REASONS = ['TOPUP', 'RIDE_PAYMENT', 'REFUND', 'CANCELLATION_FEE', 'ADJUSTMENT', 'REFERRAL'];
const enumSql = (vals) => vals.map((v) => `'${v}'`).join(',');

exports.up = async (knex) => {
  await knex.schema.createTable('notifications', (t) => {
    t.bigIncrements('id').primary();
    t.specificType('public_id', 'CHAR(36)').notNullable().unique();
    t.bigInteger('user_id').unsigned().notNullable().references('users.id').onDelete('CASCADE');
    t.string('type', 40).notNullable();
    t.string('title', 120).notNullable();
    t.string('body', 300).notNullable();
    t.json('data').nullable();
    t.timestamp('read_at').nullable();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.index(['user_id', 'created_at']);
  });

  await knex.schema.createTable('push_tokens', (t) => {
    t.bigIncrements('id').primary();
    t.bigInteger('user_id').unsigned().notNullable().references('users.id').onDelete('CASCADE');
    t.string('token', 500).notNullable().unique();
    t.enum('platform', ['web']).notNullable().defaultTo('web');
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.timestamp('last_seen_at').notNullable().defaultTo(knex.fn.now());
    t.index(['user_id']);
  });

  await knex.schema.createTable('tips', (t) => {
    t.bigIncrements('id').primary();
    t.specificType('public_id', 'CHAR(36)').notNullable().unique();
    t.bigInteger('ride_id').unsigned().notNullable().unique().references('rides.id'); // one tip per ride
    t.bigInteger('passenger_id').unsigned().notNullable().references('users.id');
    t.bigInteger('captain_id').unsigned().notNullable().references('users.id');
    t.integer('amount_paise').unsigned().notNullable();
    t.enum('method', ['WALLET']).notNullable().defaultTo('WALLET');
    t.enum('status', ['PAID']).notNullable().defaultTo('PAID');
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.index(['captain_id', 'created_at']);
  });
  await knex.raw('ALTER TABLE tips ADD CONSTRAINT chk_tip_amount CHECK (amount_paise > 0)');
  await knex.raw(`ALTER TABLE wallet_transactions MODIFY reason ENUM(${enumSql([...WALLET_REASONS, 'TIP'])}) NOT NULL`);

  await knex.schema.alterTable('rides', (t) => {
    t.json('stops').nullable(); // [{lat,lng,address,reachedAt}] (max 2)
    t.integer('current_stop_index').unsigned().notNullable().defaultTo(0);
  });
  await knex.schema.alterTable('scheduled_rides', (t) => {
    t.json('stops').nullable(); // [{lat,lng,address}]
  });

  await knex.schema.createTable('captain_preferences', (t) => {
    t.bigInteger('captain_id').unsigned().primary().references('users.id').onDelete('CASCADE');
    t.integer('daily_goal_paise').unsigned().nullable();
    t.decimal('dest_lat', 9, 6).nullable();
    t.decimal('dest_lng', 9, 6).nullable();
    t.string('dest_address', 300).nullable();
    t.integer('dest_radius_m').unsigned().nullable();
    t.boolean('dest_active').notNullable().defaultTo(false);
    t.date('dest_uses_date').nullable(); // IST date the counter refers to
    t.integer('dest_uses_count').unsigned().notNullable().defaultTo(0);
    t.timestamps(true, true);
  });

  await knex.schema.alterTable('users', (t) => {
    t.enum('lang', ['en', 'hi']).notNullable().defaultTo('en');
  });
};

exports.down = async (knex) => {
  await knex.schema.alterTable('users', (t) => {
    t.dropColumn('lang');
  });
  await knex.schema.dropTableIfExists('captain_preferences');
  await knex.schema.alterTable('scheduled_rides', (t) => {
    t.dropColumn('stops');
  });
  await knex.schema.alterTable('rides', (t) => {
    t.dropColumn('current_stop_index');
    t.dropColumn('stops');
  });
  await knex('wallet_transactions').where({ reason: 'TIP' }).del();
  await knex.raw(`ALTER TABLE wallet_transactions MODIFY reason ENUM(${enumSql(WALLET_REASONS)}) NOT NULL`);
  await knex.schema.dropTableIfExists('tips');
  await knex.schema.dropTableIfExists('push_tokens');
  await knex.schema.dropTableIfExists('notifications');
};
