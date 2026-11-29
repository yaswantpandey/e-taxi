'use strict';
const { createHttpJson, createThrottle } = require('./http');

// Geocoder provider contract: search(query, opts) -> Place[]; reverse(lat, lng) -> Place | null.
// Place = { label, lat, lng, type }. Swap this file for a self-hosted Nominatim/Photon by URL only.
function createNominatimGeocoder({ baseUrl, userAgent, minGapMs = 1100, fetchImpl, countryCodes = 'in' }) {
  const getJson = createHttpJson({ baseUrl, userAgent, fetchImpl });
  const throttle = createThrottle(minGapMs);

  const toPlace = (r) => ({
    label: String(r.display_name || '').slice(0, 300),
    lat: Number(Number(r.lat).toFixed(6)),
    lng: Number(Number(r.lon).toFixed(6)),
    type: String(r.type || r.addresstype || 'place').slice(0, 40),
  });
  const valid = (p) => Number.isFinite(p.lat) && Number.isFinite(p.lng) && p.label;

  return {
    name: 'nominatim',
    async search(query, { limit = 5, near } = {}) {
      const params = { q: query, format: 'jsonv2', limit, addressdetails: 0, countrycodes: countryCodes };
      if (near) {
        // Bias (not restrict) results to ~50 km around the user.
        const d = 0.45;
        params.viewbox = `${near.lng - d},${near.lat + d},${near.lng + d},${near.lat - d}`;
      }
      const rows = await throttle(() => getJson('/search', params));
      return Array.isArray(rows) ? rows.map(toPlace).filter(valid) : [];
    },
    async reverse(lat, lng) {
      const r = await throttle(() => getJson('/reverse', { lat, lon: lng, format: 'jsonv2', zoom: 18 }));
      if (!r || r.error) return null;
      const p = toPlace(r);
      return valid(p) ? p : null;
    },
  };
}

module.exports = { createNominatimGeocoder };
