'use strict';

// Placeholder market-equivalent rates (INR). Admin edits create a NEW version via the panel.
exports.seed = async (knex) => {
  const existing = await knex('fare_config').where({ is_active: true }).first();
  if (existing) return;
  await knex('fare_config').insert({
    base_fare_paise: 3000, // Rs 30
    per_km_paise: 1200, // Rs 12 / km
    per_min_paise: 150, // Rs 1.5 / min
    min_fare_paise: 5000, // Rs 50
    cancellation_fee_paise: 2000, // Rs 20 after free window
    free_cancel_window_sec: 120,
    currency: 'INR',
    is_active: true,
  });
};
