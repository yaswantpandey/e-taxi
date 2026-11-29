'use strict';

const NUMS = ['daily_goal_paise', 'dest_lat', 'dest_lng', 'dest_radius_m', 'dest_uses_count'];
const pad = (x) => String(x).padStart(2, '0');
// mysql2 returns DATE columns as a local-midnight Date; normalize to 'YYYY-MM-DD'.
const dateStr = (d) => (d instanceof Date ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` : d ? String(d).slice(0, 10) : null);
const norm = (r) => {
  if (!r) return null;
  for (const k of NUMS) if (r[k] !== null && r[k] !== undefined) r[k] = Number(r[k]);
  return { ...r, dest_active: Boolean(r.dest_active), dest_uses_date: dateStr(r.dest_uses_date) };
};

// Captain daily goal + destination filter (one row per captain, created on first write).
function createGoalsRepository(db) {
  const prefs = () => db('captain_preferences');
  return {
    get: async (captainId) => norm(await prefs().where({ captain_id: captainId }).first()),
    setGoal: (captainId, goal) => prefs().insert({ captain_id: captainId, daily_goal_paise: goal }).onConflict('captain_id').merge({ daily_goal_paise: goal }),

    // Daily-limited activation, serialized by a row lock. Returns { status: 'OK'|'LIMIT', usesCount }.
    async activateDestination(captainId, { lat, lng, address, radiusM }, today, limit) {
      return db.transaction(async (trx) => {
        await trx('captain_preferences').insert({ captain_id: captainId }).onConflict('captain_id').ignore();
        const row = norm(await trx('captain_preferences').where({ captain_id: captainId }).forUpdate().first());
        const used = row.dest_uses_date === today ? row.dest_uses_count : 0;
        if (used >= limit) return { status: 'LIMIT', usesCount: used };
        await trx('captain_preferences').where({ captain_id: captainId }).update({
          dest_lat: lat, dest_lng: lng, dest_address: address || null, dest_radius_m: radiusM, dest_active: true,
          dest_uses_date: today, dest_uses_count: used + 1,
        });
        return { status: 'OK', usesCount: used + 1 };
      });
    },
    deactivateDestination: async (captainId) => (await prefs().where({ captain_id: captainId, dest_active: true }).update({ dest_active: false })) === 1,
  };
}

module.exports = { createGoalsRepository };
