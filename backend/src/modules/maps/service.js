'use strict';
const { createTtlCache } = require('../../lib/ttlCache');
const { AppError } = require('../../lib/response');
const { isOutage } = require('./providers/fallback');

const R = 6371000;
const toRad = (d) => (d * Math.PI) / 180;
function haversineM(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Provider-agnostic maps facade with caching. Business code depends only on this.
function createMapsService({ geocoder, router, maxRideKm = 100, minRideM = 200 }) {
  const searchCache = createTtlCache({ max: 2000, ttlMs: 24 * 3600 * 1000 });
  const reverseCache = createTtlCache({ max: 2000, ttlMs: 24 * 3600 * 1000 });
  const routeCache = createTtlCache({ max: 2000, ttlMs: 15 * 60 * 1000 });
  const round = (n, p) => Number(n.toFixed(p));

  // Fresh cache hit, else provider; on a provider outage fall back to an expired entry if we have one.
  async function cached(cache, key, load) {
    const fresh = cache.get(key);
    if (fresh !== undefined) return fresh;
    try {
      const value = await load();
      cache.set(key, value);
      return value;
    } catch (e) {
      const stale = isOutage(e) ? cache.getStale(key) : undefined;
      if (stale !== undefined) return stale;
      throw e;
    }
  }

  return {
    haversineM,

    async search(query, near) {
      const q = query.trim().replace(/\s+/g, ' ').toLowerCase();
      const nearKey = near ? `${round(near.lat, 1)},${round(near.lng, 1)}` : '';
      return cached(searchCache, `${q}|${nearKey}`, () => geocoder.search(q, { limit: 6, near }));
    },

    async reverse(lat, lng) {
      // ~11 m grid so nearby pin drops share cache entries.
      return cached(reverseCache, `${round(lat, 4)},${round(lng, 4)}`, () => geocoder.reverse(round(lat, 6), round(lng, 6)));
    },

    async route(from, to, { forRide = true, via = [] } = {}) {
      const pts = [from, ...via, to];
      let crow = 0; // straight-line length through every waypoint
      for (let i = 1; i < pts.length; i++) crow += haversineM(pts[i - 1], pts[i]);
      if (forRide && crow < minRideM) throw new AppError(422, 'RIDE_TOO_SHORT', 'Pickup and drop are too close together');
      if (forRide && crow > maxRideKm * 1000) throw new AppError(422, 'RIDE_TOO_LONG', `Rides are limited to ${maxRideKm} km`);
      const key = pts.map((p) => `${round(p.lat, 5)},${round(p.lng, 5)}`).join(';');
      const hit = await cached(routeCache, key, async () => {
        const r = via.length ? await router.route(from, to, via) : await router.route(from, to);
        // Sanity: routed distance can't be shorter than straight-line, nor absurdly longer.
        if (r.distanceM < crow * 0.95 || r.distanceM > crow * 6 + 2000) {
          throw new AppError(422, 'NO_ROUTE', 'Could not find a reasonable route');
        }
        return r;
      });
      if (forRide && hit.distanceM > maxRideKm * 1000) throw new AppError(422, 'RIDE_TOO_LONG', `Rides are limited to ${maxRideKm} km`);
      return hit;
    },
  };
}

module.exports = { createMapsService, haversineM };
