'use strict';

// Admin moderation/reporting: hideable ratings (averages on passenger/captain_profiles exclude hidden
// rows) and the time a referral code was applied (used to flag fast referral rewards).
exports.up = async (knex) => {
  await knex.schema.alterTable('ratings', (t) => {
    t.boolean('hidden').notNullable().defaultTo(false);
    t.string('hidden_reason', 500).nullable();
    t.bigInteger('hidden_by').unsigned().nullable().references('users.id');
    t.timestamp('hidden_at').nullable();
    t.index(['stars', 'created_at']);
  });
  await knex.schema.alterTable('users', (t) => {
    t.timestamp('referred_at').nullable();
    t.index(['referred_by', 'referred_at']);
  });
};

exports.down = async (knex) => {
  await knex.schema.alterTable('users', (t) => {
    t.dropIndex(['referred_by', 'referred_at']);
    t.dropColumn('referred_at');
  });
  await knex.schema.alterTable('ratings', (t) => {
    t.dropIndex(['stars', 'created_at']);
    t.dropForeign(['hidden_by']);
    t.dropColumn('hidden_at');
    t.dropColumn('hidden_by');
    t.dropColumn('hidden_reason');
    t.dropColumn('hidden');
  });
};
