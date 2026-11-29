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
const { createMemoryRepo, createFakeGoogle, fakeIdToken } = require('./helpers/memoryRepo');
const { createMemoryCaptainRepo } = require('./helpers/memoryCaptainRepo');
const { createMemoryRideRepo, createRecordingNotifier } = require('./helpers/memoryRideRepo');
const { createMemoryPayRepo, createFakeRazorpay } = require('./helpers/memoryPayRepo');
const { createMemoryFeatureRepos } = require('./helpers/memoryFeatureRepos');

const key = () => crypto.randomBytes(32).toString('base64');
const baseEnv = {
  NODE_ENV: 'test', DB_USER: 'u', DB_PASSWORD: 'p', DB_NAME: 'd',
  JWT_ACCESS_SECRET: key(), DATA_ENCRYPTION_KEY: key(), SIGNED_URL_SECRET: key(), CSRF_SECRET: key(),
  GOOGLE_CLIENT_IDS: 'a.apps.googleusercontent.com',
  NOMINATIM_BASE_URL: 'https://n.example', OSRM_BASE_URL: 'https://o.example', MAPS_USER_AGENT: 'E-Taxi test',
  UPLOAD_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'etaxi-pay-')),
};
const config = loadConfig(baseEnv);
const CFG = { id: 1, base_fare_paise: 3000, per_km_paise: 1200, per_min_paise: 150, min_fare_paise: 5000, cancellation_fee_paise: 2000, free_cancel_window_sec: 120 };
const PICKUP = { lat: 19.076, lng: 72.8777 };
const DROP = { lat: 19.1197, lng: 72.8468 };
let idemN = 0;
const idem = () => `idem-${Date.now()}-${++idemN}-abcdef`;

async function setup() {
  const repo = createMemoryRepo();
  const captainRepo = createMemoryCaptainRepo(repo);
  const rideRepo = createMemoryRideRepo({ authRepo: repo, captainRepo });
  const payRepo = createMemoryPayRepo({ rideRepo });
  const razorpay = createFakeRazorpay();
  const notifier = createRecordingNotifier();
  const router = { route: async (a, b) => { const d = haversineM(a, b) * 1.2; return { distanceM: Math.round(d), durationS: Math.round(d / 7), polyline: 'x' }; } };
  const container = buildContainer(config, {
    repo, captainRepo, rideRepo, payRepo, razorpay, notifier, ...createMemoryFeatureRepos({ authRepo: repo, rideRepo, captainRepo, payRepo }), verifyGoogle: createFakeGoogle(), audit: { record: async () => {} },
    router, geocoder: {}, fareRepo: { getActiveConfig: async () => CFG, getConfigById: async () => CFG },
  });
  const app = createApp(config, container);
  const login = async (role, sub) => {
    const d = (await request(app).post(`/api/${role}/auth/google`).send({ idToken: fakeIdToken(sub, `${sub}@gmail.com`), client: 'MOBILE' })).body.data;
    return { user: repo._users.find((u) => u.google_sub === sub), h: { Authorization: `Bearer ${d.accessToken}` } };
  };
  // A completed ride (lifecycle is covered in rides.test.js); payments start from here.
  async function completedRide(p, c, { method = 'CASH', fare = 12800 } = {}) {
    const ride = await rideRepo.createRide({
      public_id: crypto.randomUUID(), passenger_id: p.user.id, status: 'SEARCHING',
      pickup_lat: PICKUP.lat, pickup_lng: PICKUP.lng, drop_lat: DROP.lat, drop_lng: DROP.lng,
      fare_config_id: 1, est_distance_m: 6200, est_duration_s: 900, est_fare_paise: fare, payment_method: method,
    });
    Object.assign(rideRepo._rides.find((r) => r.id === ride.id), { status: 'COMPLETED', captain_id: c.user.id, final_fare_paise: fare, completed_at: new Date() });
    return rideRepo.findRideById(ride.id);
  }
  async function topup(p, amountPaise) {
    const o = (await request(app).post('/api/passenger/wallet/topups').set(p.h).set('Idempotency-Key', idem()).send({ amountPaise })).body.data;
    await request(app).post('/api/passenger/payments/razorpay/verify').set(p.h).send(razorpay.simulatePay(o.orderId));
  }
  return { app, repo, rideRepo, payRepo, razorpay, notifier, container, login, completedRide, topup };
}

describe('config guardrails', () => {
  test('live Razorpay keys are refused outside production; secrets required together', () => {
    expect(() => loadConfig({ ...baseEnv, RAZORPAY_KEY_ID: 'rzp_live_abc', RAZORPAY_KEY_SECRET: 's', RAZORPAY_WEBHOOK_SECRET: 'w' })).toThrow(/test key/);
    expect(() => loadConfig({ ...baseEnv, RAZORPAY_KEY_ID: 'rzp_test_abc' })).toThrow(/required/);
    expect(loadConfig({ ...baseEnv, RAZORPAY_KEY_ID: 'rzp_test_abc', RAZORPAY_KEY_SECRET: 's', RAZORPAY_WEBHOOK_SECRET: 'w' }).RAZORPAY_KEY_ID).toBe('rzp_test_abc');
  });
});

