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
const { istBounds } = require('../src/lib/time');
const { haversineM } = require('../src/modules/maps/service');
const { createMemoryRepo, createFakeGoogle, fakeIdToken } = require('./helpers/memoryRepo');
const { createMemoryCaptainRepo } = require('./helpers/memoryCaptainRepo');
const { createMemoryRideRepo, createRecordingNotifier } = require('./helpers/memoryRideRepo');
const { createMemoryPayRepo, createFakeRazorpay } = require('./helpers/memoryPayRepo');
const { createMemoryTripsRepo, createMemoryAdminRepo, createMemoryAudit, createMemoryFareStore } = require('./helpers/memoryAdminRepo');
const { createMemoryFeatureRepos } = require('./helpers/memoryFeatureRepos');

const key = () => crypto.randomBytes(32).toString('base64');
const config = loadConfig({
  NODE_ENV: 'test', DB_USER: 'u', DB_PASSWORD: 'p', DB_NAME: 'd',
  JWT_ACCESS_SECRET: key(), DATA_ENCRYPTION_KEY: key(), SIGNED_URL_SECRET: key(), CSRF_SECRET: key(),
  GOOGLE_CLIENT_IDS: 'a.apps.googleusercontent.com',
  NOMINATIM_BASE_URL: 'https://n.example', OSRM_BASE_URL: 'https://o.example', MAPS_USER_AGENT: 'E-Taxi test',
  UPLOAD_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'etaxi-78-')),
});
const CFG = { id: 1, base_fare_paise: 3000, per_km_paise: 1200, per_min_paise: 150, min_fare_paise: 5000, cancellation_fee_paise: 2000, free_cancel_window_sec: 120, currency: 'INR' };
const PICKUP = { lat: 19.076, lng: 72.8777 };
const DROP = { lat: 19.1197, lng: 72.8468 };
let n = 0;
const idem = () => `k-${Date.now()}-${++n}-0123456789`;

