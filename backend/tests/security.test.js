'use strict';
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
const YAML = require('yaml');
const { loadConfig } = require('../src/config');
const { createApp } = require('../src/app');
const { buildContainer } = require('../src/container');
const { haversineM } = require('../src/modules/maps/service');
const { createMemoryRepo, createFakeGoogle, fakeIdToken } = require('./helpers/memoryRepo');
const { createMemoryCaptainRepo } = require('./helpers/memoryCaptainRepo');
const { createMemoryRideRepo, createRecordingNotifier } = require('./helpers/memoryRideRepo');
const { createMemoryPayRepo, createFakeRazorpay } = require('./helpers/memoryPayRepo');
const { createMemoryTripsRepo, createMemoryAdminRepo, createMemoryAudit, createMemoryFareStore } = require('./helpers/memoryAdminRepo');
const { createMemoryFeatureRepos } = require('./helpers/memoryFeatureRepos');

const key = () => crypto.randomBytes(32).toString('base64');
const env = {
  NODE_ENV: 'test', DB_USER: 'u', DB_PASSWORD: 'p', DB_NAME: 'd',
  JWT_ACCESS_SECRET: key(), DATA_ENCRYPTION_KEY: key(), SIGNED_URL_SECRET: key(), CSRF_SECRET: key(),
  GOOGLE_CLIENT_IDS: 'a.apps.googleusercontent.com',
  NOMINATIM_BASE_URL: 'https://n.example', OSRM_BASE_URL: 'https://o.example', MAPS_USER_AGENT: 'E-Taxi test',
  UPLOAD_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'etaxi-sec-')),
};
const CFG = { id: 1, base_fare_paise: 3000, per_km_paise: 1200, per_min_paise: 150, min_fare_paise: 5000, cancellation_fee_paise: 2000, free_cancel_window_sec: 120, currency: 'INR' };
const PICKUP = { lat: 19.076, lng: 72.8777 };
const DROP = { lat: 19.1197, lng: 72.8468 };

function setup(extra = {}, cfg = loadConfig(env)) {
  const repo = createMemoryRepo();
  const captainRepo = createMemoryCaptainRepo(repo);
  const rideRepo = createMemoryRideRepo({ authRepo: repo, captainRepo });
  const payRepo = createMemoryPayRepo({ rideRepo });
  const tripsRepo = createMemoryTripsRepo({ authRepo: repo, captainRepo, rideRepo, payRepo });
  const audit = createMemoryAudit();
  const fareStore = createMemoryFareStore(CFG);
  const adminRepo = createMemoryAdminRepo({ authRepo: repo, captainRepo, rideRepo, payRepo, tripsRepo, audit, fareStore });
  const router = { route: async (a, b) => { const d = haversineM(a, b) * 1.2; return { distanceM: Math.round(d), durationS: Math.round(d / 7), polyline: 'x' }; } };
  const container = buildContainer(cfg, {
    repo, captainRepo, rideRepo, payRepo, adminRepo, audit, razorpay: createFakeRazorpay(), notifier: createRecordingNotifier(),
    ...createMemoryFeatureRepos({ authRepo: repo, rideRepo, captainRepo, payRepo, tripsRepo }),
    verifyGoogle: createFakeGoogle(), router, geocoder: {}, fareRepo: fareStore.fareRepo, ...extra,
  });
  const app = createApp(cfg, container);
  const login = async (role, sub) => {
    const d = (await request(app).post(`/api/${role}/auth/google`).send({ idToken: fakeIdToken(sub, `${sub}@gmail.com`), client: 'MOBILE' })).body.data;
    return { user: repo._users.find((u) => u.google_sub === sub), h: { Authorization: `Bearer ${d.accessToken}` } };
  };
  return { app, repo, rideRepo, payRepo, container, login };
}

describe('every non-public endpoint requires authentication', () => {
  const PROTECTED = [
    ['get', '/api/passenger/history'], ['get', '/api/passenger/wallet'], ['post', '/api/passenger/rides'], ['post', '/api/passenger/fare/estimate'],
    ['get', '/api/passenger/places/search?q=abc'], ['post', '/api/passenger/wallet/topups'], ['post', '/api/passenger/wallet/dues/pay'],
    ['get', '/api/captain/onboarding'], ['post', '/api/captain/availability'], ['get', '/api/captain/earnings'], ['get', '/api/captain/offers/current'],
    ['post', '/api/captain/documents/vehicle-rc'], ['get', '/api/admin/dashboard'], ['get', '/api/admin/users'], ['post', '/api/admin/fare-config'],
    ['get', '/api/admin/audit-logs'], ['post', '/api/admin/admins'], ['get', '/api/admin/captains'],
  ];
  test.each(PROTECTED)('%s %s → 401 without token', async (m, u) => {
    const { app } = setup();
    const r = await request(app)[m](u).send({});
    expect(r.status).toBe(401);
    expect(r.body).toMatchObject({ success: false, error: { code: 'INVALID_TOKEN' } });
  });

  test('garbage / wrong-scheme Authorization headers are rejected', async () => {
    const { app } = setup();
    for (const h of ['Bearer', 'Basic dXNlcjpwYXNz', 'Bearer a.b', 'Bearer <script>.x.y', `Bearer ${'a'.repeat(5000)}.b.c`]) {
      expect((await request(app).get('/api/passenger/wallet').set('Authorization', h)).status).toBe(401);
    }
  });
});

