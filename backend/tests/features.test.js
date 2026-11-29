'use strict';
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
const { authenticator } = require('otplib');
const { loadConfig } = require('../src/config');
const { createApp } = require('../src/app');
const { buildContainer } = require('../src/container');
const { computeFare } = require('../src/modules/fare/engine');
const { computeDiscount } = require('../src/modules/promos/service');
const { haversineM } = require('../src/modules/maps/service');
const { createMemoryRepo, createFakeGoogle, fakeIdToken } = require('./helpers/memoryRepo');
const { createMemoryCaptainRepo } = require('./helpers/memoryCaptainRepo');
const { createMemoryRideRepo, createManualClock, createRecordingNotifier } = require('./helpers/memoryRideRepo');
const { createMemoryPayRepo, createFakeRazorpay } = require('./helpers/memoryPayRepo');
const { createMemoryTripsRepo, createMemoryAdminRepo, createMemoryAudit, createMemoryFareStore } = require('./helpers/memoryAdminRepo');
const { createMemoryFeatureRepos } = require('./helpers/memoryFeatureRepos');

const key = () => crypto.randomBytes(32).toString('base64');
const config = loadConfig({
  NODE_ENV: 'test', DB_USER: 'u', DB_PASSWORD: 'p', DB_NAME: 'd',
  JWT_ACCESS_SECRET: key(), DATA_ENCRYPTION_KEY: key(), SIGNED_URL_SECRET: key(), CSRF_SECRET: key(),
  GOOGLE_CLIENT_IDS: 'a.apps.googleusercontent.com',
  NOMINATIM_BASE_URL: 'https://n.example', OSRM_BASE_URL: 'https://o.example', MAPS_USER_AGENT: 'E-Taxi test',
  UPLOAD_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'etaxi-feat-')),
});
const CFG = { id: 1, base_fare_paise: 3000, per_km_paise: 1200, per_min_paise: 150, min_fare_paise: 5000, cancellation_fee_paise: 2000, free_cancel_window_sec: 120, currency: 'INR' };
const PICKUP = { lat: 19.076, lng: 72.8777, address: 'CST' };
const DROP = { lat: 19.1197, lng: 72.8468, address: 'Andheri' };
const MIN = 60000;
let n = 0;

async function setup() {
  const clock = createManualClock();
  const repo = createMemoryRepo();
  const captainRepo = createMemoryCaptainRepo(repo);
  const rideRepo = createMemoryRideRepo({ authRepo: repo, captainRepo, now: clock.now });
  const payRepo = createMemoryPayRepo({ rideRepo });
  const tripsRepo = createMemoryTripsRepo({ authRepo: repo, captainRepo, rideRepo, payRepo });
  const audit = createMemoryAudit();
  const fareStore = createMemoryFareStore(CFG);
  const adminRepo = createMemoryAdminRepo({ authRepo: repo, captainRepo, rideRepo, payRepo, tripsRepo, audit, fareStore });
  const features = createMemoryFeatureRepos({ authRepo: repo, rideRepo, captainRepo, payRepo, tripsRepo });
  const notifier = createRecordingNotifier();
  const router = { route: async (a, b) => { const d = haversineM(a, b) * 1.2; return { distanceM: Math.round(d), durationS: Math.round(d / 7), polyline: 'x' }; } };
  const container = buildContainer(config, {
    repo, captainRepo, rideRepo, payRepo, adminRepo, audit, notifier, ...features, razorpay: createFakeRazorpay(),
    verifyGoogle: createFakeGoogle(), router, geocoder: {}, fareRepo: fareStore.fareRepo, now: clock.now, scheduler: clock.scheduler,
  });
  const app = createApp(config, container);

  async function login(role, sub) {
    const d = (await request(app).post(`/api/${role}/auth/google`).send({ idToken: fakeIdToken(sub, `${sub}@gmail.com`), client: 'MOBILE' })).body.data;
    return { user: repo._users.find((u) => u.google_sub === sub), h: { Authorization: `Bearer ${d.accessToken}` } };
  }
  async function captain(sub) {
    const c = await login('captain', sub);
    await captainRepo.upsertVehicle(c.user.id, { vehicleNumber: `MH01AB${String(1000 + ++n).slice(-4)}`, model: 'Tata Tigor EV', evType: 'BEV', seats: 4, color: 'White' });
    await captainRepo.getProfile(c.user.id);
    Object.assign(captainRepo._profiles.get(c.user.id), { approval_status: 'APPROVED', rating_avg: 0, rating_count: 0 });
    return c;
  }
  async function admin() {
    await repo.createAdmin({ email: 'boss@corp.com', name: 'Boss' });
    const s1 = (await request(app).post('/api/admin/auth/google').send({ idToken: fakeIdToken('gAdmin', 'boss@corp.com'), client: 'MOBILE' })).body.data;
    const en = await request(app).post('/api/admin/auth/totp/enroll').send({ mfaToken: s1.mfaToken });
    const v = await request(app).post('/api/admin/auth/totp/verify').send({ mfaToken: s1.mfaToken, code: authenticator.generate(en.body.data.secret), client: 'MOBILE' });
    return { user: repo._users.find((u) => u.role === 'ADMIN'), h: { Authorization: `Bearer ${v.body.data.accessToken}` } };
  }
  // Inserts a ride directly in the given state.
  async function ride(p, c, { status = 'ACCEPTED', method = 'CASH', extra = {} } = {}) {
    const r = await rideRepo.createRide({
      public_id: crypto.randomUUID(), passenger_id: p.user.id, status: 'SEARCHING', pickup_lat: PICKUP.lat, pickup_lng: PICKUP.lng,
      drop_lat: DROP.lat, drop_lng: DROP.lng, pickup_address: PICKUP.address, drop_address: DROP.address, fare_config_id: 1,
      est_distance_m: 6200, est_duration_s: 900, est_fare_paise: 12800, payment_method: method,
    });
    const row = rideRepo._rides.find((x) => x.id === r.id);
    Object.assign(row, {
      status, captain_id: c ? c.user.id : null, accepted_at: new Date(clock.now()), started_at: ['STARTED', 'COMPLETED'].includes(status) ? new Date(clock.now()) : null,
      final_fare_paise: status === 'COMPLETED' ? 12800 : null, completed_at: status === 'COMPLETED' ? new Date(clock.now()) : null, ...extra,
    });
    return row;
  }
  return { app, clock, repo, captainRepo, rideRepo, payRepo, tripsRepo, audit, notifier, container, features, login, captain, admin, ride };
}

