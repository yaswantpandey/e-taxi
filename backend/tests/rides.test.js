'use strict';
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
const { loadConfig } = require('../src/config');
const { createApp } = require('../src/app');
const { buildContainer } = require('../src/container');
const { haversineM } = require('../src/modules/maps/service');
const { createRideOtp } = require('../src/modules/rides/otp');
const { createMemoryRepo, createFakeGoogle, fakeIdToken } = require('./helpers/memoryRepo');
const { createMemoryCaptainRepo } = require('./helpers/memoryCaptainRepo');
const { createMemoryRideRepo, createManualClock, createRecordingNotifier } = require('./helpers/memoryRideRepo');
const { createMemoryPayRepo, createFakeRazorpay } = require('./helpers/memoryPayRepo');
const { createMemoryFeatureRepos } = require('./helpers/memoryFeatureRepos');

const key = () => crypto.randomBytes(32).toString('base64');
const config = loadConfig({
  NODE_ENV: 'test', DB_USER: 'u', DB_PASSWORD: 'p', DB_NAME: 'd',
  JWT_ACCESS_SECRET: key(), DATA_ENCRYPTION_KEY: key(), SIGNED_URL_SECRET: key(), CSRF_SECRET: key(),
  GOOGLE_CLIENT_IDS: 'a.apps.googleusercontent.com',
  NOMINATIM_BASE_URL: 'https://n.example', OSRM_BASE_URL: 'https://o.example', MAPS_USER_AGENT: 'E-Taxi test',
  UPLOAD_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'etaxi-r-')), OFFER_TIMEOUT_SEC: '20', MATCH_RADIUS_M: '5000',
});
const CFG = { id: 3, base_fare_paise: 3000, per_km_paise: 1200, per_min_paise: 150, min_fare_paise: 5000, cancellation_fee_paise: 2000, free_cancel_window_sec: 120, currency: 'INR' };

const PICKUP = { lat: 19.076, lng: 72.8777, address: 'CST, Mumbai' };
const DROP = { lat: 19.1197, lng: 72.8468, address: 'Andheri, Mumbai' };
const near = (p, dLat) => ({ lat: Number((p.lat + dLat).toFixed(6)), lng: p.lng }); // dLat 0.009 ≈ 1 km

async function setup() {
  const clock = createManualClock();
  const notifier = createRecordingNotifier();
  const repo = createMemoryRepo();
  const captainRepo = createMemoryCaptainRepo(repo);
  const rideRepo = createMemoryRideRepo({ authRepo: repo, captainRepo, now: clock.now });
  const router = { route: async (a, b) => { const d = haversineM(a, b) * 1.2 + 10; return { distanceM: Math.round(d), durationS: Math.round(d / 7), polyline: 'enc' }; } };
  const payRepo = createMemoryPayRepo({ rideRepo });
  const container = buildContainer(config, {
    repo, captainRepo, rideRepo, notifier, now: clock.now, scheduler: clock.scheduler,
    payRepo, razorpay: createFakeRazorpay(), ...createMemoryFeatureRepos({ authRepo: repo, rideRepo, captainRepo, payRepo }),
    verifyGoogle: createFakeGoogle(), audit: { record: async () => {} }, router, geocoder: {},
    fareRepo: { getActiveConfig: async () => CFG, getConfigById: async () => CFG },
  });
  const app = createApp(config, container);

  async function login(role, sub) {
    const d = (await request(app).post(`/api/${role}/auth/google`).send({ idToken: fakeIdToken(sub, `${sub}@gmail.com`), client: 'MOBILE' })).body.data;
    const user = repo._users.find((u) => u.google_sub === sub);
    return { token: d.accessToken, user, h: { Authorization: `Bearer ${d.accessToken}` } };
  }
  async function captainAt(sub, loc, vehicleNumber) {
    const c = await login('captain', sub);
    await captainRepo.upsertVehicle(c.user.id, { vehicleNumber, model: 'Tata Nexon EV', evType: 'BEV', seats: 4 });
    captainRepo._profiles.get(c.user.id) || (await captainRepo.getProfile(c.user.id));
    Object.assign(captainRepo._profiles.get(c.user.id), { approval_status: 'APPROVED' });
    const r = await request(app).post('/api/captain/availability').set(c.h).send({ online: true, ...loc });
    expect(r.status).toBe(200);
    c.loc = loc;
    // Seed the anti-spoof guard with a first fix.
    await container.rideService.captainLocation({ id: c.user.id }, { ...loc, ts: clock.now() });
    return c;
  }
  async function quote(p, from = PICKUP, to = DROP) {
    return (await request(app).post('/api/passenger/fare/estimate').set(p.h).send({ pickup: from, drop: to })).body.data;
  }
  async function book(p, method = 'CASH') {
    const q = await quote(p);
    return request(app).post('/api/passenger/rides').set(p.h).send({ quoteToken: q.quoteToken, paymentMethod: method });
  }
  const offerFor = (c) => notifier.events.filter((e) => e.event === 'offer:new' && e.to === `user:${c.user.id}`).pop();
  // Drive the captain physically (fix every ~5 s at ~36 km/h) so the guard accepts it.
  async function drive(c, to) {
    let cur = c.loc;
    for (let i = 0; i < 1000 && haversineM(cur, to) > 30; i++) {
      const d = haversineM(cur, to);
      const f = Math.min(1, 50 / d);
      cur = { lat: cur.lat + (to.lat - cur.lat) * f, lng: cur.lng + (to.lng - cur.lng) * f };
      await clock.advance(5000);
      const r = await container.rideService.captainLocation({ id: c.user.id }, { ...cur, ts: clock.now() });
      expect(r.ok).toBe(true);
    }
    c.loc = cur;
  }
  return { app, clock, notifier, container, repo, captainRepo, rideRepo, login, captainAt, quote, book, offerFor, drive };
}