describe('wallet top-up via Razorpay (test mode)', () => {
  test('requires Idempotency-Key; retries return the SAME order; reused key with different body is rejected', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    expect((await request(t.app).post('/api/passenger/wallet/topups').set(p.h).send({ amountPaise: 50000 })).status).toBe(400);

    const k = idem();
    const a = await request(t.app).post('/api/passenger/wallet/topups').set(p.h).set('Idempotency-Key', k).send({ amountPaise: 50000 });
    const b = await request(t.app).post('/api/passenger/wallet/topups').set(p.h).set('Idempotency-Key', k).send({ amountPaise: 50000 });
    expect(a.status).toBe(201);
    expect(b.body.data.orderId).toBe(a.body.data.orderId);
    expect(t.razorpay.calls.createOrder).toBe(1);
    expect(a.body.data).toMatchObject({ amountPaise: 50000, currency: 'INR', keyId: 'rzp_test_fake' });

    const c = await request(t.app).post('/api/passenger/wallet/topups').set(p.h).set('Idempotency-Key', k).send({ amountPaise: 99900 });
    expect(c.status).toBe(422);
  });

  test('amount limits and wallet cap enforced server-side', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const post = (amt) => request(t.app).post('/api/passenger/wallet/topups').set(p.h).set('Idempotency-Key', idem()).send({ amountPaise: amt });
    expect((await post(500)).status).toBe(400); // < ₹10
    expect((await post(5000000)).status).toBe(400); // > ₹10,000
    expect((await post(12.5)).status).toBe(400); // non-integer paise
    for (let i = 0; i < 2; i++) await t.topup(p, 1000000);
    expect((await post(1000)).body.error.code).toBe('WALLET_LIMIT'); // ₹20,000 cap
  });

  test('verify: bad signature rejected; good signature credits ONCE even if verify and webhook both arrive', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const o = (await request(t.app).post('/api/passenger/wallet/topups').set(p.h).set('Idempotency-Key', idem()).send({ amountPaise: 50000 })).body.data;
    const paid = t.razorpay.simulatePay(o.orderId);

    const forged = await request(t.app).post('/api/passenger/payments/razorpay/verify').set(p.h).send({ ...paid, razorpay_signature: 'a'.repeat(64) });
    expect(forged.status).toBe(400);
    expect((await t.payRepo.getWallet(p.user.id)).balancePaise).toBe(0);

    const [v1, v2] = await Promise.all([
      request(t.app).post('/api/passenger/payments/razorpay/verify').set(p.h).send(paid),
      request(t.app).post('/api/passenger/payments/razorpay/verify').set(p.h).send(paid),
    ]);
    expect([v1.status, v2.status]).toEqual([200, 200]);
    const wh = t.razorpay.webhook('payment.captured', paid.razorpay_payment_id);
    const whRes = await request(t.app).post('/api/payments/razorpay/webhook').set('Content-Type', 'application/json').set('X-Razorpay-Signature', wh.signature).send(wh.body.toString());
    expect(whRes.status).toBe(200);

    const w = (await request(t.app).get('/api/passenger/wallet').set(p.h)).body.data;
    expect(w.balancePaise).toBe(50000);
    expect(w.transactions).toHaveLength(1);
    expect(w.transactions[0]).toMatchObject({ direction: 'CREDIT', reason: 'TOPUP', amountPaise: 50000 });
  });

  test('another user cannot verify my order; provider amount mismatch is rejected', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const p2 = await t.login('passenger', 'p2');
    const o = (await request(t.app).post('/api/passenger/wallet/topups').set(p.h).set('Idempotency-Key', idem()).send({ amountPaise: 50000 })).body.data;
    const paid = t.razorpay.simulatePay(o.orderId);
    expect((await request(t.app).post('/api/passenger/payments/razorpay/verify').set(p2.h).send(paid)).status).toBe(404);

    const o2 = (await request(t.app).post('/api/passenger/wallet/topups').set(p.h).set('Idempotency-Key', idem()).send({ amountPaise: 50000 })).body.data;
    const underpaid = t.razorpay.simulatePay(o2.orderId, { amount: 100 });
    const r = await request(t.app).post('/api/passenger/payments/razorpay/verify').set(p.h).send(underpaid);
    expect(r.status).toBe(409);
    expect((await t.payRepo.getWallet(p.user.id)).balancePaise).toBe(0);
  });

  test('authorized-only payments are captured server-side before crediting', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const o = (await request(t.app).post('/api/passenger/wallet/topups').set(p.h).set('Idempotency-Key', idem()).send({ amountPaise: 20000 })).body.data;
    const paid = t.razorpay.simulatePay(o.orderId, { status: 'authorized' });
    expect((await request(t.app).post('/api/passenger/payments/razorpay/verify').set(p.h).send(paid)).status).toBe(200);
    expect(t.razorpay.calls.capture).toBe(1);
    expect((await t.payRepo.getWallet(p.user.id)).balancePaise).toBe(20000);
  });
});