describe('ratings extensions', () => {
  test('rating returns stars+comment; myRating and ratings show on ride views; profile-rating', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const p2 = await t.login('passenger', 'p2');
    const c = await t.captain('c1');
    const r = await t.ride(p, c, { status: 'COMPLETED' });

    expect((await request(t.app).get(`/api/passenger/rides/${r.public_id}`).set(p.h)).body.data.myRating).toBeNull();
    expect((await request(t.app).post(`/api/passenger/rides/${r.public_id}/rating`).set(p2.h).send({ stars: 5 })).status).toBe(404);
    expect((await request(t.app).post(`/api/passenger/rides/${r.public_id}/rating`).set(p.h).send({ stars: 4, comment: 'x'.repeat(301) })).status).toBe(400);
    const res = await request(t.app).post(`/api/passenger/rides/${r.public_id}/rating`).set(p.h).send({ stars: 4, comment: ' Smooth ride ' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ stars: 4, comment: 'Smooth ride' });
    const again = await request(t.app).post(`/api/passenger/rides/${r.public_id}/rating`).set(p.h).send({ stars: 1 });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_RATED');

    const pv = (await request(t.app).get(`/api/passenger/rides/${r.public_id}`).set(p.h)).body.data;
    expect(pv).toMatchObject({ myRating: 4, discountPaise: 0, captain: { rating: 4 } });
    expect((await request(t.app).get('/api/captain/profile-rating').set(c.h)).body.data).toEqual({ ratingAvg: 4, ratingCount: 1 });

    await request(t.app).post(`/api/captain/rides/${r.public_id}/rating`).set(c.h).send({ stars: 5 });
    const cv = (await request(t.app).get(`/api/captain/rides/${r.public_id}`).set(c.h)).body.data;
    expect(cv).toMatchObject({ myRating: 5, passenger: { name: 'p1', rating: 5 } });
  });

  test('captain rating window: not completed -> 409, after 7 days -> 409', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const c = await t.captain('c1');
    const active = await t.ride(p, c, { status: 'STARTED' });
    expect((await request(t.app).post(`/api/captain/rides/${active.public_id}/rating`).set(c.h).send({ stars: 5 })).status).toBe(409);
    t.rideRepo._rides.find((x) => x.id === active.id).status = 'CANCELLED';
    const done = await t.ride(p, c, { status: 'COMPLETED' });
    await t.clock.advance(8 * 86400000);
    expect((await request(t.app).post(`/api/captain/rides/${done.public_id}/rating`).set(c.h).send({ stars: 5 })).body.error.code).toBe('RATING_WINDOW_CLOSED');
  });
});