describe('booking', () => {
  test('requires a valid own quote; client cannot set fare; one active ride per passenger', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const p2 = await t.login('passenger', 'p2');
    const q = await t.quote(p);

    expect((await request(t.app).post('/api/passenger/rides').set(p.h).send({ quoteToken: q.quoteToken, paymentMethod: 'CASH', fare: 1 })).status).toBe(400);
    expect((await request(t.app).post('/api/passenger/rides').set(p.h).send({ quoteToken: q.quoteToken, paymentMethod: 'BITCOIN' })).status).toBe(400);
    // Someone else's quote is rejected.
    expect((await request(t.app).post('/api/passenger/rides').set(p2.h).send({ quoteToken: q.quoteToken, paymentMethod: 'CASH' })).status).toBe(409);

    const r = await request(t.app).post('/api/passenger/rides').set(p.h).send({ quoteToken: q.quoteToken, paymentMethod: 'CASH' });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ status: 'SEARCHING', estFarePaise: q.fare.totalPaise, paymentMethod: 'CASH' });
    expect(r.body.data.otp).toBeUndefined();

    const again = await request(t.app).post('/api/passenger/rides').set(p.h).send({ quoteToken: q.quoteToken, paymentMethod: 'CASH' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ACTIVE_RIDE_EXISTS');
  });

  test('captain token cannot book; passenger cannot hit captain ride actions', async () => {
    const t = await setup();
    const c = await t.login('captain', 'c1');
    const p = await t.login('passenger', 'p1');
    expect((await request(t.app).post('/api/passenger/rides').set(c.h).send({ quoteToken: 'a.b.c'.repeat(5), paymentMethod: 'CASH' })).status).toBe(401);
    expect((await request(t.app).post('/api/captain/offers/1/accept').set(p.h)).status).toBe(401);
  });
});

