'use strict';

exports.up = async (knex) => {
  await knex.schema.createTable('ratings', (t) => {
    t.bigIncrements('id').primary();
    t.bigInteger('ride_id').unsigned().notNullable().references('rides.id');
    t.bigInteger('rater_id').unsigned().notNullable().references('users.id');
    t.bigInteger('ratee_id').unsigned().notNullable().references('users.id');
    t.tinyint('stars').unsigned().notNullable();
    t.string('comment', 500).nullable();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.unique(['ride_id', 'rater_id']); // one rating per party per ride
    t.index(['ratee_id', 'created_at']);
  });
  await knex.raw('ALTER TABLE ratings ADD CONSTRAINT chk_rating_stars CHECK (stars BETWEEN 1 AND 5)');
  await knex.raw('ALTER TABLE ratings ADD CONSTRAINT chk_rating_self CHECK (rater_id <> ratee_id)');

  await knex.schema.createTable('disputes', (t) => {
    t.bigIncrements('id').primary();
    t.specificType('public_id', 'CHAR(36)').notNullable().unique();
    t.bigInteger('ride_id').unsigned().notNullable().references('rides.id');
    t.bigInteger('raised_by').unsigned().notNullable().references('users.id');
    t.enum('category', ['FARE', 'BEHAVIOUR', 'SAFETY', 'PAYMENT', 'OTHER']).notNullable();
    t.string('description', 1000).notNullable();
    t.enum('status', ['OPEN', 'IN_REVIEW', 'RESOLVED', 'REJECTED']).notNullable().defaultTo('OPEN');
    t.string('resolution', 1000).nullable();
    t.bigInteger('resolved_by').unsigned().nullable().references('users.id');
    t.timestamp('resolved_at').nullable();
    t.timestamps(true, true);
    t.index(['status', 'created_at']);
    t.index(['ride_id']);
  });

  await knex.schema.createTable('admin_audit_logs', (t) => {
    t.bigIncrements('id').primary();
    t.bigInteger('admin_id').unsigned().notNullable().references('users.id');
    t.string('action', 60).notNullable(); // e.g. CAPTAIN_APPROVE, FARE_CONFIG_UPDATE, REFUND_ISSUE
    t.string('target_type', 40).notNullable();
    t.string('target_id', 64).nullable();
    t.json('before_state').nullable();
    t.json('after_state').nullable();
    t.string('ip', 45).nullable();
    t.string('user_agent', 255).nullable();
    t.specificType('request_id', 'CHAR(36)').nullable();
    t.timestamp('created_at', { precision: 3 }).notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    t.index(['admin_id', 'created_at']);
    t.index(['target_type', 'target_id']);
    t.index(['action', 'created_at']);
  });
  // Append-only: the DB rejects UPDATE/DELETE on the audit log even for the app user.
  await knex.raw(`CREATE TRIGGER trg_audit_no_update BEFORE UPDATE ON admin_audit_logs
    FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'admin_audit_logs is append-only'`);
  await knex.raw(`CREATE TRIGGER trg_audit_no_delete BEFORE DELETE ON admin_audit_logs
    FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'admin_audit_logs is append-only'`);
};

exports.down = async (knex) => {
  await knex.raw('DROP TRIGGER IF EXISTS trg_audit_no_delete');
  await knex.raw('DROP TRIGGER IF EXISTS trg_audit_no_update');
  await knex.schema.dropTableIfExists('admin_audit_logs');
  await knex.schema.dropTableIfExists('disputes');
  await knex.schema.dropTableIfExists('ratings');
};
