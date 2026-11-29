'use strict';

exports.up = async (knex) => {
  await knex.schema.createTable('passenger_profiles', (t) => {
    t.bigInteger('user_id').unsigned().primary().references('users.id').onDelete('CASCADE');
    t.string('phone', 20).nullable();
    t.boolean('phone_verified').notNullable().defaultTo(false);
    t.decimal('rating_avg', 3, 2).notNullable().defaultTo(0);
    t.integer('rating_count').unsigned().notNullable().defaultTo(0);
    t.timestamps(true, true);
  });

  await knex.schema.createTable('captain_profiles', (t) => {
    t.bigInteger('user_id').unsigned().primary().references('users.id').onDelete('CASCADE');
    t.string('phone', 20).nullable();
    t.boolean('phone_verified').notNullable().defaultTo(false);
    t.enum('approval_status', ['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED']).notNullable().defaultTo('PENDING');
    t.string('rejection_reason', 500).nullable();
    t.bigInteger('approved_by').unsigned().nullable().references('users.id');
    t.timestamp('approved_at').nullable();
    t.boolean('is_online').notNullable().defaultTo(false);
    t.timestamp('location_updated_at').nullable();
    t.decimal('rating_avg', 3, 2).notNullable().defaultTo(0);
    t.integer('rating_count').unsigned().notNullable().defaultTo(0);
    t.timestamps(true, true);
    t.index(['approval_status', 'is_online']);
  });
  // Spatial column must be NOT NULL + fixed SRID for MySQL to use the SPATIAL index.
  // Stored with ST_PointFromText('POINT(lng lat)', 4326, 'axis-order=long-lat').
  await knex.raw(
    "ALTER TABLE captain_profiles ADD COLUMN current_location POINT SRID 4326 NOT NULL DEFAULT (ST_SRID(POINT(0,0),4326)) AFTER is_online"
  );
  await knex.raw('ALTER TABLE captain_profiles ADD SPATIAL INDEX sp_captain_location (current_location)');

  await knex.schema.createTable('vehicles', (t) => {
    t.bigIncrements('id').primary();
    t.bigInteger('captain_id').unsigned().notNullable().unique().references('users.id').onDelete('CASCADE');
    t.string('vehicle_number', 15).notNullable().unique(); // normalized uppercase, no spaces
    t.string('model', 80).notNullable();
    t.enum('fuel_type', ['ELECTRIC']).notNullable().defaultTo('ELECTRIC'); // EV-only platform, enforced in schema
    t.enum('ev_type', ['BEV']).notNullable().defaultTo('BEV');
    t.decimal('battery_kwh', 5, 1).nullable();
    t.string('color', 30).nullable();
    t.tinyint('seats').unsigned().notNullable().defaultTo(4);
    t.timestamps(true, true);
  });
  await knex.raw('ALTER TABLE vehicles ADD CONSTRAINT chk_vehicle_battery CHECK (battery_kwh IS NULL OR (battery_kwh > 0 AND battery_kwh < 500))');
  await knex.raw('ALTER TABLE vehicles ADD CONSTRAINT chk_vehicle_seats CHECK (seats BETWEEN 1 AND 8)');

  await knex.schema.createTable('documents', (t) => {
    t.bigIncrements('id').primary();
    t.specificType('public_id', 'CHAR(36)').notNullable().unique();
    t.bigInteger('captain_id').unsigned().notNullable().references('users.id').onDelete('CASCADE');
    t.enum('type', ['DRIVING_LICENSE', 'VEHICLE_RC', 'VEHICLE_PHOTO']).notNullable();
    t.string('storage_key', 120).notNullable().unique(); // random name; original filename never used on disk
    t.string('mime_type', 50).notNullable();
    t.integer('size_bytes').unsigned().notNullable();
    t.specificType('sha256', 'CHAR(64)').notNullable();
    t.enum('status', ['PENDING', 'APPROVED', 'REJECTED', 'SUPERSEDED']).notNullable().defaultTo('PENDING');
    t.string('review_note', 500).nullable();
    t.bigInteger('reviewed_by').unsigned().nullable().references('users.id');
    t.timestamp('reviewed_at').nullable();
    t.timestamps(true, true);
    t.index(['captain_id', 'type', 'status']);
    t.index(['status']);
  });
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('documents');
  await knex.schema.dropTableIfExists('vehicles');
  await knex.schema.dropTableIfExists('captain_profiles');
  await knex.schema.dropTableIfExists('passenger_profiles');
};