describe('matching: nearest first, 20 s timeout, sequential fallback', () => {
  test('offers go nearest → next on timeout → next on reject → NO_CAPTAIN', async () => {
    const t = await setup();
    const far = await t.captainAt('cFar', near(PICKUP, 0.03), 'MH01AA0003'); // ~3.3 km
    const mid = await t.captainAt('cMid', near(PICKUP, 0.018), 'MH01AA0002'); // ~2 km
    const close = await t.captainAt('cNear', near(PICKUP, 0.005), 'MH01AA0001'); // ~550 m
    await t.captainAt('cOut', near(PICKUP, 0.08), 'MH01AA0009'); // ~9 km, outside 5 km radius
    const p = await t.login('passenger', 'p1');

    const ride = (await t.book(p)).body.data;
    const o1 = t.offerFor(close);
    expect(o1.payload).toMatchObject({ rideId: ride.id, timeoutSec: 20, estFarePaise: ride.estFarePaise });
    expect(t.offerFor(mid)).toBeUndefined();

    // Captain's current offer endpoint shows it; another captain can't see or accept it.
    expect((await request(t.app).get('/api/captain/offers/current').set(close.h)).body.data.offer.offerId).toBe(o1.payload.offerId);
    expect((await request(t.app).post(`/api/captain/offers/${o1.payload.offerId}/accept`).set(mid.h)).status).toBe(404);

    await t.clock.advance(20000); // timeout
    expect(t.notifier.last('offer:expired', `user:${close.user.id}`)).toBeTruthy();
    const o2 = t.offerFor(mid);
    expect(o2).toBeTruthy();
    expect((await request(t.app).post(`/api/captain/offers/${o1.payload.offerId}/accept`).set(close.h)).status).toBe(409); // expired

    expect((await request(t.app).post(`/api/captain/offers/${o2.payload.offerId}/reject`).set(mid.h)).status).toBe(200);
    const o3 = t.offerFor(far);
    expect(o3).toBeTruthy(); // immediately, no 20 s wait

    await t.clock.advance(20000);
    // Out-of-radius captain never gets an offer; system keeps retrying, then gives up.
    expect(t.notifier.last('ride:searching')).toBeTruthy();
    await t.clock.advance(3 * 60 * 1000);
    const final = await request(t.app).get(`/api/passenger/rides/${ride.id}`).set(p.h);
    expect(final.body.data.status).toBe('NO_CAPTAIN');
    expect(t.rideRepo._offers.map((o) => o.captain_id)).toEqual([close.user.id, mid.user.id, far.user.id]);
  });

  test('concurrent double accept: exactly one wins; offline/unapproved captains are skipped', async () => {
    const t = await setup();
    const c = await t.captainAt('c1', near(PICKUP, 0.005), 'MH01AA0001');
    const off = await t.captainAt('c2', near(PICKUP, 0.001), 'MH01AA0002');
    await request(t.app).post('/api/captain/availability').set(off.h).send({ online: false });
    const p = await t.login('passenger', 'p1');
    await t.book(p);
    expect(t.offerFor(off)).toBeUndefined();
    const o = t.offerFor(c);
    const [a, b] = await Promise.all([
      request(t.app).post(`/api/captain/offers/${o.payload.offerId}/accept`).set(c.h),
      request(t.app).post(`/api/captain/offers/${o.payload.offerId}/accept`).set(c.h),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(t.clock.pending()).toBe(0); // timeout timer cleared after accept
  });
});

describe('ride lifecycle: accept → arrive (geo-checked) → start (OTP) → complete', () => {
  async function accepted(t) {
    const c = await t.captainAt('c1', near(PICKUP, 0.005), 'MH01AA0001');
    const p = await t.login('passenger', 'p1');
    const ride = (await t.book(p)).body.data;
    const o = t.offerFor(c);
    const acc = await request(t.app).post(`/api/captain/offers/${o.payload.offerId}/accept`).set(c.h);
    expect(acc.status).toBe(200);
    return { c, p, ride, acc };
  }

  test('full happy path with views, OTP, IDOR protection and fare = estimate', async () => {
    const t = await setup();
    const { c, p, ride, acc } = await accepted(t);

    // Captain sees passenger first name only, never the OTP.
    expect(acc.body.data.passenger).toEqual({ name: 'p1@gmail.com'.split('@')[0], rating: null }); // first name + rating only
    expect(acc.body.data.otp).toBeUndefined();
    // Passenger sees captain + vehicle + OTP + ETA notification.
    const pv = (await request(t.app).get(`/api/passenger/rides/${ride.id}`).set(p.h)).body.data;
    expect(pv).toMatchObject({ status: 'ACCEPTED', captain: { vehicle: { number: 'MH01AA0001' } } });
    expect(pv.otp).toMatch(/^\d{4}$/);
    expect(t.notifier.last('ride:update', `user:${p.user.id}`).payload).toMatchObject({ status: 'ACCEPTED', etaS: expect.any(Number) });

    // IDOR: other passenger / other captain get 404.
    const p2 = await t.login('passenger', 'p2');
    const c2 = await t.login('captain', 'c2');
    expect((await request(t.app).get(`/api/passenger/rides/${ride.id}`).set(p2.h)).status).toBe(404);
    expect((await request(t.app).post(`/api/captain/rides/${ride.id}/arrived`).set(c2.h)).status).toBe(404);
    expect((await request(t.app).post(`/api/passenger/rides/${ride.id}/cancel`).set(p2.h).send({})).status).toBe(404);

    // Can't skip steps, can't "arrive" from 550 m away.
    expect((await request(t.app).post(`/api/captain/rides/${ride.id}/start`).set(c.h).send({ otp: pv.otp })).status).toBe(409);
    const far = await request(t.app).post(`/api/captain/rides/${ride.id}/arrived`).set(c.h);
    expect(far.body.error.code).toBe('NOT_AT_PICKUP');

    await t.drive(c, PICKUP);
    expect((await request(t.app).post(`/api/captain/rides/${ride.id}/arrived`).set(c.h)).body.data.status).toBe('ARRIVED');

    const wrongOtp = pv.otp === '0000' ? '1111' : '0000';
    const bad = await request(t.app).post(`/api/captain/rides/${ride.id}/start`).set(c.h).send({ otp: wrongOtp });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details.attemptsLeft).toBe(4);
    expect((await request(t.app).post(`/api/captain/rides/${ride.id}/start`).set(c.h).send({ otp: pv.otp })).body.data.status).toBe('STARTED');
    expect((await request(t.app).get(`/api/passenger/rides/${ride.id}`).set(p.h)).body.data.otp).toBeUndefined(); // hidden once started

    // Passenger can't cancel a running trip; can't go offline mid-ride.
    expect((await request(t.app).post(`/api/passenger/rides/${ride.id}/cancel`).set(p.h).send({})).status).toBe(409);
    expect((await request(t.app).post('/api/captain/availability').set(c.h).send({ online: false })).status).toBe(409);

    t.notifier.clear();
    await t.drive(c, DROP);
    expect(t.notifier.events.some((e) => e.event === 'ride:location' && e.to === `ride:${ride.id}`)).toBe(true);

    const done = await request(t.app).post(`/api/captain/rides/${ride.id}/complete`).set(c.h);
    expect(done.body.data.status).toBe('COMPLETED');
    expect(done.body.data.finalFarePaise).toBe(ride.estFarePaise); // straight-line drive ≤ estimate → quoted fare
    expect(done.body.data.fareBreakdown.routeChanged).toBe(false);
    expect((await request(t.app).post(`/api/captain/rides/${ride.id}/complete`).set(c.h)).status).toBe(409); // terminal: no double-complete
  });

  test('OTP brute force: locked after 5 wrong attempts', async () => {
    const t = await setup();
    const { c, p, ride } = await accepted(t);
    const otp = (await request(t.app).get(`/api/passenger/rides/${ride.id}`).set(p.h)).body.data.otp;
    await t.drive(c, PICKUP);
    await request(t.app).post(`/api/captain/rides/${ride.id}/arrived`).set(c.h);
    const wrong = otp === '9999' ? '8888' : '9999';
    for (let i = 0; i < 5; i++) await request(t.app).post(`/api/captain/rides/${ride.id}/start`).set(c.h).send({ otp: wrong });
    const locked = await request(t.app).post(`/api/captain/rides/${ride.id}/start`).set(c.h).send({ otp });
    expect(locked.status).toBe(423);
  });

  test('big detour or drop elsewhere → fare recomputed at the pinned rates (still no surge)', async () => {
    const t = await setup();
    const { c, ride } = await accepted(t);
    const otp = createRideOtp(config.DATA_ENCRYPTION_KEY).forRide(ride.id);
    await t.drive(c, PICKUP);
    await request(t.app).post(`/api/captain/rides/${ride.id}/arrived`).set(c.h);
    await request(t.app).post(`/api/captain/rides/${ride.id}/start`).set(c.h).send({ otp });
    await t.drive(c, { lat: 19.09, lng: 72.95 }); // big detour east
    await t.drive(c, { lat: 19.16, lng: 72.86 }); // ends ~4.5 km past the drop
    const done = (await request(t.app).post(`/api/captain/rides/${ride.id}/complete`).set(c.h)).body.data;
    expect(done.fareBreakdown.routeChanged).toBe(true);
    expect(done.finalFarePaise).toBeGreaterThan(ride.estFarePaise);
    expect(done.fareBreakdown.rates.perKmPaise).toBe(CFG.per_km_paise);
  });
});

describe('cancellation rules', () => {
  test('searching: free, open offer withdrawn from captain', async () => {
    const t = await setup();
    const c = await t.captainAt('c1', near(PICKUP, 0.005), 'MH01AA0001');
    const p = await t.login('passenger', 'p1');
    const ride = (await t.book(p)).body.data;
    const r = await request(t.app).post(`/api/passenger/rides/${ride.id}/cancel`).set(p.h).send({ reason: 'Changed plans' });
    expect(r.body.data).toMatchObject({ status: 'CANCELLED', cancellationFeePaise: 0, cancelledBy: 'PASSENGER' });
    expect(t.notifier.last('offer:withdrawn', `user:${c.user.id}`)).toBeTruthy();
    expect(t.clock.pending()).toBe(0);
    // Passenger can book again right away.
    expect((await t.book(p)).status).toBe(201);
  });

  test('after accept: free inside the 120 s window, fee after; captain cancel never charges passenger', async () => {
    const t = await setup();
    const c = await t.captainAt('c1', near(PICKUP, 0.005), 'MH01AA0001');
    const p = await t.login('passenger', 'p1');

    let ride = (await t.book(p)).body.data;
    await request(t.app).post(`/api/captain/offers/${t.offerFor(c).payload.offerId}/accept`).set(c.h);
    await t.clock.advance(60 * 1000);
    expect((await request(t.app).post(`/api/passenger/rides/${ride.id}/cancel`).set(p.h).send({})).body.data.cancellationFeePaise).toBe(0);

    ride = (await t.book(p)).body.data;
    await request(t.app).post(`/api/captain/offers/${t.offerFor(c).payload.offerId}/accept`).set(c.h);
    await t.clock.advance(121 * 1000);
    expect((await request(t.app).post(`/api/passenger/rides/${ride.id}/cancel`).set(p.h).send({})).body.data.cancellationFeePaise).toBe(2000);
    // Empty wallet → fee recorded as dues, which block the next booking until cleared.
    expect((await t.book(p)).body.error.code).toBe('DUES_PENDING');
    await t.container.payRepo.applyWalletEntry({ userId: p.user.id, direction: 'CREDIT', amountPaise: 2000, reason: 'TOPUP', refType: 'TEST', refId: 'seed' });
    expect((await request(t.app).post('/api/passenger/wallet/dues/pay').set(p.h)).body.data.paidPaise).toBe(2000);

    ride = (await t.book(p)).body.data;
    await request(t.app).post(`/api/captain/offers/${t.offerFor(c).payload.offerId}/accept`).set(c.h);
    await t.clock.advance(10 * 60 * 1000);
    const cc = await request(t.app).post(`/api/captain/rides/${ride.id}/cancel`).set(c.h).send({ reason: 'Vehicle issue' });
    expect(cc.body.data).toMatchObject({ status: 'CANCELLED', cancelledBy: 'CAPTAIN', cancellationFeePaise: 0 });
    expect(t.notifier.last('ride:update', `user:${p.user.id}`).payload.status).toBe('CANCELLED');
  });
});

describe('nearby e-taxis for passengers', () => {
  test('returns coarse positions only, no captain identifiers', async () => {
    const t = await setup();
    await t.captainAt('c1', { lat: 19.081234, lng: 72.877765 }, 'MH01AA0001');
    const p = await t.login('passenger', 'p1');
    const r = await request(t.app).get('/api/passenger/nearby-captains').query({ lat: PICKUP.lat, lng: PICKUP.lng }).set(p.h);
    expect(r.body.data).toEqual({ count: 1, captains: [{ lat: 19.081, lng: 72.878 }] });
  });
});
