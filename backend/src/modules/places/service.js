'use strict';
const { AppError } = require('../../lib/response');

const MAX_PLACES = 10;
const view = (p) => ({ id: p.public_id, label: p.label, name: p.name, lat: p.lat, lng: p.lng, address: p.address || null });

function createPlacesService({ placesRepo }) {
  return {
    list: async (user) => (await placesRepo.listForUser(user.id)).map(view),

    // HOME and WORK are singletons per user: saving one again replaces it in place.
    async save(user, { label, name, lat, lng, address }) {
      const fields = { name, lat, lng, address: address || null };
      if (label !== 'CUSTOM') {
        const existing = await placesRepo.findByLabel(user.id, label);
        if (existing) return { place: view(await placesRepo.update(existing.id, fields)), created: false };
      }
      if ((await placesRepo.countForUser(user.id)) >= MAX_PLACES) throw new AppError(409, 'SAVED_PLACES_LIMIT', `You can save up to ${MAX_PLACES} places`);
      return { place: view(await placesRepo.create({ user_id: user.id, label, ...fields })), created: true };
    },

    async remove(user, publicId) {
      if (!(await placesRepo.remove(user.id, publicId))) throw new AppError(404, 'PLACE_NOT_FOUND', 'Saved place not found');
      return { deleted: true };
    },
  };
}

module.exports = { createPlacesService, MAX_PLACES };
