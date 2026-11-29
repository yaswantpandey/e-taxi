'use strict';

const RIDE_STATUSES = ['SEARCHING', 'ACCEPTED', 'ARRIVED', 'STARTED', 'COMPLETED', 'CANCELLED', 'NO_CAPTAIN'];

exports.up = async (knex) => {
  // Versioned, append-only fare config. All money in integer paise. No surge column exists by design.
  await knex.schema.createTable('fare_config', (t) => {
    t.increments('id').primary();
    t.integer('base_fare_paise').unsigned().notNullable();
    t.integer('per_km_paise').unsigned().notNullable();
    t.integer('per_min_paise').unsigned().notNullable();
    t.integer('min_fare_paise').unsigned().notNullable();
    t.integer('cancellation_fee_paise').unsigned().notNullable().defaultTo(0);
    t.integer('free_cancel_window_sec').unsigned().notNullable().defaultTo(120);
    t.specificType('currency', 'CHAR(3)').notNullable().defaultTo('INR');
    t.boolean('is_active').notNullable().defaultTo(false);
    t.bigInteger('created_by').unsigned().nullable().references('users.id');
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
  });
  // At most one active row: generated column is 1 when active, NULL otherwise (NULLs don't collide in UNIQUE).
  await knex.raw('ALTER TABLE fare_config ADD COLUMN active_flag TINYINT AS (IF(is_active, 1, NULL)) STORED, ADD UNIQUE KEY uq_fare_one_active (active_flag)');
  await knex.raw('ALTER TABLE fare_config ADD CONSTRAINT chk_fare_sane CHECK (min_fare_paise > 0 AND per_km_paise <= 100000 AND per_min_paise <= 100000 AND base_fare_paise <= 1000000)');

  await knex.schema.createTable('rides', (t) => {
    t.bigIncrements('id').primary();
    t.specificType('public_id', 'CHAR(36)').notNullable().unique();
    t.bigInteger('passenger_id').unsigned().notNullable().references('users.id');
    t.bigInteger('captain_id').unsigned().nullable().references('users.id');
    t.bigInteger('vehicle_id').unsigned().nullable().references('vehicles.id');
    t.enum('status', RIDE_STATUSES).notNullable().defaultTo('SEARCHING');
    t.integer('version').unsigned().notNullable().defaultTo(0); // optimistic concurrency for state transitions

    t.decimal('pickup_lat', 9, 6).notNullable();
    t.decimal('pickup_lng', 9, 6).notNullable();
    t.string('pickup_address', 300).nullable();
    t.decimal('drop_lat', 9, 6).notNullable();
    t.decimal('drop_lng', 9, 6).notNullable();
    t.string('drop_address', 300).nullable();

    t.integer('fare_config_id').unsigned().notNullable().references('fare_config.id'); // pins rates at booking time
    t.integer('est_distance_m').unsigned().notNullable();
    t.integer('est_duration_s').unsigned().notNullable();
    t.integer('est_fare_paise').unsigned().notNullable();
    t.text('route_polyline').nullable();
    t.integer('final_distance_m').unsigned().nullable();
    t.integer('final_duration_s').unsigned().nullable();
    t.integer('final_fare_paise').unsigned().nullable();
    t.json('fare_breakdown').nullable();

    t.enum('payment_method', ['CASH', 'UPI', 'WALLET']).notNullable();
    t.enum('payment_status', ['PENDING', 'PAID', 'FAILED', 'REFUNDED']).notNullable().defaultTo('PENDING');

    t.specificType('otp_hash', 'CHAR(64)').nullable(); // HMAC of 4-digit OTP
    t.tinyint('otp_attempts').unsigned().notNullable().defaultTo(0);

    t.enum('cancelled_by', ['PASSENGER', 'CAPTAIN', 'ADMIN', 'SYSTEM']).nullable();
    t.string('cancel_reason', 255).nullable();
    t.integer('cancellation_fee_paise').unsigned().notNullable().defaultTo(0);

    t.timestamp('requested_at').notNullable().defaultTo(knex.fn.now());
    t.timestamp('accepted_at').nullable();
    t.timestamp('arrived_at').nullable();
    t.timestamp('started_at').nullable();
    t.timestamp('completed_at').nullable();
    t.timestamp('cancelled_at').nullable();
    t.timestamps(true, true);

    t.index(['passenger_id', 'created_at']);
    t.index(['captain_id', 'created_at']);
    t.index(['status', 'created_at']);
  });
  // DB-level guarantee: one in-flight ride per passenger and per captain (race-proof).
  await knex.raw(`ALTER TABLE rides
    ADD COLUMN active_passenger_id BIGINT UNSIGNED AS (IF(status IN ('SEARCHING','ACCEPTED','ARRIVED','STARTED'), passenger_id, NULL)) STORED,
    ADD COLUMN active_captain_id BIGINT UNSIGNED AS (IF(status IN ('ACCEPTED','ARRIVED','STARTED'), captain_id, NULL)) STORED,
    ADD UNIQUE KEY uq_rides_active_passenger (active_passenger_id),
    ADD UNIQUE KEY uq_rides_active_captain (active_captain_id)`);
  await knex.raw(`ALTER TABLE rides ADD CONSTRAINT chk_ride_coords CHECK (
    pickup_lat BETWEEN -90 AND 90 AND drop_lat BETWEEN -90 AND 90 AND
    pickup_lng BETWEEN -180 AND 180 AND drop_lng BETWEEN -180 AND 180)`);
  await knex.raw("ALTER TABLE rides ADD CONSTRAINT chk_ride_captain CHECK (status IN ('SEARCHING','NO_CAPTAIN','CANCELLED') OR captain_id IS NOT NULL)");
  await knex.raw('ALTER TABLE rides ADD CONSTRAINT chk_ride_otp_attempts CHECK (otp_attempts <= 10)');

  await knex.schema.createTable('ride_offers', (t) => {
    t.bigIncrements('id').primary();
    t.bigInteger('ride_id').unsigned().notNullable().references('rides.id').onDelete('CASCADE');
    t.bigInteger('captain_id').unsigned().notNullable().references('users.id');
    t.enum('status', ['OFFERED', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED']).notNullable().defaultTo('OFFERED');
    t.integer('distance_to_pickup_m').unsigned().nullable();
    t.timestamp('offered_at').notNullable().defaultTo(knex.fn.now());
    t.timestamp('expires_at').notNullable();
    t.timestamp('responded_at').nullable();
    t.unique(['ride_id', 'captain_id']); // never re-offer same ride to same captain
    t.index(['captain_id', 'status']);
  });

  await knex.schema.createTable('ride_locations', (t) => {
    t.bigIncrements('id').primary();
    t.bigInteger('ride_id').unsigned().notNullable().references('rides.id').onDelete('CASCADE');
    t.bigInteger('captain_id').unsigned().notNullable().references('users.id');
    t.decimal('lat', 9, 6).notNullable();
    t.decimal('lng', 9, 6).notNullable();
    t.decimal('speed_kmh', 6, 2).nullable();
    t.smallint('heading').unsigned().nullable();
    t.timestamp('recorded_at', { precision: 3 }).notNullable();
    t.index(['ride_id', 'recorded_at']);
  });
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('ride_locations');
  await knex.schema.dropTableIfExists('ride_offers');
  await knex.schema.dropTableIfExists('rides');
  await knex.schema.dropTableIfExists('fare_config');
};

exports.RIDE_STATUSES = RIDE_STATUSES;
