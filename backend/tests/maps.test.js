'use strict';
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const fs = require('fs');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { loadConfig } = require('../src/config');
const { createApp } = require('../src/app');
const { buildContainer } = require('../src/container');
const { createNominatimGeocoder } = require('../src/modules/maps/providers/nominatim');
const { createOsrmRouter } = require('../src/modules/maps/providers/osrm');
const { createMapsService } = require('../src/modules/maps/service');
const { createMemoryRepo, createFakeGoogle, fakeIdToken } = require('./helpers/memoryRepo');
const { createMemoryCaptainRepo } = require('./helpers/memoryCaptainRepo');

const key = () => crypto.randomBytes(32).toString('base64');
const config = loadConfig({
  NODE_ENV: 'test', DB_USER: 'u', DB_PASSWORD: 'p', DB_NAME: 'd',
  JWT_ACCESS_SECRET: key(), DATA_ENCRYPTION_KEY: key(), SIGNED_URL_SECRET: key(), CSRF_SECRET: key(),
  GOOGLE_CLIENT_IDS: 'a.apps.googleusercontent.com',
  NOMINATIM_BASE_URL: 'https://nominatim.example', OSRM_BASE_URL: 'https://osrm.example', MAPS_USER_AGENT: 'E-Taxi test (ops@example.com)',
  UPLOAD_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'etaxi-m-')),
});
const CFG = { id: 7, base_fare_paise: 3000, per_km_paise: 1200, per_min_paise: 150, min_fare_paise: 5000, cancellation_fee_paise: 2000, free_cancel_window_sec: 120, currency: 'INR' };

// Fake fetch recording requests; responds based on path.
function fakeFetch(handlers) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url: new URL(url), opts });
    const h = handlers[new URL(url).pathname.split('/')[1]];
    const { status = 200, body } = await h(new URL(url));
    return { ok: status < 400, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) };
  };
  fn.calls = calls;
  return fn;
}

const MUMBAI_A = { lat: 19.076, lng: 72.8777 };
const MUMBAI_B = { lat: 19.1197, lng: 72.8468 }; // ~5.7 km crow

describe('map providers', () => {
  test('nominatim: sends UA, restricts to India, sanitizes output, throttles to 1 req/s', async () => {
    const f = fakeFetch({
      search: () => ({ body: [{ display_name: 'Andheri, Mumbai<script>', lat: '19.1197', lon: '72.8468', type: 'suburb', extra: 'drop-me' }, { display_name: '', lat: 'x', lon: 'y' }] }),
    });
    const g = createNominatimGeocoder({ baseUrl: 'https://nominatim.example', userAgent: 'E-Taxi test', fetchImpl: f, minGapMs: 200 });
    const t0 = Date.now();
    const [a] = await Promise.all([g.search('andheri'), g.search('bandra')]);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(190);
    expect(a).toEqual([{ label: 'Andheri, Mumbai<script>', lat: 19.1197, lng: 72.8468, type: 'suburb' }]); // React escapes label on render
    expect(f.calls[0].opts.headers['User-Agent']).toBe('E-Taxi test');
    expect(f.calls[0].url.searchParams.get('countrycodes')).toBe('in');
    expect(f.calls[0].opts.redirect).toBe('error');
  });

  test('osrm: lng,lat order, parses route, maps failures to safe errors', async () => {
    const f = fakeFetch({ route: (u) => ({ body: { code: 'Ok', routes: [{ distance: 6234.4, duration: 901.2, geometry: 'abc' }] }, u }) });
    const r = createOsrmRouter({ baseUrl: 'https://osrm.example', userAgent: 'UA', fetchImpl: f });
    expect(await r.route(MUMBAI_A, MUMBAI_B)).toEqual({ distanceM: 6234, durationS: 901, polyline: 'abc' });
    expect(f.calls[0].url.pathname).toBe('/route/v1/driving/72.877700,19.076000;72.846800,19.119700');

    const noRoute = createOsrmRouter({ baseUrl: 'https://osrm.example', userAgent: 'UA', fetchImpl: fakeFetch({ route: () => ({ body: { code: 'NoRoute', routes: [] } }) }) });
    await expect(noRoute.route(MUMBAI_A, MUMBAI_B)).rejects.toMatchObject({ status: 422, code: 'NO_ROUTE' });
    const down = createOsrmRouter({ baseUrl: 'https://osrm.example', userAgent: 'UA', fetchImpl: fakeFetch({ route: () => ({ status: 502, body: 'Bad gateway' }) }) });
    await expect(down.route(MUMBAI_A, MUMBAI_B)).rejects.toMatchObject({ status: 503, code: 'MAPS_UNAVAILABLE' });
    const limited = createOsrmRouter({ baseUrl: 'https://osrm.example', userAgent: 'UA', fetchImpl: fakeFetch({ route: () => ({ status: 429, body: '' }) }) });
    await expect(limited.route(MUMBAI_A, MUMBAI_B)).rejects.toMatchObject({ code: 'MAPS_RATE_LIMITED' });
    const garbage = createOsrmRouter({ baseUrl: 'https://osrm.example', userAgent: 'UA', fetchImpl: fakeFetch({ route: () => ({ body: '<html>' }) }) });
    await expect(garbage.route(MUMBAI_A, MUMBAI_B)).rejects.toMatchObject({ status: 503 });
  });

  test('maps service: caches routes, enforces min/max ride distance and route sanity', async () => {
    let n = 0;
    const router = { route: async () => { n++; return { distanceM: 6800, durationS: 1000, polyline: 'p' }; } };
    const maps = createMapsService({ geocoder: {}, router, maxRideKm: 100 });
    await maps.route(MUMBAI_A, MUMBAI_B);
    await maps.route(MUMBAI_A, MUMBAI_B);
    expect(n).toBe(1);
    await expect(maps.route(MUMBAI_A, { lat: 19.0761, lng: 72.8778 })).rejects.toMatchObject({ code: 'RIDE_TOO_SHORT' });
    await expect(maps.route(MUMBAI_A, { lat: 28.61, lng: 77.2 })).rejects.toMatchObject({ code: 'RIDE_TOO_LONG' }); // Mumbai -> Delhi
    const liar = createMapsService({ geocoder: {}, router: { route: async () => ({ distanceM: 100, durationS: 10 }) } });
    await expect(liar.route(MUMBAI_A, MUMBAI_B)).rejects.toMatchObject({ code: 'NO_ROUTE' }); // shorter than straight line
  });
});

