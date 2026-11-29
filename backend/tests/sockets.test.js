'use strict';
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const request = require('supertest');
const { io: ioc } = require('socket.io-client');
const { loadConfig } = require('../src/config');
const { createApp } = require('../src/app');
const { buildContainer } = require('../src/container');
const { attachSockets } = require('../src/sockets');
const { createMemoryRepo, createFakeGoogle, fakeIdToken } = require('./helpers/memoryRepo');
const { createMemoryCaptainRepo } = require('./helpers/memoryCaptainRepo');
const { createMemoryRideRepo } = require('./helpers/memoryRideRepo');
const { createMemoryPayRepo, createFakeRazorpay } = require('./helpers/memoryPayRepo');
const { createMemoryFeatureRepos } = require('./helpers/memoryFeatureRepos');
const { haversineM } = require('../src/modules/maps/service');

const key = () => crypto.randomBytes(32).toString('base64');
const config = loadConfig({
  NODE_ENV: 'test', DB_USER: 'u', DB_PASSWORD: 'p', DB_NAME: 'd',
  JWT_ACCESS_SECRET: key(), DATA_ENCRYPTION_KEY: key(), SIGNED_URL_SECRET: key(), CSRF_SECRET: key(),
  GOOGLE_CLIENT_IDS: 'a.apps.googleusercontent.com', CORS_ORIGINS: 'http://localhost:5173',
  NOMINATIM_BASE_URL: 'https://n.example', OSRM_BASE_URL: 'https://o.example', MAPS_USER_AGENT: 'E-Taxi test',
  UPLOAD_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'etaxi-s-')),
});
const CFG = { id: 1, base_fare_paise: 3000, per_km_paise: 1200, per_min_paise: 150, min_fare_paise: 5000, cancellation_fee_paise: 2000, free_cancel_window_sec: 120 };
const PICKUP = { lat: 19.076, lng: 72.8777 };
const DROP = { lat: 19.1197, lng: 72.8468 };

let server, url, t;
const sockets = [];