describe('Razorpay webhook', () => {
  test('invalid signature → 400 and no effect; valid → credited; replayed event id ignored', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const o = (await request(t.app).post('/api/passenger/wallet/topups').set(p.h).set('Idempotency-Key', idem()).send({ amountPaise: 30000 })).body.data;
    const paid = t.razorpay.simulatePay(o.orderId);
    const wh = t.razorpay.webhook('payment.captured', paid.razorpay_payment_id, 'evt_same');
    const send = (body, sig, id = 'evt_same') => request(t.app).post('/api/payments/razorpay/webhook')
      .set('Content-Type', 'application/json').set('X-Razorpay-Signature', sig).set('X-Razorpay-Event-Id', id).send(body.toString()); // string = exact raw bytes

    expect((await send(wh.body, 'f'.repeat(64))).status).toBe(400);
    // Tampered body with the original signature fails too (signature covers raw bytes).
    const tampered = Buffer.from(wh.body.toString().replace('30000', '99999'));
    expect((await send(tampered, wh.signature)).status).toBe(400);
    expect((await t.payRepo.getWallet(p.user.id)).balancePaise).toBe(0);

    expect((await send(wh.body, wh.signature)).body.data).toEqual({ ok: true });
    expect((await send(wh.body, wh.signature)).body.data).toEqual({ duplicate: true });
    // Same payment, new event id (provider retry): still credited only once via the ledger.
    expect((await send(wh.body, wh.signature, 'evt_other')).status).toBe(200);
    expect((await t.payRepo.getWallet(p.user.id)).balancePaise).toBe(30000);
  });

  test('payment.failed marks the payment failed and notifies the user', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const o = (await request(t.app).post('/api/passenger/wallet/topups').set(p.h).set('Idempotency-Key', idem()).send({ amountPaise: 30000 })).body.data;
    const paid = t.razorpay.simulatePay(o.orderId, { status: 'failed' });
    const wh = t.razorpay.webhook('payment.failed', paid.razorpay_payment_id);
    await request(t.app).post('/api/payments/razorpay/webhook').set('Content-Type', 'application/json').set('X-Razorpay-Signature', wh.signature).send(wh.body.toString());
    expect(t.payRepo._payments[0].status).toBe('FAILED');
    expect(t.notifier.last('payment:update').payload.status).toBe('FAILED');
  });
});

describe('wallet double-spend protection', () => {
  test('10 concurrent ₹128 debits on a ₹300 wallet: exactly 2 succeed, balance never negative', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    await t.topup(p, 30000);
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      t.payRepo.applyWalletEntry({ userId: p.user.id, direction: 'DEBIT', amountPaise: 12800, reason: 'RIDE_PAYMENT', refType: 'RIDE', refId: `r${i}` })));
    expect(results.filter((r) => r.status === 'APPLIED')).toHaveLength(2);
    expect(results.filter((r) => r.status === 'INSUFFICIENT')).toHaveLength(8);
    expect((await t.payRepo.getWallet(p.user.id)).balancePaise).toBe(30000 - 25600);
  });

  test('same ride can never be debited twice (ledger idempotency)', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    await t.topup(p, 50000);
    const e = { userId: p.user.id, direction: 'DEBIT', amountPaise: 12800, reason: 'RIDE_PAYMENT', refType: 'RIDE', refId: 'same-ride' };
    const [a, b] = await Promise.all([t.payRepo.applyWalletEntry(e), t.payRepo.applyWalletEntry(e)]);
    expect([a.status, b.status].sort()).toEqual(['APPLIED', 'DUPLICATE']);
  });
});