describe('saved places', () => {
  test('CRUD, HOME/WORK replace in place, max 10, owner-only delete', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const p2 = await t.login('passenger', 'p2');
    const home = await request(t.app).post('/api/passenger/saved-places').set(p.h).send({ label: 'HOME', name: 'Home', lat: 19.07, lng: 72.87, address: 'Flat 1' });
    expect(home.status).toBe(201);
    expect(home.body.data).toEqual({ id: expect.any(String), label: 'HOME', name: 'Home', lat: 19.07, lng: 72.87, address: 'Flat 1' });
    const home2 = await request(t.app).post('/api/passenger/saved-places').set(p.h).send({ label: 'HOME', name: 'New home', lat: 19.1, lng: 72.9 });
    expect(home2.status).toBe(200);
    expect(home2.body.data).toMatchObject({ id: home.body.data.id, name: 'New home', address: null });

    expect((await request(t.app).post('/api/passenger/saved-places').set(p.h).send({ label: 'GYM', name: 'x', lat: 1, lng: 1 })).status).toBe(400);
    expect((await request(t.app).post('/api/passenger/saved-places').set(p.h).send({ label: 'CUSTOM', name: '', lat: 1, lng: 1 })).status).toBe(400);
    expect((await request(t.app).post('/api/passenger/saved-places').set(p.h).send({ label: 'CUSTOM', name: 'x', lat: 91, lng: 1 })).status).toBe(400);

    for (let i = 0; i < 9; i++) {
      expect((await request(t.app).post('/api/passenger/saved-places').set(p.h).send({ label: 'CUSTOM', name: `P${i}`, lat: 19, lng: 72 })).status).toBe(201);
    }
    const over = await request(t.app).post('/api/passenger/saved-places').set(p.h).send({ label: 'WORK', name: 'Work', lat: 19, lng: 72 });
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe('SAVED_PLACES_LIMIT');

    const list = (await request(t.app).get('/api/passenger/saved-places').set(p.h)).body.data;
    expect(list).toHaveLength(10);
    expect((await request(t.app).get('/api/passenger/saved-places').set(p2.h)).body.data).toEqual([]);

    expect((await request(t.app).delete(`/api/passenger/saved-places/${home.body.data.id}`).set(p2.h)).status).toBe(404);
    expect((await request(t.app).delete(`/api/passenger/saved-places/${home.body.data.id}`).set(p.h)).status).toBe(200);
    expect((await request(t.app).get('/api/passenger/saved-places').set(p.h)).body.data).toHaveLength(9);
    const c = await t.captain('c1');
    expect((await request(t.app).get('/api/captain/saved-places').set(c.h)).status).toBe(404);
  });
});