beforeAll(async () => {
  const repo = createMemoryRepo();
  const captainRepo = createMemoryCaptainRepo(repo);
  const rideRepo = createMemoryRideRepo({ authRepo: repo, captainRepo });
  const router = { route: async (a, b) => { const d = haversineM(a, b) * 1.2; return { distanceM: Math.round(d), durationS: Math.round(d / 7), polyline: 'x' }; } };
  const payRepo = createMemoryPayRepo({ rideRepo });
  const container = buildContainer(config, {
    repo, captainRepo, rideRepo, payRepo, ...createMemoryFeatureRepos({ authRepo: repo, rideRepo, captainRepo, payRepo }), razorpay: createFakeRazorpay(), verifyGoogle: createFakeGoogle(), audit: { record: async () => {} }, router, geocoder: {},
    fareRepo: { getActiveConfig: async () => CFG, getConfigById: async () => CFG },
  });
  const app = createApp(config, container);
  server = http.createServer(app);
  container.notifier.bind(attachSockets(server, container).notifier);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}`;

  const login = async (role, sub) => {
    const d = (await request(app).post(`/api/${role}/auth/google`).send({ idToken: fakeIdToken(sub, `${sub}@gmail.com`), client: 'MOBILE' })).body.data;
    return { token: d.accessToken, user: repo._users.find((u) => u.google_sub === sub), h: { Authorization: `Bearer ${d.accessToken}` } };
  };
  const p = await login('passenger', 'p1');
  const p2 = await login('passenger', 'p2');
  const c = await login('captain', 'c1');
  await captainRepo.upsertVehicle(c.user.id, { vehicleNumber: 'MH01AA0001', model: 'EV', evType: 'BEV', seats: 4 });
  await captainRepo.getProfile(c.user.id);
  captainRepo._profiles.get(c.user.id).approval_status = 'APPROVED';
  const start = { lat: PICKUP.lat + 0.004, lng: PICKUP.lng };
  await request(app).post('/api/captain/availability').set(c.h).send({ online: true, ...start });
  const q = (await request(app).post('/api/passenger/fare/estimate').set(p.h).send({ pickup: PICKUP, drop: DROP })).body.data;
  const ride = (await request(app).post('/api/passenger/rides').set(p.h).send({ quoteToken: q.quoteToken, paymentMethod: 'CASH' })).body.data;
  const offer = (await request(app).get('/api/captain/offers/current').set(c.h)).body.data.offer;
  await request(app).post(`/api/captain/offers/${offer.offerId}/accept`).set(c.h);
  t = { p, p2, c, ride, start };
});

afterAll(async () => {
  sockets.forEach((s) => s.close());
  await new Promise((r) => server.close(r));
});

function connect(auth) {
  const s = ioc(url, { auth, transports: ['websocket'], reconnection: false, forceNew: true });
  sockets.push(s);
  return s;
}
const connected = (s) => new Promise((res, rej) => { s.once('connect', res); s.once('connect_error', rej); });
const emit = (s, ev, payload) => new Promise((res) => s.emit(ev, payload, res));

describe('socket.io security', () => {
  test('handshake requires a valid token for the claimed role', async () => {
    await expect(connected(connect({}))).rejects.toThrow('UNAUTHORIZED');
    await expect(connected(connect({ token: 'garbage', role: 'passenger' }))).rejects.toThrow('UNAUTHORIZED');
    await expect(connected(connect({ token: t.p.token, role: 'captain' }))).rejects.toThrow('UNAUTHORIZED'); // role mismatch
    await expect(connected(connect({ token: t.p.token, role: 'admin' }))).rejects.toThrow('UNAUTHORIZED'); // admins don't use sockets
    await connected(connect({ token: t.p.token, role: 'passenger' }));
  });

  test('room joins are ownership-checked; payloads validated; role-restricted events', async () => {
    const other = connect({ token: t.p2.token, role: 'passenger' });
    await connected(other);
    expect(await emit(other, 'ride:subscribe', { rideId: t.ride.id })).toEqual({ ok: false, error: 'NOT_FOUND' });
    expect(await emit(other, 'ride:subscribe', { rideId: "x' OR 1=1" })).toEqual({ ok: false, error: 'INVALID_PAYLOAD' });
    expect(await emit(other, 'captain:location', { lat: 1, lng: 1, ts: Date.now() })).toEqual({ ok: false, error: 'FORBIDDEN' });
  });

  test('owner passenger receives live captain location; other passenger does not', async () => {
    const mine = connect({ token: t.p.token, role: 'passenger' });
    const other = connect({ token: t.p2.token, role: 'passenger' });
    const cap = connect({ token: t.c.token, role: 'captain' });
    await Promise.all([connected(mine), connected(other), connected(cap)]);
    expect(await emit(mine, 'ride:subscribe', { rideId: t.ride.id })).toEqual({ ok: true });

    let leaked = false;
    other.on('ride:location', () => { leaked = true; });
    const got = new Promise((res) => mine.once('ride:location', res));

    expect(await emit(cap, 'captain:location', { lat: 'NaN', lng: 1, ts: 1 })).toEqual({ ok: false, error: 'INVALID_PAYLOAD' });
    expect(await emit(cap, 'captain:location', { ...t.start, ts: Date.now(), extra: 'x' })).toEqual({ ok: false, error: 'INVALID_PAYLOAD' }); // strict
    expect(await emit(cap, 'captain:location', { ...t.start, ts: Date.now() })).toEqual({ ok: true });

    const loc = await got;
    expect(loc).toMatchObject({ rideId: t.ride.id, lat: t.start.lat, lng: t.start.lng, etaS: expect.any(Number) });
    await new Promise((r) => setTimeout(r, 100));
    expect(leaked).toBe(false);

    // Teleport attempt is rejected by the anti-spoof guard.
    await new Promise((r) => setTimeout(r, 900));
    expect(await emit(cap, 'captain:location', { lat: 28.61, lng: 77.2, ts: Date.now() })).toEqual({ ok: false, error: 'JUMP' });
  });

  test('chat:send is ownership-checked, validated and broadcast to the ride room', async () => {
    const mine = connect({ token: t.p.token, role: 'passenger' });
    const cap = connect({ token: t.c.token, role: 'captain' });
    const other = connect({ token: t.p2.token, role: 'passenger' });
    await Promise.all([connected(mine), connected(cap), connected(other)]);
    expect(await emit(cap, 'ride:subscribe', { rideId: t.ride.id })).toEqual({ ok: true });
    const got = new Promise((res) => cap.once('chat:message', res));
    expect(await emit(other, 'chat:send', { rideId: t.ride.id, body: 'hi' })).toEqual({ ok: false, error: 'NOT_FOUND' });
    expect(await emit(mine, 'chat:send', { rideId: t.ride.id, body: 5 })).toEqual({ ok: false, error: 'INVALID_PAYLOAD' });
    const ack = await emit(mine, 'chat:send', { rideId: t.ride.id, body: ' On my way down ' });
    expect(ack).toMatchObject({ ok: true, message: { rideId: t.ride.id, senderRole: 'PASSENGER', body: 'On my way down' } });
    expect(await got).toEqual(ack.message);
  });

  test('event flood is rate limited', async () => {
    const s = connect({ token: t.p2.token, role: 'passenger' });
    await connected(s);
    const results = await Promise.all(Array.from({ length: 12 }, () => emit(s, 'ride:unsubscribe', { rideId: t.ride.id })));
    expect(results.filter((r) => r.error === 'RATE_LIMITED').length).toBeGreaterThan(0);
  });
});
