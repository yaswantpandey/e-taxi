'use strict';
const { computeFare, settleFare } = require('../src/modules/fare/engine');

// Placeholder market-equivalent config (matches seed): Rs 30 base, Rs 12/km, Rs 1.5/min, Rs 50 minimum.
const CFG = { id: 1, base_fare_paise: 3000, per_km_paise: 1200, per_min_paise: 150, min_fare_paise: 5000, currency: 'INR' };

describe('fare engine: fare = max(min, base + perKm*km + perMin*min)', () => {
  test.each([
    // distanceM, durationS, expected total paise
    [5000, 900, 11300], // 30 + 60 + 22.5 = 112.5 -> Rs 113
    [10300, 1320, 18700], // 30 + 123.6 + 33 = 186.6 -> Rs 187
    [1000, 180, 5000], // 30 + 12 + 4.5 = 46.5 -> minimum Rs 50
    [0, 0, 5000],
    [25000, 3600, 42000], // 30 + 300 + 90 = 420
  ])('%i m / %i s -> %i paise', (m, s, expected) => {
    expect(computeFare(CFG, m, s).totalPaise).toBe(expected);
  });

  test('breakdown adds up and flags minimum fare', () => {
    const f = computeFare(CFG, 1000, 180);
    expect(f.breakdown).toMatchObject({ basePaise: 3000, distancePaise: 1200, timePaise: 450, subtotalPaise: 4650, minimumApplied: true });
    const g = computeFare(CFG, 5000, 900);
    expect(g.breakdown.subtotalPaise + g.breakdown.roundingPaise).toBe(g.totalPaise);
    expect(g.fareConfigId).toBe(1);
  });

  test('NO SURGE: engine has no demand/time input and is identical at any hour', () => {
    expect(computeFare.length).toBe(3); // (config, distance, duration) only
    const realNow = Date.now;
    const results = [];
    for (const iso of ['2026-01-01T03:00:00Z', '2026-12-31T18:30:00Z', '2026-06-15T09:00:00+05:30']) {
      Date.now = () => new Date(iso).getTime();
      results.push(computeFare(CFG, 7400, 1500).totalPaise);
    }
    Date.now = realNow;
    expect(new Set(results).size).toBe(1);
    // Extra keys on the config (e.g. someone adding a multiplier) have no effect.
    expect(computeFare({ ...CFG, surge_multiplier: 3, peak_factor: 2 }, 7400, 1500).totalPaise).toBe(results[0]);
  });

  test('result is immutable', () => {
    const f = computeFare(CFG, 5000, 900);
    expect(() => { 'use strict'; f.totalPaise = 1; }).toThrow();
  });

  test('rejects invalid inputs and configs', () => {
    expect(() => computeFare(CFG, -1, 10)).toThrow();
    expect(() => computeFare(CFG, NaN, 10)).toThrow();
    expect(() => computeFare({ ...CFG, per_km_paise: 12.5 }, 1000, 60)).toThrow(); // paise must be integer
    expect(() => computeFare({ ...CFG, min_fare_paise: undefined }, 1000, 60)).toThrow();
  });
});

describe('settleFare: final fare equals estimate unless the route actually changed', () => {
  const estimate = computeFare(CFG, 8000, 1200);

  test('slower trip (traffic) or slight detour: passenger pays the quoted fare', () => {
    expect(settleFare({ cfg: CFG, estimate, actual: { distanceM: 8600, durationS: 2400 } })).toMatchObject({ totalPaise: estimate.totalPaise, routeChanged: false });
    expect(settleFare({ cfg: CFG, estimate, actual: null }).totalPaise).toBe(estimate.totalPaise);
  });

  test('real deviation (>15% and >1 km longer) or drop changed: recomputed at the SAME pinned rates', () => {
    const longer = settleFare({ cfg: CFG, estimate, actual: { distanceM: 12000, durationS: 1800 } });
    expect(longer.routeChanged).toBe(true);
    expect(longer.totalPaise).toBe(computeFare(CFG, 12000, 1800).totalPaise);
    const moved = settleFare({ cfg: CFG, estimate, actual: { distanceM: 8100, durationS: 1200, dropChanged: true } });
    expect(moved.routeChanged).toBe(true);
  });
});