describe('ride payments', () => {
  test('WALLET booking needs enough balance; completion auto-debits and notifies both parties', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const c = await t.login('captain', 'c1');
    const q = (await request(t.app).post('/api/passenger/fare/estimate').set(p.h).send({ pickup: PICKUP, drop: DROP })).body.data;
    const low = await request(t.app).post('/api/passenger/rides').set(p.h).send({ quoteToken: q.quoteToken, paymentMethod: 'WALLET' });
    expect(low.status).toBe(402);
    expect(low.body.error.code).toBe('INSUFFICIENT_WALLET_BALANCE');

    await t.topup(p, 50000);
    const ride = await t.completedRide(p, c, { method: 'WALLET', fare: 12800 });
    await t.container.paymentService.onRideCompleted(ride);
    await t.container.paymentService.onRideCompleted(ride); // hook replay is harmless
    expect((await t.rideRepo.findRideById(ride.id)).payment_status).toBe('PAID');
    expect((await t.payRepo.getWallet(p.user.id)).balancePaise).toBe(50000 - 12800);
    expect(t.notifier.last('payment:update', `user:${c.user.id}`).payload).toMatchObject({ status: 'PAID', method: 'WALLET' });
  });

  test('WALLET with insufficient balance at completion → passenger asked to pay; can pay via UPI', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const c = await t.login('captain', 'c1');
    const ride = await t.completedRide(p, c, { method: 'WALLET', fare: 12800 });
    await t.container.paymentService.onRideCompleted(ride);
    expect(t.notifier.last('payment:required').payload).toMatchObject({ rideId: ride.public_id, amountPaise: 12800 });

    const k = idem();
    const order = (await request(t.app).post(`/api/passenger/rides/${ride.public_id}/pay`).set(p.h).set('Idempotency-Key', k).send({ method: 'UPI' })).body.data;
    expect(order.amountPaise).toBe(12800); // server uses final fare, not client input
    const paid = t.razorpay.simulatePay(order.orderId);
    expect((await request(t.app).post('/api/passenger/payments/razorpay/verify').set(p.h).send(paid)).body.data.status).toBe('CAPTURED');
    expect((await t.rideRepo.findRideById(ride.id)).payment_status).toBe('PAID');
    expect(t.notifier.last('payment:update', `user:${c.user.id}`).payload).toMatchObject({ rideId: ride.public_id, status: 'PAID' });
    expect((await request(t.app).post(`/api/passenger/rides/${ride.public_id}/pay`).set(p.h).set('Idempotency-Key', idem()).send({ method: 'UPI' })).status).toBe(409);
  });

  test('CASH: only the assigned captain confirms collection, once; IDOR blocked', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const c = await t.login('captain', 'c1');
    const c2 = await t.login('captain', 'c2');
    const ride = await t.completedRide(p, c, { method: 'CASH' });
    expect((await request(t.app).post(`/api/captain/rides/${ride.public_id}/cash-collected`).set(c2.h)).status).toBe(404);
    expect((await request(t.app).post(`/api/captain/rides/${ride.public_id}/cash-collected`).set(p.h)).status).toBe(401);
    expect((await request(t.app).post(`/api/captain/rides/${ride.public_id}/cash-collected`).set(c.h)).body.data).toEqual({ status: 'PAID', method: 'CASH' });
    expect((await request(t.app).post(`/api/captain/rides/${ride.public_id}/cash-collected`).set(c.h)).status).toBe(409);
    expect(t.notifier.last('payment:update', `user:${p.user.id}`).payload.method).toBe('CASH');
  });

  test('other passenger cannot pay/inspect my ride; unfinished rides cannot be paid', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const p2 = await t.login('passenger', 'p2');
    const c = await t.login('captain', 'c1');
    const ride = await t.completedRide(p, c, { method: 'UPI' });
    expect((await request(t.app).post(`/api/passenger/rides/${ride.public_id}/pay`).set(p2.h).set('Idempotency-Key', idem()).send({ method: 'UPI' })).status).toBe(404);
    t.rideRepo._rides.find((r) => r.id === ride.id).status = 'STARTED';
    expect((await request(t.app).post(`/api/passenger/rides/${ride.public_id}/pay`).set(p.h).set('Idempotency-Key', idem()).send({ method: 'UPI' })).status).toBe(409);
  });

  test('cancellation fee: taken from wallet if possible, otherwise recorded as dues', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const c = await t.login('captain', 'c1');
    const r1 = await t.completedRide(p, c);
    Object.assign(t.rideRepo._rides.find((r) => r.id === r1.id), { status: 'CANCELLED', cancelled_by: 'PASSENGER', cancellation_fee_paise: 2000 });
    await t.container.paymentService.onRideCancelled(await t.rideRepo.findRideById(r1.id));
    expect((await request(t.app).get('/api/passenger/wallet').set(p.h)).body.data.duesPaise).toBe(2000);

    await t.topup(p, 10000);
    const r2 = await t.completedRide(p, c);
    Object.assign(t.rideRepo._rides.find((r) => r.id === r2.id), { status: 'CANCELLED', cancelled_by: 'PASSENGER', cancellation_fee_paise: 2000 });
    await t.container.paymentService.onRideCancelled(await t.rideRepo.findRideById(r2.id));
    expect((await t.payRepo.getWallet(p.user.id)).balancePaise).toBe(8000);
  });
});
