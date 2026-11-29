// Decodes a Google/OSRM encoded polyline (precision 5) into [[lat, lng], ...].
export function decodePolyline(str, precision = 5) {
  if (typeof str !== 'string' || !str) return [];
  const factor = 10 ** precision;
  const out = [];
  let index = 0, lat = 0, lng = 0;
  while (index < str.length) {
    for (const axis of [0, 1]) {
      let result = 0, shift = 0, b;
      do {
        if (index >= str.length) return out; // truncated input: return what decoded cleanly
        b = str.charCodeAt(index++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (axis === 0) lat += delta;
      else lng += delta;
    }
    out.push([lat / factor, lng / factor]);
  }
  return out;
}

export const rupees = (paise) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
export const km = (m) => `${(m / 1000).toFixed(1)} km`;
export const mins = (s) => `${Math.max(1, Math.round(s / 60))} min`;
