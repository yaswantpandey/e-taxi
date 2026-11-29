'use strict';
const { createHttpJson } = require('./http');
const { AppError } = require('../../../lib/response');

// Router provider contract: route(from, to, via = []) -> { distanceM, durationS, polyline } (polyline = encoded, precision 5).
// Swap for a self-hosted OSRM / Valhalla / GraphHopper by implementing the same shape.
function createOsrmRouter({ baseUrl, userAgent, fetchImpl, profile = 'driving', name = 'osrm' }) {
  const getJson = createHttpJson({ baseUrl, userAgent, fetchImpl });
  const fmt = (n) => Number(n).toFixed(6);

  return {
    name,
    async route(from, to, via = []) {
      // OSRM expects lng,lat order. Coordinates are numbers validated upstream, never raw strings.
      // Intermediate stops are plain waypoints between the endpoints.
      const coords = [from, ...via, to].map((p) => `${fmt(p.lng)},${fmt(p.lat)}`).join(';');
      const data = await getJson(`/route/v1/${profile}/${coords}`, { overview: 'full', geometries: 'polyline', alternatives: 'false', steps: 'false' });
      const r = data && data.code === 'Ok' && Array.isArray(data.routes) ? data.routes[0] : null;
      if (!r) throw new AppError(422, 'NO_ROUTE', 'No drivable route found between these points');
      return {
        distanceM: Math.round(Number(r.distance)),
        durationS: Math.round(Number(r.duration)),
        polyline: typeof r.geometry === 'string' ? r.geometry.slice(0, 100000) : null,
      };
    },
  };
}

module.exports = { createOsrmRouter };