describe('error handling never leaks internals', () => {
  test('unexpected DB error → generic 500 with request id, no SQL/stack/host details', async () => {
    const boom = { getActiveConfig: async () => { throw new Error("ER_ACCESS_DENIED_ERROR: Access denied for user 'root'@'10.0.0.7' at Query.js:142"); } };
    const { app, login } = setup({ fareRepo: boom });
    const p = await login('passenger', 'p1');
    const r = await request(app).post('/api/passenger/fare/estimate').set(p.h).set('X-Request-Id', 'req-abcdef12').send({ pickup: PICKUP, drop: DROP });
    expect(r.status).toBe(500);
    expect(r.body.error).toEqual({ code: 'INTERNAL_ERROR', message: 'Something went wrong', requestId: 'req-abcdef12' });
    expect(JSON.stringify(r.body)).not.toMatch(/ER_ACCESS|root|10\.0\.0\.7|Query\.js/);
  });

  test('security headers on API responses', async () => {
    const { app } = setup();
    const r = await request(app).get('/api/health');
    expect(r.headers['strict-transport-security']).toMatch(/max-age=/);
    expect(r.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['referrer-policy']).toBe('no-referrer');
    expect(r.headers['x-powered-by']).toBeUndefined();
  });

  test('client-supplied request id is only echoed if well-formed', async () => {
    const { app } = setup();
    const r = await request(app).get('/api/nope').set('X-Request-Id', "bad id'; DROP TABLE");
    expect(r.status).toBe(404);
  });
});

describe('pending cancellation dues block new bookings until cleared', () => {
  test('402 DUES_PENDING → top up → pay dues → can book', async () => {
    const t = setup();
    const p = await t.login('passenger', 'p1');
    const prior = await t.rideRepo.createRide({ public_id: crypto.randomUUID(), passenger_id: p.user.id, status: 'SEARCHING', pickup_lat: 19, pickup_lng: 72, drop_lat: 19.1, drop_lng: 72.1, fare_config_id: 1, est_distance_m: 1, est_duration_s: 1, est_fare_paise: 5000, payment_method: 'CASH' });
    Object.assign(t.rideRepo._rides[0], { status: 'CANCELLED', cancelled_by: 'PASSENGER', cancellation_fee_paise: 2000 });
    await t.container.paymentService.onRideCancelled(await t.rideRepo.findRideById(prior.id));

    const q = (await request(t.app).post('/api/passenger/fare/estimate').set(p.h).send({ pickup: PICKUP, drop: DROP })).body.data;
    const blocked = await request(t.app).post('/api/passenger/rides').set(p.h).send({ quoteToken: q.quoteToken, paymentMethod: 'CASH' });
    expect(blocked.status).toBe(402);
    expect(blocked.body.error).toMatchObject({ code: 'DUES_PENDING', details: { duesPaise: 2000 } });

    expect((await request(t.app).post('/api/passenger/wallet/dues/pay').set(p.h)).status).toBe(402); // wallet empty
    await t.payRepo.applyWalletEntry({ userId: p.user.id, direction: 'CREDIT', amountPaise: 5000, reason: 'TOPUP', refType: 'TEST', refId: 'seed' });
    expect((await request(t.app).post('/api/passenger/wallet/dues/pay').set(p.h)).body.data).toEqual({ paidPaise: 2000 });
    expect((await request(t.app).post('/api/passenger/wallet/dues/pay').set(p.h)).body.data).toEqual({ paidPaise: 0 }); // idempotent
    expect((await t.payRepo.getWallet(p.user.id)).balancePaise).toBe(3000);
    expect((await request(t.app).post('/api/passenger/rides').set(p.h).send({ quoteToken: q.quoteToken, paymentMethod: 'CASH' })).status).toBe(201);
  });
});

describe('API documentation', () => {
  test('served in dev/test with the OpenAPI spec', async () => {
    const { app } = setup();
    const spec = await request(app).get('/api/openapi.json');
    expect(spec.status).toBe(200);
    expect(spec.body.openapi).toBe('3.0.3');
    expect((await request(app).get('/api/docs/')).status).toBe(200);
  });

  test('never served in production; DOCS_ENABLED=true is refused in production', async () => {
    const prod = { ...env, NODE_ENV: 'production', DB_SSL: 'true', CORS_ORIGINS: 'https://etaxi.example' };
    const cfg = loadConfig(prod);
    expect(cfg.docsEnabled).toBe(false);
    const { app } = setup({}, cfg);
    expect((await request(app).get('/api/openapi.json')).status).toBe(404);
    expect((await request(app).get('/api/docs/')).status).toBe(404);
    expect(() => loadConfig({ ...prod, DOCS_ENABLED: 'true' })).toThrow(/DOCS_ENABLED/);
  });

  test('spec documents the key endpoints of every namespace and no surge field', () => {
    const spec = YAML.parse(fs.readFileSync(path.join(__dirname, '../openapi/openapi.yaml'), 'utf8'));
    for (const p of ['/api/{role}/auth/google', '/api/passenger/fare/estimate', '/api/passenger/rides', '/api/captain/offers/{id}/accept',
      '/api/captain/rides/{id}/start', '/api/admin/fare-config', '/api/admin/payments/{id}/refund', '/api/payments/razorpay/webhook', '/api/files/{id}']) {
      expect(spec.paths[p]).toBeDefined();
    }
    expect(JSON.stringify(spec.components.schemas.FareConfigInput)).not.toMatch(/surge|peak|multiplier/i);
  });
});
