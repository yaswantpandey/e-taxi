'use strict';
const { createHttpJson, createThrottle } = require('./http');

// Photon (komoot) geocoder, same contract as nominatim.js. Used as the fallback geocoder;
// it serves the same OSM data from independent infrastructure.
function createPhotonGeocoder({ baseUrl, userAgent, minGapMs = 500, fetchImpl, countryCode = 'IN' }) {
  const getJson = createHttpJson({ baseUrl, userAgent, fetchImpl });
  const throttle = createThrottle(minGapMs);

  const toPlace = (f) => {
    const p = f.properties || {};
    const [lng, lat] = (f.geometry && f.geometry.coordinates) || [];
    const parts = [p.name, p.housenumber && p.street ? `${p.housenumber} ${p.street}` : p.street, p.locality || p.district, p.city, p.state, p.postcode, p.country];
    const label = [...new Set(parts.filter(Boolean))].join(', ');
    return {
      label: label.slice(0, 300),
      lat: Number(Number(lat).toFixed(6)),
      lng: Number(Number(lng).toFixed(6)),
      type: String(p.osm_value || p.type || 'place').slice(0, 40),
      cc: p.countrycode,
    };
  };
  const valid = (p) => Number.isFinite(p.lat) && Number.isFinite(p.lng) && p.label;
  const strip = ({ cc, ...p }) => p;
  const features = (d) => (d && Array.isArray(d.features) ? d.features.map(toPlace).filter(valid) : []);

  return {
    name: 'photon',
    async search(query, { limit = 5, near } = {}) {
      // Photon has no country filter: bias by location, over-fetch, then keep in-country results.
      const params = { q: query, limit: Math.min(limit * 2, 20), lang: 'en' };
      if (near) Object.assign(params, { lat: near.lat, lon: near.lng });
      const rows = features(await throttle(() => getJson('/api/', params)));
      return rows.filter((p) => !countryCode || p.cc === countryCode).slice(0, limit).map(strip);
    },
    async reverse(lat, lng) {
      const rows = features(await throttle(() => getJson('/reverse', { lat, lon: lng, lang: 'en' })));
      return rows[0] ? strip(rows[0]) : null;
    },
  };
}

module.exports = { createPhotonGeocoder };
