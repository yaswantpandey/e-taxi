'use strict';

/**
 * E-Taxi fare engine. Pure, deterministic, server-only.
 *
 *   fare = max(minimum_fare, base_fare + per_km * distance_km + per_minute * duration_min)
 *
 * There is NO surge, peak, demand or time-of-day input by design: the function takes only the
 * pinned fare config and the route's distance/duration, so the same trip always costs the same.
 * All money is integer paise; the total is rounded to the nearest whole rupee (half up).
 */
function computeFare(cfg, distanceM, durationS) {
  assertConfig(cfg);
  if (!Number.isFinite(distanceM) || distanceM < 0 || !Number.isFinite(durationS) || durationS < 0) {
    throw new Error('distance and duration must be non-negative numbers');
  }
  const distanceKm = distanceM / 1000;
  const durationMin = durationS / 60;

  const base = cfg.base_fare_paise;
  const distance = Math.round(cfg.per_km_paise * distanceKm);
  const time = Math.round(cfg.per_min_paise * durationMin);
  const subtotal = base + distance + time;
  const minimumApplied = subtotal < cfg.min_fare_paise;
  const beforeRounding = minimumApplied ? cfg.min_fare_paise : subtotal;
  const total = Math.round(beforeRounding / 100) * 100;

  return Object.freeze({
    currency: cfg.currency || 'INR',
    fareConfigId: cfg.id,
    distanceM: Math.round(distanceM),
    durationS: Math.round(durationS),
    rates: Object.freeze({
      baseFarePaise: cfg.base_fare_paise,
      perKmPaise: cfg.per_km_paise,
      perMinPaise: cfg.per_min_paise,
      minFarePaise: cfg.min_fare_paise,
    }),
    breakdown: Object.freeze({
      basePaise: base,
      distancePaise: distance,
      timePaise: time,
      subtotalPaise: subtotal,
      minimumApplied,
      roundingPaise: total - beforeRounding,
    }),
    totalPaise: total,
  });
}

function assertConfig(cfg) {
  const keys = ['base_fare_paise', 'per_km_paise', 'per_min_paise', 'min_fare_paise'];
  for (const k of keys) {
    if (!cfg || !Number.isInteger(cfg[k]) || cfg[k] < 0) throw new Error(`invalid fare config: ${k}`);
  }
}

// The route counts as "changed" only if the trip really deviated (drop moved, or driven distance
// is well over the estimate). Otherwise the passenger pays exactly the quoted fare.
const ROUTE_CHANGE = { distanceRatio: 1.15, minExtraM: 1000 };

function settleFare({ cfg, estimate, actual }) {
  if (!actual || !Number.isFinite(actual.distanceM)) return { ...estimate, routeChanged: false };
  const extra = actual.distanceM - estimate.distanceM;
  const changed =
    Boolean(actual.dropChanged) ||
    (actual.distanceM > estimate.distanceM * ROUTE_CHANGE.distanceRatio && extra >= ROUTE_CHANGE.minExtraM);
  if (!changed) return { ...estimate, routeChanged: false };
  return { ...computeFare(cfg, actual.distanceM, actual.durationS), routeChanged: true };
}

module.exports = { computeFare, settleFare, ROUTE_CHANGE };
