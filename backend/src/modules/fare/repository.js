'use strict';

const INT_COLS = ['id', 'base_fare_paise', 'per_km_paise', 'per_min_paise', 'min_fare_paise', 'cancellation_fee_paise', 'free_cancel_window_sec'];
const normalize = (row) => {
  if (!row) return row;
  const out = { ...row };
  for (const k of INT_COLS) if (out[k] !== undefined && out[k] !== null) out[k] = Number(out[k]);
  return out;
};

function createFareRepository(db) {
  return {
    getActiveConfig: async () => normalize(await db('fare_config').where({ is_active: true }).first()),
    getConfigById: async (id) => normalize(await db('fare_config').where({ id }).first()),
  };
}

module.exports = { createFareRepository };