async function setup() {
  const repo = createMemoryRepo();
  const captainRepo = createMemoryCaptainRepo(repo);
  const rideRepo = createMemoryRideRepo({ authRepo: repo, captainRepo });
  const payRepo = createMemoryPayRepo({ rideRepo });
  const tripsRepo = createMemoryTripsRepo({ authRepo: repo, captainRepo, rideRepo, payRepo });
  const audit = createMemoryAudit();
  const fareStore = createMemoryFareStore(CFG);
  const adminRepo = createMemoryAdminRepo({ authRepo: repo, captainRepo, rideRepo, payRepo, tripsRepo, audit, fareStore });
  const razorpay = createFakeRazorpay();
  const notifier = createRecordingNotifier();
  const router = { route: async (a, b) => { const d = haversineM(a, b) * 1.2; return { distanceM: Math.round(d), durationS: Math.round(d / 7), polyline: 'x' }; } };
  const container = buildContainer(config, {
    repo, captainRepo, rideRepo, payRepo, adminRepo, audit, razorpay, notifier,
    ...createMemoryFeatureRepos({ authRepo: repo, rideRepo, captainRepo, payRepo, tripsRepo }),
    verifyGoogle: createFakeGoogle(), router, geocoder: {}, fareRepo: fareStore.fareRepo,
  });
  const app = createApp(config, container);

  async function login(role, sub) {
    const d = (await request(app).post(`/api/${role}/auth/google`).send({ idToken: fakeIdToken(sub, `${sub}@gmail.com`), client: 'MOBILE' })).body.data;
    return { user: repo._users.find((u) => u.google_sub === sub), h: { Authorization: `Bearer ${d.accessToken}` }, refreshToken: d.refreshToken };
  }
  async function captain(sub) {
    const c = await login('captain', sub);
    await captainRepo.upsertVehicle(c.user.id, { vehicleNumber: `MH01AB${String(1000 + ++n).slice(-4)}`, model: 'Tata Tigor EV', evType: 'BEV', seats: 4 });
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
  async function ride(p, c, { status = 'COMPLETED', fare = 12800, method = 'CASH', completedAt = new Date(), paid = false } = {}) {
    const r = await rideRepo.createRide({
      public_id: crypto.randomUUID(), passenger_id: p.user.id, status: 'SEARCHING', pickup_lat: PICKUP.lat, pickup_lng: PICKUP.lng,
      drop_lat: DROP.lat, drop_lng: DROP.lng, pickup_address: 'CST', drop_address: 'Andheri', fare_config_id: 1,
      est_distance_m: 6200, est_duration_s: 900, est_fare_paise: fare, payment_method: method,
    });
    const row = rideRepo._rides.find((x) => x.id === r.id);
    Object.assign(row, { status, captain_id: c ? c.user.id : null, final_fare_paise: status === 'COMPLETED' ? fare : null, completed_at: status === 'COMPLETED' ? completedAt : null, cancelled_at: status === 'CANCELLED' ? new Date() : null,
      fare_breakdown: JSON.stringify({ basePaise: 3000, distancePaise: 7440, timePaise: 2250, subtotalPaise: 12690, minimumApplied: false, roundingPaise: 110, routeChanged: false }) });
    if (paid && method === 'CASH') await payRepo.markCashCollected({ ride: row });
    return row;
  }
  return { app, repo, captainRepo, rideRepo, payRepo, tripsRepo, audit, fareStore, razorpay, notifier, container, login, captain, admin, ride };
}

describe('Phase 7 — ratings', () => {
  test('passenger rates captain once; average updates; comment sanitized; captain rates passenger', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const p2 = await t.login('passenger', 'p2');
    const c = await t.captain('c1');
    const r1 = await t.ride(p, c);
    const r2 = await t.ride(p2, c);

    expect((await request(t.app).post(`/api/passenger/rides/${r1.public_id}/rating`).set(p.h).send({ stars: 6 })).status).toBe(400);
    expect((await request(t.app).post(`/api/passenger/rides/${r1.public_id}/rating`).set(p.h).send({ stars: 4.5 })).status).toBe(400);
    expect((await request(t.app).post(`/api/passenger/rides/${r1.public_id}/rating`).set(p2.h).send({ stars: 1 })).status).toBe(404); // not their ride

    expect((await request(t.app).post(`/api/passenger/rides/${r1.public_id}/rating`).set(p.h).send({ stars: 5, comment: 'Great\u0000 driver\u0007 <b>clean</b> car' })).status).toBe(201);
    expect((await request(t.app).post(`/api/passenger/rides/${r1.public_id}/rating`).set(p.h).send({ stars: 1 })).status).toBe(409); // once
    await request(t.app).post(`/api/passenger/rides/${r2.public_id}/rating`).set(p2.h).send({ stars: 4 });

    const got = (await request(t.app).get('/api/captain/ratings').set(c.h)).body.data;
    expect(got).toMatchObject({ average: 4.5, count: 2 });
    expect(got.items.find((i) => i.stars === 5).comment).toBe('Great driver <b>clean</b> car'); // control chars stripped; HTML stays text (React escapes)

    expect((await request(t.app).post(`/api/captain/rides/${r1.public_id}/rating`).set(c.h).send({ stars: 5 })).status).toBe(201);
    expect(t.tripsRepo._passengerProfiles.get(p.user.id)).toMatchObject({ rating_avg: 5, rating_count: 1 });
  });

  test('only completed rides, within 7 days', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const c = await t.captain('c1');
    const cancelled = await t.ride(p, c, { status: 'CANCELLED' });
    expect((await request(t.app).post(`/api/passenger/rides/${cancelled.public_id}/rating`).set(p.h).send({ stars: 3 })).status).toBe(409);
    const old = await t.ride(p, c, { completedAt: new Date(Date.now() - 8 * 86400000) });
    expect((await request(t.app).post(`/api/passenger/rides/${old.public_id}/rating`).set(p.h).send({ stars: 3 })).body.error.code).toBe('RATING_WINDOW_CLOSED');
  });
});