describe('fare estimate API', () => {
  function setup(routeResult = { distanceM: 6200, durationS: 960, polyline: 'enc' }) {
    const repo = createMemoryRepo();
    const router = { route: jest.fn(async () => routeResult) };
    const geocoder = { search: jest.fn(async () => [{ label: 'Bandra West, Mumbai', lat: 19.06, lng: 72.83, type: 'suburb' }]), reverse: jest.fn(async () => ({ label: 'Pin', lat: 19.07, lng: 72.87, type: 'road' })) };
    const container = buildContainer(config, {
      repo, captainRepo: createMemoryCaptainRepo(repo), verifyGoogle: createFakeGoogle(),
      audit: { record: async () => {} }, router, geocoder,
      fareRepo: { getActiveConfig: async () => CFG, getConfigById: async () => CFG },
    });
    return { app: createApp(config, container), router, geocoder, container };
  }
  const login = async (app, role, sub) =>
    (await request(app).post(`/api/${role}/auth/google`).send({ idToken: fakeIdToken(sub, `${sub}@gmail.com`), client: 'MOBILE' })).body.data.accessToken;
  const auth = (t) => ({ Authorization: `Bearer ${t}` });

  test('returns server-computed breakdown + signed quote; client-sent price fields are rejected', async () => {
    const { app } = setup();
    const t = await login(app, 'passenger', 'p1');
    const r = await request(app).post('/api/passenger/fare/estimate').set(auth(t)).send({ pickup: { ...MUMBAI_A, address: 'CST' }, drop: MUMBAI_B });
    expect(r.status).toBe(200);
    // 30 + 12*6.2 + 1.5*16 = 30 + 74.4 + 24 = 128.4 -> Rs 128
    expect(r.body.data.fare).toMatchObject({ totalPaise: 12800, fareConfigId: 7, distanceM: 6200, durationS: 960 });
    expect(r.body.data.route.polyline).toBe('enc');
    const q = jwt.decode(r.body.data.quoteToken);
    expect(q).toMatchObject({ f: 12800, c: 7, aud: 'etaxi:fare-quote' });
    expect(r.headers['cache-control']).toBe('no-store');

    const tampered = await request(app).post('/api/passenger/fare/estimate').set(auth(t)).send({ pickup: MUMBAI_A, drop: MUMBAI_B, fare: 1, distanceKm: 0.1 });
    expect(tampered.status).toBe(400);
  });

  test('quote verification binds to the passenger and rejects tampering', async () => {
    const { app, container } = setup();
    const t = await login(app, 'passenger', 'p1');
    const { quoteToken } = (await request(app).post('/api/passenger/fare/estimate').set(auth(t)).send({ pickup: MUMBAI_A, drop: MUMBAI_B })).body.data;
    const me = (await request(app).get('/api/passenger/auth/me').set(auth(t))).body.data.user;
    expect(container.fareService.verifyQuote({ publicId: me.id }, quoteToken)).toMatchObject({ estFarePaise: 12800, fareConfigId: 7 });
    expect(() => container.fareService.verifyQuote({ publicId: 'someone-else' }, quoteToken)).toThrow(/expired/);
    const [h, p, s] = quoteToken.split('.');
    const cheap = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url')), f: 100 })).toString('base64url');
    expect(() => container.fareService.verifyQuote({ publicId: me.id }, `${h}.${cheap}.${s}`)).toThrow();
  });

  test('validation: coordinates out of range, missing fields', async () => {
    const { app } = setup();
    const t = await login(app, 'passenger', 'p1');
    expect((await request(app).post('/api/passenger/fare/estimate').set(auth(t)).send({ pickup: { lat: 91, lng: 0 }, drop: MUMBAI_B })).status).toBe(400);
    expect((await request(app).post('/api/passenger/fare/estimate').set(auth(t)).send({ pickup: MUMBAI_A })).status).toBe(400);
  });

  test('public rates show no surge; search/reverse proxied with validation', async () => {
    const { app, geocoder } = setup();
    const t = await login(app, 'passenger', 'p1');
    const rates = await request(app).get('/api/passenger/fare/rates').set(auth(t));
    expect(rates.body.data).toMatchObject({ baseFarePaise: 3000, perKmPaise: 1200, perMinPaise: 150, minFarePaise: 5000, surgePricing: false });

    const s = await request(app).get('/api/passenger/places/search').query({ q: 'bandra', lat: 19.07, lng: 72.87 }).set(auth(t));
    expect(s.body.data.items[0].label).toBe('Bandra West, Mumbai');
    expect(geocoder.search).toHaveBeenCalledWith('bandra', { limit: 6, near: { lat: 19.07, lng: 72.87 } });
    expect((await request(app).get('/api/passenger/places/search').query({ q: 'ab' }).set(auth(t))).status).toBe(400);
    expect((await request(app).get('/api/passenger/places/search').query({ q: '<script>x' }).set(auth(t))).status).toBe(400);
    expect((await request(app).get('/api/passenger/places/reverse').query({ lat: 19.07, lng: 72.87 }).set(auth(t))).body.data.place.label).toBe('Pin');
  });

  test('estimate requires passenger role; captain gets navigation route instead', async () => {
    const { app } = setup();
    const c = await login(app, 'captain', 'c1');
    expect((await request(app).post('/api/passenger/fare/estimate').set(auth(c)).send({ pickup: MUMBAI_A, drop: MUMBAI_B })).status).toBe(401);
    const nav = await request(app).get('/api/captain/navigation/route').query({ fromLat: MUMBAI_A.lat, fromLng: MUMBAI_A.lng, toLat: MUMBAI_B.lat, toLng: MUMBAI_B.lng }).set(auth(c));
    expect(nav.status).toBe(200);
    expect(nav.body.data.distanceM).toBe(6200);
    const search = await request(app).get('/api/captain/places/search').query({ q: 'bandra' }).set(auth(c));
    expect(search.status).toBe(200);
    expect(Array.isArray(search.body.data.items)).toBe(true);
  });

  test('provider outage returns 503 without leaking internals', async () => {
    const repo = createMemoryRepo();
    const container = buildContainer(config, {
      repo, captainRepo: createMemoryCaptainRepo(repo), verifyGoogle: createFakeGoogle(), audit: { record: async () => {} },
      geocoder: {}, router: createOsrmRouter({ baseUrl: 'https://osrm.example', userAgent: 'UA', fetchImpl: async () => { throw new Error('ECONNREFUSED 10.0.0.5:5000'); } }),
      fareRepo: { getActiveConfig: async () => CFG },
    });
    const app = createApp(config, container);
    const t = await login(app, 'passenger', 'p9');
    const r = await request(app).post('/api/passenger/fare/estimate').set(auth(t)).send({ pickup: MUMBAI_A, drop: MUMBAI_B });
    expect(r.status).toBe(503);
    expect(JSON.stringify(r.body)).not.toMatch(/ECONNREFUSED|10\.0\.0\.5/);
  });
});
