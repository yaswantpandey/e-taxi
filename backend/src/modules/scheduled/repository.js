'use strict';
const { randomUUID } = require('crypto');

const NUMS = ['pickup_lat', 'pickup_lng', 'drop_lat', 'drop_lng'];
const norm = (r) => {
  if (!r) return r;
  for (const k of NUMS) r[k] = Number(r[k]);
  return r;
};

function createScheduledRepository(db) {
  const sched = () => db('scheduled_rides');
  const withRide = () => db('scheduled_rides as s').leftJoin('rides as r', 'r.id', 's.ride_id').select('s.*', 'r.public_id as ride_public_id');

  return {
    async create(row) {
      const public_id = randomUUID();
      await sched().insert({ public_id, ...row });
      return norm(await withRide().where('s.public_id', public_id).first());
    },
    listForUser: async (userId, limit = 50) => (await withRide().where('s.passenger_id', userId).orderBy('s.pickup_at', 'desc').limit(limit)).map(norm),
    countScheduled: async (userId) => Number((await sched().where({ passenger_id: userId, status: 'SCHEDULED' }).count({ n: '*' }).first()).n),
    findByPublicId: async (pid) => norm(await withRide().where('s.public_id', pid).first()),
    // Owner + status guarded: only a still-pending row of this passenger can be cancelled.
    cancel: async (userId, publicId) => (await sched().where({ passenger_id: userId, public_id: publicId, status: 'SCHEDULED' }).update({ status: 'CANCELLED' })) === 1,

    findDue: async (cutoff, limit = 50) => (await sched().where({ status: 'SCHEDULED' }).where('pickup_at', '<=', cutoff).orderBy('pickup_at', 'asc').limit(limit)).map(norm),
    // Compare-and-set claim, so two dispatcher instances can never book the same row.
    claim: async (id) => (await sched().where({ id, status: 'SCHEDULED' }).update({ status: 'DISPATCHED' })) === 1,
    markDispatched: (id, rideId) => sched().where({ id }).update({ ride_id: rideId }),
    markFailed: (id, reason) => sched().where({ id }).update({ status: 'FAILED', fail_reason: String(reason || 'failed').slice(0, 255) }),
  };
}

module.exports = { createScheduledRepository };