describe('Phase 7 — ride history and receipts', () => {
  test('own finished rides only, newest first, cursor pagination', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const p2 = await t.login('passenger', 'p2');
    const c = await t.captain('c1');
    const mine = [];
    for (let i = 0; i < 5; i++) mine.push(await t.ride(p, c));
    await t.ride(p2, c);
    await t.ride(p, c, { status: 'STARTED' }); // in progress: not in history

    const pg1 = (await request(t.app).get('/api/passenger/history?limit=3').set(p.h)).body.data;
    expect(pg1.items.map((i) => i.id)).toEqual([mine[4], mine[3], mine[2]].map((r) => r.public_id));
    expect(pg1.items[0]).toMatchObject({ canRate: true, canPay: true, farePaise: 12800 });
    const pg2 = (await request(t.app).get(`/api/passenger/history?limit=3&before=${pg1.nextCursor}`).set(p.h)).body.data;
    expect(pg2.items.map((i) => i.id)).toEqual([mine[1], mine[0]].map((r) => r.public_id));
    expect(pg2.nextCursor).toBeNull();
    // Captain history shows rides from both passengers.
    expect((await request(t.app).get('/api/captain/history').set(c.h)).body.data.items).toHaveLength(6);
  });

  test('receipt: breakdown, payments, no surge; IDOR blocked; not available mid-ride', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const p2 = await t.login('passenger', 'p2');
    const c = await t.captain('c1');
    const r = await t.ride(p, c, { paid: true });
    const rc = (await request(t.app).get(`/api/passenger/rides/${r.public_id}/receipt`).set(p.h)).body.data;
    expect(rc).toMatchObject({ totalPaise: 12800, surgeApplied: false, paymentStatus: 'PAID', vehicle: { fuelType: 'ELECTRIC' }, breakdown: { basePaise: 3000 } });
    expect(rc.receiptNo).toMatch(/^ET-[0-9A-F]{8}$/);
    expect(rc.payments).toEqual([expect.objectContaining({ method: 'CASH', amountPaise: 12800, status: 'CAPTURED' })]);
    expect((await request(t.app).get(`/api/passenger/rides/${r.public_id}/receipt`).set(p2.h)).status).toBe(404);
    const live = await t.ride(p, c, { status: 'STARTED' });
    expect((await request(t.app).get(`/api/passenger/rides/${live.public_id}/receipt`).set(p.h)).status).toBe(409);
  });
});

describe('Phase 7 — captain earnings', () => {
  test('IST period boundaries', () => {
    // 2026-10-14 (Wed) 20:00 UTC = 2026-10-15 (Thu) 01:30 IST
    const b = istBounds(Date.UTC(2026, 9, 14, 20, 0));
    expect(b.todayStart.toISOString()).toBe('2026-10-14T18:30:00.000Z'); // Thu 00:00 IST
    expect(b.weekStart.toISOString()).toBe('2026-10-11T18:30:00.000Z'); // Mon 12 Oct 00:00 IST
    expect(b.monthStart.toISOString()).toBe('2026-09-30T18:30:00.000Z'); // 1 Oct 00:00 IST
  });

  test('today / week / month / total buckets, unpaid and cash, per-trip list', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const c = await t.captain('c1');
    const c2 = await t.captain('c2');
    const b = istBounds(Date.now());
    await t.ride(p, c, { fare: 10000, paid: true });
    await t.ride(p, c, { fare: 20000, method: 'UPI' }); // unpaid
    await t.ride(p, c, { fare: 30000, completedAt: new Date(b.weekStart.getTime() - 1000), paid: true });
    await t.ride(p, c, { fare: 40000, completedAt: new Date(b.monthStart.getTime() - 86400000), paid: true });
    await t.ride(p, c2, { fare: 99900, paid: true }); // someone else's
    await t.ride(p, c, { status: 'CANCELLED' });

    const e = (await request(t.app).get('/api/captain/earnings').set(c.h)).body.data;
    expect(e.today).toEqual({ earningsPaise: 30000, trips: 2 });
    expect(e.total).toEqual({ earningsPaise: 100000, trips: 4 });
    expect(e.unpaidPaise).toBe(20000);
    expect(e.cashCollectedPaise).toBe(80000);
    expect(e.week.earningsPaise).toBeGreaterThanOrEqual(30000);
    expect(e.trips).toHaveLength(4);
    expect(e.trips.every((x) => x.farePaise !== 99900)).toBe(true);
    // Passengers cannot see earnings.
    expect((await request(t.app).get('/api/captain/earnings').set(p.h)).status).toBe(401);
  });
});

