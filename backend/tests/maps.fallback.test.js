'use strict';
const { createFallbackGeocoder, createFallbackRouter } = require('../src/modules/maps/providers/fallback');
const { createHttpJson } = require('../src/modules/maps/providers/http');
const { createPhotonGeocoder } = require('../src/modules/maps/providers/photon');
const { createOsrmRouter } = require('../src/modules/maps/providers/osrm');
const { createMapsService } = require('../src/modules/maps/service');
const { AppError } = require('../src/lib/response');

const down = () => new AppError(503, 'MAPS_UNAVAILABLE', 'down');
const json = (body, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
const A = { lat: 19.07, lng: 72.87 };
const B = { lat: 19.06, lng: 72.83 };

describe('map provider fallback', () => {
  test('uses the secondary when the primary is down, then skips the primary during cooldown', async () => {
    let t = 0;
    const primary = { name: 'p', search: jest.fn(async () => { throw down(); }), reverse: jest.fn() };
    const secondary = { name: 's', search: jest.fn(async () => [{ label: 'X', lat: 1, lng: 2 }]), reverse: jest.fn() };
    const g = createFallbackGeocoder([primary, secondary], { cooldownMs: 1000, now: () => t });
    expect(await g.search('x')).toEqual([{ label: 'X', lat: 1, lng: 2 }]);
    await g.search('y');
    expect(primary.search).toHaveBeenCalledTimes(1); // tripped: not retried within cooldown
    t = 2000;
    await g.search('z');
    expect(primary.search).toHaveBeenCalledTimes(2); // cooldown over: primary tried again
  });

  test('non-outage errors (e.g. NO_ROUTE) are returned, not masked by the fallback', async () => {
    const primary = { name: 'p', route: async () => { throw new AppError(422, 'NO_ROUTE', 'none'); } };
    const secondary = { name: 's', route: jest.fn() };
    const r = createFallbackRouter([primary, secondary]);
    await expect(r.route(A, B)).rejects.toMatchObject({ code: 'NO_ROUTE' });
    expect(secondary.route).not.toHaveBeenCalled();
  });

  test('throws the last outage error when every provider is down', async () => {
    const r = createFallbackRouter([{ name: 'a', route: async () => { throw down(); } }, null, { name: 'b', route: async () => { throw down(); } }]);
    await expect(r.route(A, B)).rejects.toMatchObject({ status: 503 });
  });
});

describe('http helper', () => {
  test('retries a transient 5xx once, but not a 4xx', async () => {
    const f5 = jest.fn().mockResolvedValueOnce(json({}, 502)).mockResolvedValueOnce(json({ ok: 1 }));
    const get5 = createHttpJson({ baseUrl: 'https://x.example', userAgent: 'UA test', fetchImpl: f5, backoffMs: 1 });
    expect(await get5('/a')).toEqual({ ok: 1 });
    expect(f5).toHaveBeenCalledTimes(2);

    const f4 = jest.fn().mockResolvedValue(json({}, 403));
    const get4 = createHttpJson({ baseUrl: 'https://x.example', userAgent: 'UA test', fetchImpl: f4, backoffMs: 1 });
    await expect(get4('/a')).rejects.toMatchObject({ code: 'MAPS_UNAVAILABLE' });
    expect(f4).toHaveBeenCalledTimes(1);
  });

  test('keeps a base path prefix (routing.openstreetmap.de/routed-car)', async () => {
    const fetchImpl = jest.fn(async () => json({ code: 'Ok', routes: [{ distance: 7763.7, duration: 526.3, geometry: 'abc' }] }));
    const r = createOsrmRouter({ baseUrl: 'https://routing.example/routed-car', userAgent: 'UA test', fetchImpl });
    expect(await r.route(A, B)).toEqual({ distanceM: 7764, durationS: 526, polyline: 'abc' });
    expect(String(fetchImpl.mock.calls[0][0])).toMatch(/^https:\/\/routing\.example\/routed-car\/route\/v1\/driving\/72\.870000,19\.070000;72\.830000,19\.060000\?/);
  });
});

describe('photon geocoder', () => {
  test('maps GeoJSON features to places and keeps in-country results only', async () => {
    const fetchImpl = async () => json({ features: [
      { geometry: { coordinates: [72.8406, 19.0544] }, properties: { name: 'Bandra', city: 'Mumbai', state: 'Maharashtra', country: 'India', countrycode: 'IN', osm_value: 'station' } },
      { geometry: { coordinates: [-0.1, 51.5] }, properties: { name: 'Bandra Bar', city: 'London', countrycode: 'GB' } },
    ] });
    const g = createPhotonGeocoder({ baseUrl: 'https://photon.example', userAgent: 'UA test', fetchImpl, minGapMs: 0 });
    expect(await g.search('bandra', { near: A })).toEqual([{ label: 'Bandra, Mumbai, Maharashtra, India', lat: 19.0544, lng: 72.8406, type: 'station' }]);
    expect((await g.reverse(19.05, 72.84)).label).toBe('Bandra, Mumbai, Maharashtra, India');
  });
});

describe('maps service stale cache', () => {
  test('serves an expired cached result when providers are down, but surfaces errors with no cache', async () => {
    const realNow = Date.now;
    let fail = false;
    const geocoder = { search: async () => { if (fail) throw down(); return [{ label: 'Bandra', lat: 1, lng: 2 }]; }, reverse: async () => null };
    const maps = createMapsService({ geocoder, router: {} });
    try {
      expect(await maps.search('bandra')).toHaveLength(1);
      const t0 = realNow();
      Date.now = () => t0 + 25 * 3600 * 1000; // past the 24h TTL
      fail = true;
      expect(await maps.search('bandra')).toEqual([{ label: 'Bandra', lat: 1, lng: 2 }]);
      await expect(maps.search('andheri')).rejects.toMatchObject({ status: 503 });
    } finally {
      Date.now = realNow;
    }
  });
});
