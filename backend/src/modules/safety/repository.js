'use strict';
const { randomUUID } = require('crypto');

const coord = (v) => (v === null || v === undefined ? null : Number(v));
const normSos = (r) => r && { ...r, lat: coord(r.lat), lng: coord(r.lng) };

// SOS alerts and public trip-share links.
function createSafetyRepository(db) {
  return {
    countSosForRide: async (rideId) => Number((await db('sos_alerts').where({ ride_id: rideId }).count({ n: '*' }).first()).n),
    async createSos(row) {
      const public_id = randomUUID();
      await db('sos_alerts').insert({ public_id, ...row });
      return normSos(await db('sos_alerts').where({ public_id }).first());
    },
    async listSos({ status, limit = 100 }) {
      const q = db('sos_alerts as s').join('users as u', 'u.id', 's.user_id').join('rides as r', 'r.id', 's.ride_id')
        .orderBy('s.id', 'desc').limit(limit)
        .select('s.*', 'u.name as user_name', 'u.email as user_email', 'r.public_id as ride_public_id', 'r.status as ride_status');
      if (status) q.where('s.status', status);
      return (await q).map(normSos);
    },
    findSosByPublicId: async (pid) => normSos(await db('sos_alerts').where({ public_id: pid }).first()),
    resolveSos: async (id, { adminId, note }) =>
      (await db('sos_alerts').where({ id, status: 'OPEN' }).update({ status: 'RESOLVED', resolved_by: adminId, resolved_at: db.fn.now(), note: note || null })) === 1,
    countOpenSos: async () => Number((await db('sos_alerts').where({ status: 'OPEN' }).count({ n: '*' }).first()).n),

    // One live link per ride: creating a new one revokes the previous.
    async replaceShare(rideId, tokenHash) {
      await db.transaction(async (trx) => {
        await trx('ride_shares').where({ ride_id: rideId }).whereNull('revoked_at').update({ revoked_at: trx.fn.now() });
        await trx('ride_shares').insert({ ride_id: rideId, token_hash: tokenHash });
      });
    },
    revokeShares: async (rideId) => db('ride_shares').where({ ride_id: rideId }).whereNull('revoked_at').update({ revoked_at: db.fn.now() }),
    findShareByHash: (hash) => db('ride_shares').where({ token_hash: hash }).first(),
  };
}

module.exports = { createSafetyRepository };
