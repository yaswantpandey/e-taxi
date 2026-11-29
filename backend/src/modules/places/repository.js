'use strict';
const { randomUUID } = require('crypto');

const norm = (p) => p && { ...p, lat: Number(p.lat), lng: Number(p.lng) };

function createPlacesRepository(db) {
  const places = () => db('saved_places');
  return {
    listForUser: async (userId) => (await places().where({ user_id: userId }).orderBy('id', 'asc')).map(norm),
    countForUser: async (userId) => Number((await places().where({ user_id: userId }).count({ n: '*' }).first()).n),
    findByLabel: async (userId, label) => norm(await places().where({ user_id: userId, label }).first()),
    async create(row) {
      const public_id = randomUUID();
      await places().insert({ public_id, ...row });
      return norm(await places().where({ public_id }).first());
    },
    async update(id, patch) {
      await places().where({ id }).update(patch);
      return norm(await places().where({ id }).first());
    },
    // Owner-scoped delete: another user's id simply matches nothing.
    remove: async (userId, publicId) => (await places().where({ user_id: userId, public_id: publicId }).del()) === 1,
  };
}

module.exports = { createPlacesRepository };