describe('Phase 8 — disputes, refunds and audit', () => {
  test('user raises dispute; admin resolves with partial wallet refund; everything audited', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const c = await t.captain('c1');
    const a = await t.admin();
    const r = await t.ride(p, c, { paid: true });

    expect((await request(t.app).post(`/api/passenger/rides/${r.public_id}/disputes`).set(p.h).send({ category: 'FARE', description: 'short' })).status).toBe(400);
    const d = (await request(t.app).post(`/api/passenger/rides/${r.public_id}/disputes`).set(p.h).send({ category: 'FARE', description: 'Driver took a much longer route than needed' })).body.data;
    expect(d.status).toBe('OPEN');
    expect((await request(t.app).post(`/api/passenger/rides/${r.public_id}/disputes`).set(p.h).send({ category: 'FARE', description: 'Second complaint about the same ride' })).status).toBe(409);

    const list = (await request(t.app).get('/api/admin/disputes?status=OPEN').set(a.h)).body.data.items;
    expect(list[0]).toMatchObject({ id: d.id, rideId: r.public_id, raisedBy: { role: 'PASSENGER' } });

    const payment = t.payRepo._payments.find((x) => x.ride_id === r.id);
    const k = idem();
    const res = await request(t.app).post(`/api/admin/disputes/${d.id}/resolve`).set(a.h).set('Idempotency-Key', k)
      .send({ status: 'RESOLVED', resolution: 'Route was longer; partial refund', refund: { paymentId: payment.public_id, amountPaise: 3000, destination: 'WALLET' } });
    expect(res.status).toBe(200);
    expect(res.body.data.refund).toMatchObject({ amountPaise: 3000, destination: 'WALLET', paymentStatus: 'PARTIALLY_REFUNDED' });
    expect((await t.payRepo.getWallet(p.user.id)).balancePaise).toBe(3000);
    expect((await request(t.app).post(`/api/admin/disputes/${d.id}/resolve`).set(a.h).set('Idempotency-Key', idem()).send({ status: 'REJECTED', resolution: 'Changed my mind' })).status).toBe(409);

    const mine = (await request(t.app).get('/api/passenger/disputes').set(p.h)).body.data.items;
    expect(mine[0]).toMatchObject({ status: 'RESOLVED', resolution: 'Route was longer; partial refund' });
    expect(t.audit.logs.map((l) => l.action)).toEqual(['PAYMENT_REFUND', 'DISPUTE_RESOLVE']);
  });

  test('refund rules: idempotent, capped at remaining, destination rules, full refund flips ride status', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const c = await t.captain('c1');
    const a = await t.admin();
    const r = await t.ride(p, c, { paid: true });
    const pay = t.payRepo._payments.find((x) => x.ride_id === r.id);
    const refund = (body, k = idem()) => request(t.app).post(`/api/admin/payments/${pay.public_id}/refund`).set(a.h).set('Idempotency-Key', k).send(body);

    expect((await request(t.app).post(`/api/admin/payments/${pay.public_id}/refund`).set(a.h).send({ amountPaise: 1000, destination: 'WALLET', reason: 'test' })).status).toBe(400); // no key
    expect((await refund({ amountPaise: 1000, destination: 'SOURCE', reason: 'cash cannot go to source' })).status).toBe(422);
    expect((await refund({ amountPaise: 999999, destination: 'WALLET', reason: 'too much' })).body.error.code).toBe('REFUND_EXCEEDS');

    const k = idem();
    const [x, y] = await Promise.all([refund({ amountPaise: 2800, destination: 'WALLET', reason: 'goodwill' }, k), refund({ amountPaise: 2800, destination: 'WALLET', reason: 'goodwill' }, k)]);
    expect([x.body.data.duplicate, y.body.data.duplicate].sort()).toEqual([false, true]);
    expect((await t.payRepo.getWallet(p.user.id)).balancePaise).toBe(2800); // credited once

    expect((await refund({ amountPaise: 10000, destination: 'WALLET', reason: 'rest' })).body.data.paymentStatus).toBe('REFUNDED');
    expect(t.rideRepo._rides.find((z) => z.id === r.id).payment_status).toBe('REFUNDED');
    expect((await refund({ amountPaise: 100, destination: 'WALLET', reason: 'again' })).status).toBe(409);
  });

  test('top-up refund goes back to source and debits the wallet; blocked if wallet already spent', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const a = await t.admin();
    const o = (await request(t.app).post('/api/passenger/wallet/topups').set(p.h).set('Idempotency-Key', idem()).send({ amountPaise: 50000 })).body.data;
    await request(t.app).post('/api/passenger/payments/razorpay/verify').set(p.h).send(t.razorpay.simulatePay(o.orderId));
    const pay = t.payRepo._payments.find((x) => x.purpose === 'WALLET_TOPUP');
    const refund = (body) => request(t.app).post(`/api/admin/payments/${pay.public_id}/refund`).set(a.h).set('Idempotency-Key', idem()).send(body);

    expect((await refund({ amountPaise: 1000, destination: 'WALLET', reason: 'nope' })).status).toBe(422);
    expect((await refund({ amountPaise: 20000, destination: 'SOURCE', reason: 'user request' })).status).toBe(200);
    expect(t.razorpay.calls.refund).toBe(1);
    expect((await t.payRepo.getWallet(p.user.id)).balancePaise).toBe(30000);

    await t.payRepo.applyWalletEntry({ userId: p.user.id, direction: 'DEBIT', amountPaise: 25000, reason: 'RIDE_PAYMENT', refType: 'RIDE', refId: 'spent' });
    expect((await refund({ amountPaise: 30000, destination: 'SOURCE', reason: 'rest' })).body.error.code).toBe('WALLET_INSUFFICIENT');
    expect(t.razorpay.calls.refund).toBe(1); // provider never called when the DB check fails
  });
});