describe('promo codes', () => {
  test('admin create/list/deactivate with audit; validation; strict schema; duplicates', async () => {
    const t = await setup();
    const a = await t.admin();
    const p = await t.login('passenger', 'p1');
    expect((await request(t.app).post('/api/admin/promos').set(p.h).send({ code: 'X' })).status).toBe(401);
    expect((await request(t.app).post('/api/admin/promos').set(a.h).send({ code: 'SAVE20', type: 'PERCENT', value: 120 })).status).toBe(400);
    const created = await request(t.app).post('/api/admin/promos').set(a.h).send({ code: 'save20', type: 'PERCENT', value: 20, maxDiscountPaise: 2000 });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ code: 'SAVE20', type: 'PERCENT', value: 20, maxDiscountPaise: 2000, active: true, perUserLimit: 1 });
    expect((await request(t.app).post('/api/admin/promos').set(a.h).send({ code: 'SAVE20', type: 'FLAT', value: 500 })).status).toBe(409);
    expect((await request(t.app).get('/api/admin/promos').set(a.h)).body.data).toHaveLength(1);

    const v = await request(t.app).post('/api/passenger/promos/validate').set(p.h).send({ code: 'save20', estimateFarePaise: 5000 });
    expect(v.body.data).toEqual({ code: 'SAVE20', discountPaise: 1000 });
    expect((await request(t.app).post('/api/passenger/promos/validate').set(p.h).send({ code: 'save20', estimateFarePaise: 50000 })).body.data.discountPaise).toBe(2000);
    const bad = await request(t.app).post('/api/passenger/promos/validate').set(p.h).send({ code: 'NOPE99', estimateFarePaise: 5000 });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('PROMO_INVALID');

    expect((await request(t.app).post(`/api/admin/promos/${created.body.data.id}/deactivate`).set(a.h)).status).toBe(200);
    expect((await request(t.app).post(`/api/admin/promos/${created.body.data.id}/deactivate`).set(a.h)).status).toBe(409);
    expect((await request(t.app).post('/api/passenger/promos/validate').set(p.h).send({ code: 'SAVE20', estimateFarePaise: 5000 })).body.error.code).toBe('PROMO_INVALID');
    expect(t.audit.logs.map((l) => l.action)).toEqual(expect.arrayContaining(['PROMO_CREATE', 'PROMO_DEACTIVATE']));
  });

  test('computeDiscount caps, floors and never exceeds the fare', () => {
    expect(computeDiscount({ type: 'PERCENT', value: 15, max_discount_paise: null, min_fare_paise: 0 }, 9999)).toBe(1499);
    expect(computeDiscount({ type: 'FLAT', value: 5000, max_discount_paise: null, min_fare_paise: 0 }, 3000)).toBe(3000);
    expect(computeDiscount({ type: 'FLAT', value: 500, max_discount_paise: null, min_fare_paise: 10000 }, 9000)).toBe(0);
    expect(computeDiscount({ type: 'PERCENT', value: 50, max_discount_paise: 100, min_fare_paise: 0 }, 9000)).toBe(100);
  });

  test('booking validates promo; completion discounts the FINAL fare before the wallet is charged; redeemed once', async () => {
    const t = await setup();
    const a = await t.admin();
    const p = await t.login('passenger', 'p1');
    const c = await t.captain('c1');
    await request(t.app).post('/api/admin/promos').set(a.h).send({ code: 'RIDE20', type: 'PERCENT', value: 20, maxDiscountPaise: 2000, minFarePaise: 6000 });

    const q = (await request(t.app).post('/api/passenger/fare/estimate').set(p.h).send({ pickup: PICKUP, drop: DROP })).body.data;
    const bad = await request(t.app).post('/api/passenger/rides').set(p.h).send({ quoteToken: q.quoteToken, paymentMethod: 'CASH', promoCode: 'WRONG1' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatchObject({ code: 'PROMO_INVALID', message: expect.any(String) });
    const booked = await request(t.app).post('/api/passenger/rides').set(p.h).send({ quoteToken: q.quoteToken, paymentMethod: 'CASH', promoCode: 'ride20' });
    expect(booked.status).toBe(201);
    expect(t.rideRepo._rides.find((r) => r.public_id === booked.body.data.id).promo_id).toBe(t.features.promoRepo._promos[0].id);
    await request(t.app).post(`/api/passenger/rides/${booked.body.data.id}/cancel`).set(p.h).send({});

    await t.payRepo.applyWalletEntry({ userId: p.user.id, direction: 'CREDIT', amountPaise: 50000, reason: 'TOPUP', refType: 'TEST', refId: 'seed' });
    const r = await t.ride(p, c, { status: 'STARTED', method: 'WALLET', extra: { promo_id: t.features.promoRepo._promos[0].id } });
    const done = await request(t.app).post(`/api/captain/rides/${r.public_id}/complete`).set(c.h);
    expect(done.status).toBe(200);
    const gross = computeFare(CFG, 6200, 900).totalPaise;
    const discount = Math.min(Math.floor(gross * 0.2), 2000);
    expect(done.body.data).toMatchObject({ status: 'COMPLETED', finalFarePaise: gross - discount, discountPaise: discount });
    expect(t.features.promoRepo._redemptions).toEqual([expect.objectContaining({ ride_id: r.id, user_id: p.user.id, discount_paise: discount })]);
    expect((await t.payRepo.getWallet(p.user.id)).balancePaise).toBe(50000 - (gross - discount)); // wallet charged the discounted fare
    expect(t.rideRepo._rides.find((x) => x.id === r.id).payment_status).toBe('PAID');
    expect((await request(t.app).get(`/api/passenger/rides/${r.public_id}`).set(p.h)).body.data.discountPaise).toBe(discount);

    // per-user limit (1) is now used up
    expect((await request(t.app).post('/api/passenger/promos/validate').set(p.h).send({ code: 'RIDE20', estimateFarePaise: 9000 })).body.error.code).toBe('PROMO_INVALID');
  });
});

