'use strict';

function createChatRepository(db) {
  return {
    async insert(row) {
      const [id] = await db('ride_messages').insert(row);
      return db('ride_messages').where({ id }).first();
    },
    listForRide: (rideId, limit = 500) => db('ride_messages').where({ ride_id: rideId }).orderBy('id', 'asc').limit(limit),
  };
}

module.exports = { createChatRepository };