describe('Phase 8 — user management', () => {
  test('block revokes sessions immediately, forces captain offline; admins cannot be blocked; audited', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const c = await t.captain('c1');
    const a = await t.admin();
    t.captainRepo._profiles.get(c.user.id).is_online = true;

    const users = (await request(t.app).get('/api/admin/users?role=PASSENGER&q=p1').set(a.h)).body.data.items;
    expect(users.map((u) => u.email)).toEqual(['p1@gmail.com']);
    expect((await request(t.app).get(`/api/admin/users?q=${encodeURIComponent("%' OR 1=1 --")}`).set(a.h)).body.data.items).toHaveLength(0);

    expect((await request(t.app).post(`/api/admin/users/${p.user.public_id}/block`).set(a.h).send({})).status).toBe(400); // reason required
    expect((await request(t.app).post(`/api/admin/users/${p.user.public_id}/block`).set(a.h).send({ reason: 'Fraudulent chargebacks' })).status).toBe(200);
    expect((await request(t.app).get('/api/passenger/history').set(p.h)).status).toBe(403); // existing access token dead
    expect((await request(t.app).post('/api/passenger/auth/refresh').send({ client: 'MOBILE', refreshToken: p.refreshToken })).status).toBe(401);

    await request(t.app).post(`/api/admin/users/${c.user.public_id}/block`).set(a.h).send({ reason: 'Safety complaint' });
    expect(t.captainRepo._profiles.get(c.user.id).is_online).toBe(false);
    expect((await request(t.app).post(`/api/admin/users/${a.user.public_id}/block`).set(a.h).send({ reason: 'self lockout' })).status).toBe(403);

    expect((await request(t.app).post(`/api/admin/users/${p.user.public_id}/unblock`).set(a.h)).status).toBe(200);
    expect(t.audit.logs.map((l) => l.action)).toEqual(['USER_BLOCK', 'USER_BLOCK', 'USER_UNBLOCK']);
    expect(t.audit.logs[0]).toMatchObject({ target_type: 'USER', target_id: p.user.public_id, before_state: { status: 'ACTIVE' }, after_state: { status: 'BLOCKED', reason: 'Fraudulent chargebacks' } });
  });

  test('non-admin tokens cannot reach any admin endpoint', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const c = await t.captain('c1');
    for (const h of [p.h, c.h]) {
      for (const [m, u] of [['get', '/api/admin/dashboard'], ['get', '/api/admin/users'], ['post', '/api/admin/fare-config'], ['get', '/api/admin/audit-logs']]) {
        expect((await request(t.app)[m](u).set(h).send({})).status).toBe(401);
      }
    }
  });
});