describe('scheduled rides', () => {
  test('validation, limits, list, cancel and owner checks', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const p2 = await t.login('passenger', 'p2');
    const at = (ms) => new Date(t.clock.now() + ms).toISOString();
    const body = (ms) => ({ pickup: PICKUP, drop: DROP, paymentMethod: 'CASH', pickupAt: at(ms) });
    expect((await request(t.app).post('/api/passenger/scheduled-rides').set(p.h).send(body(10 * MIN))).body.error.code).toBe('INVALID_PICKUP_TIME');
    expect((await request(t.app).post('/api/passenger/scheduled-rides').set(p.h).send(body(8 * 86400000))).body.error.code).toBe('INVALID_PICKUP_TIME');
    expect((await request(t.app).post('/api/passenger/scheduled-rides').set(p.h).send({ ...body(60 * MIN), promoCode: 'NOPE99' })).body.error.code).toBe('PROMO_INVALID');

    const ids = [];
    for (let i = 0; i < 3; i++) {
      const r = await request(t.app).post('/api/passenger/scheduled-rides').set(p.h).send(body((60 + i) * MIN));
      expect(r.status).toBe(201);
      ids.push(r.body.data.id);
    }
    expect((await request(t.app).post('/api/passenger/scheduled-rides').set(p.h).send(body(90 * MIN))).body.error.code).toBe('SCHEDULE_LIMIT');
    const list = (await request(t.app).get('/api/passenger/scheduled-rides').set(p.h)).body.data;
    expect(list).toHaveLength(3);
    expect(list[0]).toEqual({ id: expect.any(String), pickup: PICKUP, drop: DROP, stops: [], paymentMethod: 'CASH', pickupAt: expect.any(String), status: 'SCHEDULED', rideId: null, failReason: null });

    expect((await request(t.app).delete(`/api/passenger/scheduled-rides/${ids[0]}`).set(p2.h)).status).toBe(404);
    const del = await request(t.app).delete(`/api/passenger/scheduled-rides/${ids[0]}`).set(p.h);
    expect(del.body.data.status).toBe('CANCELLED');
    expect((await request(t.app).delete(`/api/passenger/scheduled-rides/${ids[0]}`).set(p.h)).status).toBe(409);
    expect((await request(t.app).post('/api/passenger/scheduled-rides').set(p.h).send(body(90 * MIN))).status).toBe(201); // slot freed
  });

  test('dispatcher books due rides on the manual clock; failure is marked with a reason', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const at = (ms) => new Date(t.clock.now() + ms).toISOString();
    const first = (await request(t.app).post('/api/passenger/scheduled-rides').set(p.h).send({ pickup: PICKUP, drop: DROP, paymentMethod: 'CASH', pickupAt: at(40 * MIN) })).body.data;
    const second = (await request(t.app).post('/api/passenger/scheduled-rides').set(p.h).send({ pickup: PICKUP, drop: DROP, paymentMethod: 'WALLET', pickupAt: at(45 * MIN) })).body.data;

    t.container.scheduledDispatcher.start();
    await t.clock.advance(20 * MIN); // not due yet (lead 10 min)
    expect(t.rideRepo._rides).toHaveLength(0);
    await t.clock.advance(11 * MIN); // first due at +30
    const rows = (await request(t.app).get('/api/passenger/scheduled-rides').set(p.h)).body.data;
    const f = rows.find((r) => r.id === first.id);
    expect(f).toMatchObject({ status: 'DISPATCHED', rideId: expect.any(String) });
    expect(t.rideRepo._rides.find((r) => r.public_id === f.rideId)).toMatchObject({ passenger_id: p.user.id, payment_method: 'CASH' });
    expect(t.notifier.events).toContainEqual({ to: `user:${p.user.id}`, event: 'scheduled:update', payload: { id: first.id, status: 'DISPATCHED', rideId: f.rideId } });

    await t.clock.advance(6 * MIN); // second due, but the wallet is empty -> same booking checks as a manual ride
    const s = (await request(t.app).get('/api/passenger/scheduled-rides').set(p.h)).body.data.find((r) => r.id === second.id);
    expect(s).toMatchObject({ status: 'FAILED', rideId: null, failReason: expect.stringContaining('Wallet balance is too low') });
    expect(t.notifier.events).toContainEqual({ to: `user:${p.user.id}`, event: 'scheduled:update', payload: { id: second.id, status: 'FAILED', rideId: null } });
    t.container.scheduledDispatcher.stop();
    await t.clock.advance(5 * MIN);
    expect(t.rideRepo._rides.filter((r) => r.passenger_id === p.user.id)).toHaveLength(1); // never double-booked
  });
});

describe('SOS', () => {
  test('participants only, active statuses only, max 3; admin list/resolve; dashboard count', async () => {
    const t = await setup();
    const a = await t.admin();
    const p = await t.login('passenger', 'p1');
    const p2 = await t.login('passenger', 'p2');
    const c = await t.captain('c1');
    const c2 = await t.captain('c2');
    const r = await t.ride(p, c, { status: 'STARTED' });

    expect((await request(t.app).post(`/api/passenger/rides/${r.public_id}/sos`).set(p2.h).send({})).status).toBe(404);
    expect((await request(t.app).post(`/api/captain/rides/${r.public_id}/sos`).set(c2.h).send({})).status).toBe(404);
    expect((await request(t.app).post(`/api/passenger/rides/${r.public_id}/sos`).set(p.h).send({ lat: 19 })).status).toBe(400);
    const s1 = await request(t.app).post(`/api/passenger/rides/${r.public_id}/sos`).set(p.h).send({ lat: 19.08, lng: 72.88 });
    expect(s1.status).toBe(201);
    expect(s1.body.data).toEqual({ id: expect.any(String) });
    expect((await request(t.app).post(`/api/captain/rides/${r.public_id}/sos`).set(c.h).send({})).status).toBe(201);
    expect((await request(t.app).post(`/api/passenger/rides/${r.public_id}/sos`).set(p.h).send({})).status).toBe(201);
    expect((await request(t.app).post(`/api/passenger/rides/${r.public_id}/sos`).set(p.h).send({})).body.error.code).toBe('SOS_LIMIT');
    expect(t.audit.logs.filter((l) => l.action === 'SOS_RAISED')).toHaveLength(3);

    const searching = await t.ride(p2, null, { status: 'SEARCHING' });
    expect((await request(t.app).post(`/api/passenger/rides/${searching.public_id}/sos`).set(p2.h).send({})).body.error.code).toBe('RIDE_NOT_ACTIVE');

    expect((await request(t.app).get('/api/admin/sos').set(p.h)).status).toBe(401);
    const list = (await request(t.app).get('/api/admin/sos?status=OPEN').set(a.h)).body.data;
    expect(list).toHaveLength(3);
    const mine = list.find((x) => x.id === s1.body.data.id);
    expect(mine).toMatchObject({ rideId: r.public_id, status: 'OPEN', lat: 19.08, lng: 72.88, user: { name: 'p1', email: 'p1@gmail.com', role: 'PASSENGER' }, createdAt: expect.anything() });
    expect((await request(t.app).get('/api/admin/dashboard').set(a.h)).body.data.openSosCount).toBe(3);

    const res = await request(t.app).post(`/api/admin/sos/${mine.id}/resolve`).set(a.h).send({ note: 'Called passenger, all fine' });
    expect(res.body.data).toEqual({ id: mine.id, status: 'RESOLVED' });
    expect((await request(t.app).post(`/api/admin/sos/${mine.id}/resolve`).set(a.h).send({})).status).toBe(409);
    expect((await request(t.app).get('/api/admin/sos?status=OPEN').set(a.h)).body.data).toHaveLength(2);
    expect((await request(t.app).get('/api/admin/dashboard').set(a.h)).body.data.openSosCount).toBe(2);
    expect(t.audit.logs.some((l) => l.action === 'SOS_RESOLVE')).toBe(true);
  });
});