describe('Phase 8 — fare configuration (no surge, no code change)', () => {
  const body = { baseFarePaise: 3500, perKmPaise: 1300, perMinPaise: 150, minFarePaise: 6000, cancellationFeePaise: 2500, freeCancelWindowSec: 180 };

  test('new version becomes active, estimates use it, old version kept; audited before/after', async () => {
    const t = await setup();
    const a = await t.admin();
    const p = await t.login('passenger', 'p1');
    const before = (await request(t.app).post('/api/passenger/fare/estimate').set(p.h).send({ pickup: PICKUP, drop: DROP })).body.data.fare;
    expect(before.fareConfigId).toBe(1);

    const r = await request(t.app).post('/api/admin/fare-config').set(a.h).send(body);
    expect(r.status).toBe(201);
    const cfgs = (await request(t.app).get('/api/admin/fare-config').set(a.h)).body.data;
    expect(cfgs.active).toMatchObject({ id: r.body.data.id, perKmPaise: 1300 });
    expect(cfgs.history).toHaveLength(2);

    const after = (await request(t.app).post('/api/passenger/fare/estimate').set(p.h).send({ pickup: PICKUP, drop: DROP })).body.data.fare;
    expect(after.fareConfigId).toBe(r.body.data.id);
    expect(after.rates.perKmPaise).toBe(1300);
    expect((await request(t.app).get('/api/passenger/fare/rates').set(p.h)).body.data.surgePricing).toBe(false);

    const log = t.audit.logs.find((l) => l.action === 'FARE_CONFIG_UPDATE');
    expect(log.before_state.per_km_paise).toBe(1200);
    expect(log.after_state.per_km_paise).toBe(1300);
  });

  test.each([
    ['surge multiplier field', { ...body, surgeMultiplier: 2 }],
    ['peak factor field', { ...body, peakFactor: 1.5 }],
    ['absurd per-km rate', { ...body, perKmPaise: 50000 }],
    ['fractional paise', { ...body, perMinPaise: 1.5 }],
    ['missing field', { baseFarePaise: 3000 }],
    ['min fare below ₹10', { ...body, minFarePaise: 500 }],
  ])('rejects %s', async (_n, b) => {
    const t = await setup();
    const a = await t.admin();
    expect((await request(t.app).post('/api/admin/fare-config').set(a.h).send(b)).status).toBe(400);
    expect(t.fareStore.rows).toHaveLength(1);
  });
});

describe('Phase 8 — rides, payments, dashboard, audit list', () => {
  test('admin can cancel a STARTED ride (only admins can); listing and detail work', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const c = await t.captain('c1');
    const a = await t.admin();
    const live = await t.ride(p, c, { status: 'STARTED' });
    expect((await request(t.app).post(`/api/admin/rides/${live.public_id}/cancel`).set(a.h).send({})).status).toBe(400);
    const res = await request(t.app).post(`/api/admin/rides/${live.public_id}/cancel`).set(a.h).send({ reason: 'Safety escalation from passenger' });
    expect(res.body.data.status).toBe('CANCELLED');
    expect((await request(t.app).post(`/api/admin/rides/${live.public_id}/cancel`).set(a.h).send({ reason: 'again please' })).status).toBe(409);
    const detail = (await request(t.app).get(`/api/admin/rides/${live.public_id}`).set(a.h)).body.data;
    expect(detail).toMatchObject({ status: 'CANCELLED', cancelledBy: 'ADMIN', passenger: { email: 'p1@gmail.com' } });
    expect((await request(t.app).get('/api/admin/rides?status=CANCELLED').set(a.h)).body.data.items).toHaveLength(1);
    expect(t.audit.logs.at(-1)).toMatchObject({ action: 'RIDE_CANCEL', before_state: { status: 'STARTED' } });
  });

  test('dashboard aggregates and audit log listing', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const c = await t.captain('c1');
    const a = await t.admin();
    t.captainRepo._profiles.get(c.user.id).is_online = true;
    await t.ride(p, c, { paid: true, fare: 10000 });
    await t.ride(p, c, { paid: true, fare: 20000 });
    await t.ride(p, c, { status: 'STARTED' });
    const d = (await request(t.app).get('/api/admin/dashboard').set(a.h)).body.data;
    expect(d.rides).toMatchObject({ total: 3, active: 1, completed: 2 });
    expect(d.onlineCaptains).toBe(1);
    expect(d.revenue.totalPaise).toBe(30000);

    await request(t.app).post('/api/admin/fare-config').set(a.h).send({ baseFarePaise: 3000, perKmPaise: 1200, perMinPaise: 150, minFarePaise: 5000, cancellationFeePaise: 2000, freeCancelWindowSec: 120 });
    const logs = (await request(t.app).get('/api/admin/audit-logs?action=FARE_CONFIG_UPDATE').set(a.h)).body.data.items;
    expect(logs[0]).toMatchObject({ action: 'FARE_CONFIG_UPDATE', adminEmail: 'boss@corp.com', targetType: 'FARE_CONFIG' });
    expect((await request(t.app).get('/api/admin/audit-logs?action=drop table').set(a.h)).status).toBe(400);
    expect((await request(t.app).get('/api/admin/payments?purpose=RIDE').set(a.h)).body.data.items).toHaveLength(2);
  });
});