describe('trip sharing', () => {
  test('owner creates a token; public view leaks no PII; revoke and expiry -> 404', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const p2 = await t.login('passenger', 'p2');
    const c = await t.captain('c1');
    t.repo._users.find((u) => u.id === c.user.id).name = 'Ravi Kumar';
    const r = await t.ride(p, c, { status: 'ACCEPTED' });

    expect((await request(t.app).post(`/api/passenger/rides/${r.public_id}/share`).set(p2.h)).status).toBe(404);
    expect((await request(t.app).post(`/api/captain/rides/${r.public_id}/share`).set(c.h)).status).toBe(404);
    const sh = await request(t.app).post(`/api/passenger/rides/${r.public_id}/share`).set(p.h);
    expect(sh.status).toBe(201);
    expect(sh.body.data).toEqual({ token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), expiresAt: null });
    const token = sh.body.data.token;
    expect(t.features.safetyRepo._shares[0].token_hash).toBe(crypto.createHash('sha256').update(token).digest('hex'));
    expect(JSON.stringify(t.features.safetyRepo._shares)).not.toContain(token);

    await t.container.rideService.captainLocation({ id: c.user.id }, { lat: 19.077, lng: 72.8777, ts: t.clock.now() });
    const pub = await request(t.app).get(`/api/public/share/${token}`);
    expect(pub.status).toBe(200);
    expect(pub.body.data).toMatchObject({
      status: 'ACCEPTED', captainFirstName: 'Ravi', vehicle: { model: 'Tata Tigor EV', plate: expect.any(String), color: 'White' },
      pickup: PICKUP, drop: DROP,
    });
    expect(Object.keys(pub.body.data).sort()).toEqual(['captainFirstName', 'drop', 'location', 'pickup', 'status', 'updatedAt', 'vehicle']);
    const raw = JSON.stringify(pub.body);
    for (const leak of ['@gmail.com', 'otp', 'phone', 'Kumar', 'p1', r.public_id]) expect(raw).not.toContain(leak);

    // regenerating revokes the old link
    const sh2 = (await request(t.app).post(`/api/passenger/rides/${r.public_id}/share`).set(p.h)).body.data.token;
    expect((await request(t.app).get(`/api/public/share/${token}`)).status).toBe(404);
    expect((await request(t.app).get(`/api/public/share/${sh2}`)).status).toBe(200);
    expect((await request(t.app).delete(`/api/passenger/rides/${r.public_id}/share`).set(p.h)).status).toBe(200);
    const gone = await request(t.app).get(`/api/public/share/${sh2}`);
    expect(gone.status).toBe(404);
    expect(gone.body.error.code).toBe('SHARE_NOT_FOUND');
    expect((await request(t.app).get('/api/public/share/not-a-token')).status).toBe(404);

    // expiry: 1 h after the ride ends
    const sh3 = (await request(t.app).post(`/api/passenger/rides/${r.public_id}/share`).set(p.h)).body.data.token;
    Object.assign(t.rideRepo._rides.find((x) => x.id === r.id), { status: 'COMPLETED', completed_at: new Date(t.clock.now()) });
    await t.clock.advance(30 * MIN);
    const late = (await request(t.app).get(`/api/public/share/${sh3}`)).body.data;
    expect(late).toMatchObject({ status: 'COMPLETED', location: null });
    await t.clock.advance(31 * MIN);
    expect((await request(t.app).get(`/api/public/share/${sh3}`)).status).toBe(404);
    const done = await t.ride(p, c, { status: 'COMPLETED' });
    expect((await request(t.app).post(`/api/passenger/rides/${done.public_id}/share`).set(p.h)).body.error.code).toBe('RIDE_NOT_ACTIVE');
  });
});

describe('referrals', () => {
  test('code is lazy and stable; apply rules; reward credited to both once on first completed ride', async () => {
    const t = await setup();
    const p1 = await t.login('passenger', 'p1');
    const p2 = await t.login('passenger', 'p2');
    const p3 = await t.login('passenger', 'p3');
    const c = await t.captain('c1');

    const s1 = (await request(t.app).get('/api/passenger/referral').set(p1.h)).body.data;
    expect(s1).toEqual({ code: expect.stringMatching(/^[A-Z2-9]{8}$/), rewardPaise: 5000, referredCount: 0, earnedPaise: 0 });
    expect((await request(t.app).get('/api/passenger/referral').set(p1.h)).body.data.code).toBe(s1.code);
    const own = await request(t.app).get('/api/passenger/referral').set(p2.h);

    expect((await request(t.app).post('/api/passenger/referral/apply').set(p1.h).send({ code: s1.code })).body.error.code).toBe('REFERRAL_INVALID'); // own
    expect((await request(t.app).post('/api/passenger/referral/apply').set(p2.h).send({ code: 'ZZZZZZZZ' })).body.error.code).toBe('REFERRAL_INVALID');
    expect((await request(t.app).post('/api/passenger/referral/apply').set(p2.h).send({ code: s1.code.toLowerCase() })).body.data).toEqual({ ok: true });
    expect((await request(t.app).post('/api/passenger/referral/apply').set(p2.h).send({ code: own.body.data.code })).status).toBe(409); // once

    // p3 already has a completed ride -> not eligible
    await t.ride(p3, c, { status: 'COMPLETED' });
    expect((await request(t.app).post('/api/passenger/referral/apply').set(p3.h).send({ code: s1.code })).body.error.code).toBe('REFERRAL_INVALID');

    const r = await t.ride(p2, c, { status: 'STARTED' });
    expect((await request(t.app).post(`/api/captain/rides/${r.public_id}/complete`).set(c.h)).status).toBe(200);
    expect((await t.payRepo.getWallet(p1.user.id)).balancePaise).toBe(5000);
    expect((await t.payRepo.getWallet(p2.user.id)).balancePaise).toBe(5000);

    // replayed hook and later rides never pay again
    await t.container.referralService.onRideCompleted(t.rideRepo._rides.find((x) => x.id === r.id));
    const r2 = await t.ride(p2, c, { status: 'STARTED' });
    await request(t.app).post(`/api/captain/rides/${r2.public_id}/complete`).set(c.h);
    expect((await t.payRepo.getWallet(p1.user.id)).balancePaise).toBe(5000);
    expect((await t.payRepo.getWallet(p2.user.id)).balancePaise).toBe(5000);
    expect(t.payRepo._txns.filter((x) => x.reason === 'REFERRAL')).toHaveLength(2);
    expect((await request(t.app).get('/api/passenger/referral').set(p1.h)).body.data).toMatchObject({ referredCount: 1, earnedPaise: 5000 });
  });

  test('apply window closes 7 days after signup; creditReward is guarded', async () => {
    const t = await setup();
    const p1 = await t.login('passenger', 'p1');
    const p2 = await t.login('passenger', 'p2');
    const code = (await request(t.app).get('/api/passenger/referral').set(p1.h)).body.data.code;
    t.repo._users.find((u) => u.id === p2.user.id).created_at = new Date(t.clock.now() - 8 * 86400000);
    expect((await request(t.app).post('/api/passenger/referral/apply').set(p2.h).send({ code })).body.error.code).toBe('REFERRAL_INVALID');
    expect(() => t.payRepo.creditReward({ userId: p1.user.id, amountPaise: 100, reason: 'TOPUP', refType: 'x', refId: 'y' })).toThrow();
  });
});

describe('in-ride chat (service + REST)', () => {
  test('participants only, active statuses only, trimmed 1-500, broadcast to ride room, ascending history', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const p2 = await t.login('passenger', 'p2');
    const c = await t.captain('c1');
    const r = await t.ride(p, c, { status: 'ACCEPTED' });
    const chat = t.container.chatService;
    const P = { id: p.user.id, role: 'PASSENGER' };
    const C = { id: c.user.id, role: 'CAPTAIN' };

    expect(await chat.send({ id: p2.user.id, role: 'PASSENGER' }, r.public_id, 'hi')).toEqual({ ok: false, error: 'NOT_FOUND' });
    expect(await chat.send(P, r.public_id, '   ')).toEqual({ ok: false, error: 'INVALID_PAYLOAD' });
    expect(await chat.send(P, r.public_id, 'x'.repeat(501))).toEqual({ ok: false, error: 'INVALID_PAYLOAD' });
    const a1 = await chat.send(P, r.public_id, '  I am at gate 2\u0007 ');
    expect(a1).toEqual({ ok: true, message: { id: expect.any(Number), rideId: r.public_id, senderRole: 'PASSENGER', body: 'I am at gate 2', createdAt: expect.any(String) } });
    expect(t.notifier.last('chat:message', `ride:${r.public_id}`).payload).toEqual(a1.message);
    await t.clock.advance(1000);
    await chat.send(C, r.public_id, 'Coming');

    const hist = await request(t.app).get(`/api/passenger/rides/${r.public_id}/messages`).set(p.h);
    expect(hist.body.data.map((m) => [m.senderRole, m.body])).toEqual([['PASSENGER', 'I am at gate 2'], ['CAPTAIN', 'Coming']]);
    expect((await request(t.app).get(`/api/captain/rides/${r.public_id}/messages`).set(c.h)).body.data).toHaveLength(2);
    expect((await request(t.app).get(`/api/passenger/rides/${r.public_id}/messages`).set(p2.h)).status).toBe(404);

    t.rideRepo._rides.find((x) => x.id === r.id).status = 'COMPLETED';
    expect(await chat.send(P, r.public_id, 'thanks')).toEqual({ ok: false, error: 'NOT_FOUND' }); // ride room closed
    const s = await t.ride(p2, null, { status: 'SEARCHING' });
    expect(await chat.send({ id: p2.user.id, role: 'PASSENGER' }, s.public_id, 'hello?')).toEqual({ ok: false, error: 'RIDE_NOT_ACTIVE' });
    expect((await request(t.app).get(`/api/passenger/rides/${r.public_id}/messages`).set(p.h)).body.data).toHaveLength(2); // history stays readable
  });
});
