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
const { createPushSender } = require('../src/modules/notifications/push');
const { createNotificationService } = require('../src/modules/notifications/service');
const { t: tr } = require('../src/lib/i18n');
const { createMemoryRepo, createFakeGoogle, fakeIdToken } = require('./helpers/memoryRepo');
const { createMemoryCaptainRepo } = require('./helpers/memoryCaptainRepo');
const { createMemoryRideRepo, createManualClock, createRecordingNotifier } = require('./helpers/memoryRideRepo');
const { createMemoryPayRepo, createFakeRazorpay } = require('./helpers/memoryPayRepo');
const { createMemoryTripsRepo, createMemoryAdminRepo, createMemoryAudit, createMemoryFareStore } = require('./helpers/memoryAdminRepo');
const { createMemoryFeatureRepos } = require('./helpers/memoryFeatureRepos');
const { createMemoryBatch3Repos } = require('./helpers/memoryBatch3Repos');

const key = () => crypto.randomBytes(32).toString('base64');
const config = loadConfig({
  NODE_ENV: 'test', DB_USER: 'u', DB_PASSWORD: 'p', DB_NAME: 'd',
  JWT_ACCESS_SECRET: key(), DATA_ENCRYPTION_KEY: key(), SIGNED_URL_SECRET: key(), CSRF_SECRET: key(),
  NOMINATIM_BASE_URL: 'https://n.example', OSRM_BASE_URL: 'https://o.example', MAPS_USER_AGENT: 'E-Taxi test',
  UPLOAD_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'etaxi-b3-')),
});
const CFG = { id: 1, base_fare_paise: 3000, per_km_paise: 1200, per_min_paise: 150, min_fare_paise: 5000, cancellation_fee_paise: 2000, free_cancel_window_sec: 120, currency: 'INR' };
const PICKUP = { lat: 19.076, lng: 72.8777, address: 'CST' };
const DROP = { lat: 19.1197, lng: 72.8468, address: 'Andheri' };
const STOP = { lat: 19.0544, lng: 72.8402, address: 'Bandra' };
const HOUR = 3600000;
let n = 0;

async function setup({ pushMessaging } = {}) {
  const clock = createManualClock(Date.UTC(2026, 9, 16, 6, 0, 0)); // 11:30 IST
  const repo = createMemoryRepo();
  const captainRepo = createMemoryCaptainRepo(repo);
  const rideRepo = createMemoryRideRepo({ authRepo: repo, captainRepo, now: clock.now });
  const payRepo = createMemoryPayRepo({ rideRepo });
  const tripsRepo = createMemoryTripsRepo({ authRepo: repo, captainRepo, rideRepo, payRepo });
  const audit = createMemoryAudit();
  const fareStore = createMemoryFareStore(CFG);
  const adminRepo = createMemoryAdminRepo({ authRepo: repo, captainRepo, rideRepo, payRepo, tripsRepo, audit, fareStore });
  const features = createMemoryFeatureRepos({ authRepo: repo, rideRepo, captainRepo, payRepo, tripsRepo });
  const b3 = createMemoryBatch3Repos({ payRepo });
  const notifier = createRecordingNotifier();
  const routes = [];
  const router = {
    route: async (a, b, via = []) => {
      routes.push({ a, b, via });
      const pts = [a, ...via, b];
      let d = 0;
      for (let i = 1; i < pts.length; i++) d += haversineM(pts[i - 1], pts[i]) * 1.2;
      return { distanceM: Math.round(d), durationS: Math.round(d / 7), polyline: 'x' };
    },
  };
  const container = buildContainer(config, {
    repo, captainRepo, rideRepo, payRepo, adminRepo, audit, notifier, ...features, ...b3, razorpay: createFakeRazorpay(), pushMessaging,
    verifyGoogle: createFakeGoogle(), router, geocoder: {}, fareRepo: fareStore.fareRepo, now: clock.now, scheduler: clock.scheduler,
  });
  const app = createApp(config, container);
  const idle = () => container.notifier.idle();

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
  const topUp = (userId, amountPaise) => payRepo.applyWalletEntry({ userId, direction: 'CREDIT', amountPaise, reason: 'TOPUP', refType: 'PAYMENT', refId: crypto.randomUUID() });
  return { app, clock, repo, captainRepo, rideRepo, payRepo, notifier, container, b3, routes, idle, login, captain, ride, topUp };
}

describe('notifications', () => {
  test('captain cancel persists a localized notification for the passenger only; list, unread count, mark read', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const c = await t.captain('c1');
    const r = await t.ride(p, c);
    expect((await request(t.app).post(`/api/captain/rides/${r.public_id}/cancel`).set(c.h).send({})).status).toBe(200);
    await t.idle();

    const pl = (await request(t.app).get('/api/passenger/notifications').set(p.h)).body.data;
    expect(pl.unreadCount).toBe(1);
    expect(pl.items).toEqual([{
      id: expect.any(String), type: 'RIDE_CANCELLED', title: 'Ride cancelled', body: expect.any(String),
      data: { rideId: r.public_id, status: 'CANCELLED' }, readAt: null, createdAt: expect.any(String),
    }]);
    expect(t.notifier.events).toContainEqual({ to: `user:${p.user.id}`, event: 'notification:new', payload: expect.objectContaining({ id: pl.items[0].id, type: 'RIDE_CANCELLED' }) });
    expect((await request(t.app).get('/api/captain/notifications').set(c.h)).body.data).toEqual({ items: [], unreadCount: 0 });

    // Another user's ids are ignored.
    expect((await request(t.app).post('/api/captain/notifications/read').set(c.h).send({ ids: [pl.items[0].id] })).body.data).toEqual({ unreadCount: 0 });
    expect((await request(t.app).get('/api/passenger/notifications').set(p.h)).body.data.unreadCount).toBe(1);
    expect((await request(t.app).post('/api/passenger/notifications/read').set(p.h).send({ ids: ['nope'] })).status).toBe(400);
    const read = await request(t.app).post('/api/passenger/notifications/read').set(p.h).send({ ids: [pl.items[0].id] });
    expect(read.body.data).toEqual({ unreadCount: 0 });
    expect((await request(t.app).get('/api/passenger/notifications').set(p.h)).body.data.items[0].readAt).toEqual(expect.any(String));
    expect((await request(t.app).get('/api/passenger/notifications')).status).toBe(401);
  });

  test('hindi user gets hindi text; chat notifies the other party; pagination; read all', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const c = await t.captain('c1');
    expect((await request(t.app).put('/api/passenger/language').set(p.h).send({ lang: 'hi' })).body.data).toEqual({ lang: 'hi' });
    const r = await t.ride(p, c);
    for (let i = 0; i < 32; i++) await t.container.chatService.send({ id: c.user.id, role: 'CAPTAIN' }, r.public_id, `msg ${i}`);
    await t.container.chatService.send({ id: p.user.id, role: 'PASSENGER' }, r.public_id, 'on my way');
    await t.idle();

    const page1 = (await request(t.app).get('/api/passenger/notifications').set(p.h)).body.data;
    expect(page1.items).toHaveLength(30);
    expect(page1.unreadCount).toBe(32);
    expect(page1.items[0]).toMatchObject({ type: 'CHAT_MESSAGE', title: tr('hi', 'CHAT_MESSAGE').title, body: 'msg 31' });
    const page2 = (await request(t.app).get(`/api/passenger/notifications?before=${page1.items[29].id}`).set(p.h)).body.data;
    expect(page2.items.map((x) => x.body)).toEqual(['msg 1', 'msg 0']);
    const cl = (await request(t.app).get('/api/captain/notifications').set(c.h)).body.data;
    expect(cl.items).toHaveLength(1);
    expect(cl.items[0]).toMatchObject({ type: 'CHAT_MESSAGE', title: 'New message', body: 'on my way' });
    expect((await request(t.app).post('/api/passenger/notifications/read').set(p.h).send({})).body.data).toEqual({ unreadCount: 0 });
  });

  test('tip, referral, payment-required and scheduled events are persisted', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    t.container.notifier.toUser(p.user.id, 'payment:required', { rideId: 'r', amountPaise: 12850 });
    t.container.notifier.toUser(p.user.id, 'wallet:update', { reason: 'REFERRAL', amountPaise: 5000, balancePaise: 5000 });
    t.container.notifier.toUser(p.user.id, 'wallet:update', { reason: 'TOPUP', amountPaise: 5000 }); // not user-facing
    t.container.notifier.toUser(p.user.id, 'scheduled:update', { id: 's', status: 'FAILED', rideId: null });
    await t.idle();
    const items = (await request(t.app).get('/api/passenger/notifications').set(p.h)).body.data.items;
    expect(items.map((x) => x.type)).toEqual(['SCHEDULED_FAILED', 'REFERRAL_REWARD', 'PAYMENT_REQUIRED']);
    expect(items[2].body).toContain('₹128.50');
  });

  test('push tokens + push-config; FCM disabled path never throws', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    expect((await request(t.app).get('/api/public/push-config')).body.data).toEqual({ enabled: false });
    const tok = 'fcm-token-'.padEnd(60, 'a');
    expect((await request(t.app).post('/api/passenger/push-tokens').set(p.h).send({ token: tok })).body.data).toEqual({ ok: true });
    expect((await request(t.app).post('/api/passenger/push-tokens').set(p.h).send({ token: 'short' })).status).toBe(400);
    t.container.notifier.toUser(p.user.id, 'tip:received', { rideId: 'x', amountPaise: 1000 });
    await t.idle();
    expect(t.b3.notificationsRepo._rows).toHaveLength(1);
    expect((await request(t.app).delete('/api/passenger/push-tokens').set(p.h).send({ token: tok })).body.data).toEqual({ ok: true });
    expect(t.b3.pushTokensRepo._rows).toHaveLength(0);
  });

  test('FCM enabled (fake messaging): sends to tokens and removes dead ones; send errors are swallowed', async () => {
    const calls = [];
    const messaging = {
      fail: false,
      async sendEachForMulticast(msg) {
        calls.push(msg);
        if (messaging.fail) throw new Error('network down');
        const responses = msg.tokens.map((tk) => (tk.startsWith('dead') ? { success: false, error: { code: 'messaging/registration-token-not-registered' } } : { success: true }));
        return { successCount: responses.filter((x) => x.success).length, responses };
      },
    };
    const t = await setup({ pushMessaging: messaging });
    const c = await t.captain('c1');
    expect((await request(t.app).get('/api/public/push-config')).body.data).toEqual({ enabled: true });
    const good = 'good-token-'.padEnd(60, 'g');
    const dead = 'dead-token-'.padEnd(60, 'd');
    await request(t.app).post('/api/captain/push-tokens').set(c.h).send({ token: dead });
    await request(t.app).post('/api/captain/push-tokens').set(c.h).send({ token: good });
    t.container.notifier.toUser(c.user.id, 'tip:received', { rideId: 'r1', amountPaise: 2000 });
    await t.idle();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ tokens: expect.arrayContaining([good, dead]), notification: { title: 'You received a tip' }, data: { type: 'TIP_RECEIVED', rideId: 'r1', amountPaise: '2000' } });
    expect(t.b3.pushTokensRepo._rows.map((x) => x.token)).toEqual([good]);

    messaging.fail = true;
    expect(() => t.container.notifier.toUser(c.user.id, 'tip:received', { rideId: 'r2', amountPaise: 2000 })).not.toThrow();
    await t.idle();
    expect(t.b3.notificationsRepo._rows).toHaveLength(2);
  });

  test('push sender unit: disabled without file, no throw', async () => {
    const s = createPushSender({ serviceAccountFile: '' });
    expect(s.enabled).toBe(false);
    await expect(s.send(['x'], { title: 'a', body: 'b' })).resolves.toEqual({ sent: 0, deadTokens: [] });
    // A broken repo never escapes the notifier either.
    const inner = createRecordingNotifier();
    const svc = createNotificationService({ inner, notificationsRepo: { create: async () => { throw new Error('db down'); } }, userRepo: { findUserById: async () => ({ lang: 'en', name: 'A' }) }, rideRepo: {} });
    expect(() => svc.notifier.toUser(1, 'tip:received', { amountPaise: 1000 })).not.toThrow();
    await svc.notifier.idle();
    expect(inner.events).toHaveLength(1);
  });
});

describe('language', () => {
  test('PUT /language validates and is reflected in /auth/me', async () => {
    const t = await setup();
    const c = await t.captain('c1');
    expect((await request(t.app).get('/api/captain/auth/me').set(c.h)).body.data.user.lang).toBe('en');
    expect((await request(t.app).put('/api/captain/language').set(c.h).send({ lang: 'fr' })).status).toBe(400);
    expect((await request(t.app).put('/api/captain/language').set(c.h).send({ lang: 'hi' })).body.data).toEqual({ lang: 'hi' });
    expect((await request(t.app).get('/api/captain/auth/me').set(c.h)).body.data.user.lang).toBe('hi');
    expect((await request(t.app).put('/api/captain/language').send({ lang: 'hi' })).status).toBe(401);
  });
});

describe('tips', () => {
  test('wallet tip: validation, insufficient balance, success, once only, shows on ride + earnings, captain notified', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const p2 = await t.login('passenger', 'p2');
    const c = await t.captain('c1');
    const r = await t.ride(p, c, { status: 'COMPLETED' });
    const url = `/api/passenger/rides/${r.public_id}/tip`;

    expect((await request(t.app).post(url).set(p.h).send({ amountPaise: 500 })).status).toBe(400);
    expect((await request(t.app).post(url).set(p.h).send({ amountPaise: config.TIP_MAX_PAISE + 1 })).status).toBe(400);
    expect((await request(t.app).post(url).set(p2.h).send({ amountPaise: 2000 })).status).toBe(404);
    expect((await request(t.app).post(url).set(c.h).send({ amountPaise: 2000 })).status).toBe(401);

    await t.topUp(p.user.id, 1500);
    const low = await request(t.app).post(url).set(p.h).send({ amountPaise: 2000 });
    expect(low.status).toBe(402);
    expect(low.body.error.code).toBe('INSUFFICIENT_BALANCE');

    await t.topUp(p.user.id, 1000);
    const ok = await request(t.app).post(url).set(p.h).send({ amountPaise: 2000 });
    expect(ok.status).toBe(201);
    expect(ok.body.data).toEqual({ tipPaise: 2000 });
    expect((await t.payRepo.getWallet(p.user.id)).balancePaise).toBe(500);
    expect((await t.payRepo.getWallet(c.user.id)).balancePaise).toBe(2000);
    const again = await request(t.app).post(url).set(p.h).send({ amountPaise: 1000 });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_TIPPED');

    expect((await request(t.app).get(`/api/passenger/rides/${r.public_id}`).set(p.h)).body.data.tipPaise).toBe(2000);
    const earn = (await request(t.app).get('/api/captain/earnings').set(c.h)).body.data;
    expect(earn.tipsPaise).toBe(2000);
    expect(earn.trips[0]).toMatchObject({ id: r.public_id, tipPaise: 2000 });
    await t.idle();
    expect((await request(t.app).get('/api/captain/notifications').set(c.h)).body.data.items[0]).toMatchObject({ type: 'TIP_RECEIVED', data: { rideId: r.public_id, amountPaise: 2000 } });
  });

  test('payTip is idempotent on ride ref; tip window and status rules', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const c = await t.captain('c1');
    const r = await t.ride(p, c, { status: 'COMPLETED' });
    await t.topUp(p.user.id, 10000);
    const args = { ride: r, passengerId: p.user.id, captainId: c.user.id, amountPaise: 1000 };
    const [a, b] = await Promise.all([t.payRepo.payTip(args), t.payRepo.payTip(args)]);
    expect([a.status, b.status].sort()).toEqual(['APPLIED', 'DUPLICATE']);
    expect(t.payRepo._txns.filter((x) => x.reason === 'TIP' && x.reference_id === `tip:${r.public_id}`)).toHaveLength(2); // 1 debit + 1 credit
    expect((await t.payRepo.getWallet(p.user.id)).balancePaise).toBe(9000);

    const active = await t.ride(p, c, { status: 'STARTED' });
    expect((await request(t.app).post(`/api/passenger/rides/${active.public_id}/tip`).set(p.h).send({ amountPaise: 1000 })).body.error.code).toBe('RIDE_NOT_COMPLETED');
    t.rideRepo._rides.find((x) => x.id === active.id).status = 'CANCELLED';
    const old = await t.ride(p, c, { status: 'COMPLETED' });
    await t.clock.advance(25 * HOUR);
    expect((await request(t.app).post(`/api/passenger/rides/${old.public_id}/tip`).set(p.h).send({ amountPaise: 1000 })).body.error.code).toBe('TIP_WINDOW_CLOSED');
  });
});

describe('receipts', () => {
  test('completed only, participants only, totals incl. discount and tip', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const p2 = await t.login('passenger', 'p2');
    const c = await t.captain('c1');
    const r = await t.ride(p, c, {
      status: 'COMPLETED',
      extra: { final_fare_paise: 11800, discount_paise: 1000, final_distance_m: 6400, final_duration_s: 960, fare_breakdown: JSON.stringify({ basePaise: 3000 }), stops: JSON.stringify([{ ...STOP, reachedAt: null }]) },
    });
    await t.topUp(p.user.id, 5000);
    await request(t.app).post(`/api/passenger/rides/${r.public_id}/tip`).set(p.h).send({ amountPaise: 2000 });

    const res = await request(t.app).get(`/api/passenger/trips/${r.public_id}/receipt`).set(p.h);
    expect(res.status).toBe(200);
    const last6 = r.public_id.replace(/-/g, '').slice(-6).toUpperCase();
    expect(res.body.data).toEqual({
      receiptNo: `ET-20261016-${last6}`, rideId: r.public_id, completedAt: expect.any(String),
      pickup: { address: 'CST' }, drop: { address: 'Andheri' }, stops: [{ address: 'Bandra' }],
      distanceM: 6400, durationS: 960, fareBreakdown: { basePaise: 3000 }, discountPaise: 1000, tipPaise: 2000,
      totalPaise: 11800, paidTotalPaise: 13800, paymentMethod: 'CASH', paymentStatus: 'PENDING',
      passenger: { name: 'p1' }, captain: { name: 'c1', vehicle: { model: 'Tata Tigor EV', plate: expect.stringMatching(/^MH01AB/) } },
      company: { name: 'E-Taxi', gstin: null },
    });
    const cr = await request(t.app).get(`/api/captain/trips/${r.public_id}/receipt`).set(c.h);
    expect(cr.status).toBe(200);
    expect(cr.body.data.totalPaise).toBe(11800);

    expect((await request(t.app).get(`/api/passenger/trips/${r.public_id}/receipt`).set(p2.h)).status).toBe(404);
    const c2 = await t.captain('c2');
    expect((await request(t.app).get(`/api/captain/trips/${r.public_id}/receipt`).set(c2.h)).status).toBe(404);
    const live = await t.ride(p2, c2, { status: 'STARTED' });
    expect((await request(t.app).get(`/api/passenger/trips/${live.public_id}/receipt`).set(p2.h)).status).toBe(409);
  });
});

describe('multi-stop rides', () => {
  test('estimate with stops routes via waypoints, quote binds stops, booking stores them', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const plain = (await request(t.app).post('/api/passenger/fare/estimate').set(p.h).send({ pickup: PICKUP, drop: DROP })).body.data;
    const est = await request(t.app).post('/api/passenger/fare/estimate').set(p.h).send({ pickup: PICKUP, drop: DROP, stops: [STOP] });
    expect(est.status).toBe(200);
    expect(est.body.data.route.distanceM).toBeGreaterThan(plain.route.distanceM);
    expect(t.routes.some((x) => x.via.length === 1 && x.via[0].lat === STOP.lat)).toBe(true);
    expect((await request(t.app).post('/api/passenger/fare/estimate').set(p.h).send({ pickup: PICKUP, drop: DROP, stops: [STOP, STOP, STOP] })).status).toBe(400);

    const booked = await request(t.app).post('/api/passenger/rides').set(p.h).send({ quoteToken: est.body.data.quoteToken, paymentMethod: 'CASH' });
    expect(booked.status).toBe(201);
    expect(booked.body.data).toMatchObject({ stops: [{ ...STOP, reachedAt: null }], currentStopIndex: 0, estFarePaise: est.body.data.fare.totalPaise });
  });

  test('scheduled rides accept stops', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const res = await request(t.app).post('/api/passenger/scheduled-rides').set(p.h)
      .send({ pickup: PICKUP, drop: DROP, stops: [STOP], paymentMethod: 'CASH', pickupAt: new Date(t.clock.now() + 2 * HOUR).toISOString() });
    expect(res.status).toBe(201);
    expect(res.body.data.stops).toEqual([STOP]);
  });

  test('captain marks stops in order while STARTED; navigation includes remaining stops', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const c = await t.captain('c1');
    const c2 = await t.captain('c2');
    const stops = [{ ...STOP, reachedAt: null }, { lat: 19.09, lng: 72.86, address: 'Kurla', reachedAt: null }];
    const r = await t.ride(p, c, { status: 'ACCEPTED', extra: { stops: JSON.stringify(stops), current_stop_index: 0 } });
    const url = (i) => `/api/captain/rides/${r.public_id}/stops/${i}/reached`;

    expect((await request(t.app).post(url(0)).set(c.h)).body.error.code).toBe('RIDE_NOT_STARTED');
    t.rideRepo._rides.find((x) => x.id === r.id).status = 'STARTED';
    expect((await request(t.app).post(url(0)).set(c2.h)).status).toBe(404);
    expect((await request(t.app).post(url(0)).set(p.h)).status).toBe(401);
    expect((await request(t.app).post(url(1)).set(c.h)).body.error.code).toBe('STOP_OUT_OF_ORDER');
    expect((await request(t.app).post(url(5)).set(c.h)).status).toBe(400);

    const nav = (q) => request(t.app).get(`/api/captain/navigation/route?fromLat=19.07&fromLng=72.87&toLat=${DROP.lat}&toLng=${DROP.lng}${q}`).set(c.h);
    t.routes.length = 0;
    expect((await nav(`&rideId=${r.public_id}`)).status).toBe(200);
    expect(t.routes[0].via).toHaveLength(2);

    const first = await request(t.app).post(url(0)).set(c.h);
    expect(first.status).toBe(200);
    expect(first.body.data.currentStopIndex).toBe(1);
    expect(first.body.data.stops[0].reachedAt).toEqual(expect.any(String));
    expect((await request(t.app).post(url(0)).set(c.h)).body.error.code).toBe('STOP_OUT_OF_ORDER');
    t.routes.length = 0;
    await nav(`&rideId=${r.public_id}`);
    expect(t.routes[0].via).toEqual([{ lat: 19.09, lng: 72.86 }]);
    expect((await request(t.app).post(url(1)).set(c.h)).body.data.currentStopIndex).toBe(2);
    expect((await request(t.app).get(`/api/passenger/rides/${r.public_id}`).set(p.h)).body.data.currentStopIndex).toBe(2);
    expect((await nav(`&rideId=${crypto.randomUUID()}`)).status).toBe(404);
  });
});

describe('captain goals and destination filter', () => {
  test('preferences, goal validation, daily destination limit with IST reset, deactivate', async () => {
    const t = await setup();
    const c = await t.captain('c1');
    const p = await t.login('passenger', 'p1');
    expect((await request(t.app).get('/api/captain/preferences').set(c.h)).body.data).toEqual({ dailyGoalPaise: null, destination: null, destUsesLeft: 2 });
    expect((await request(t.app).get('/api/passenger/preferences').set(p.h)).status).toBe(404);
    expect((await request(t.app).put('/api/captain/preferences').set(c.h).send({ dailyGoalPaise: 2000000 })).status).toBe(400);
    expect((await request(t.app).put('/api/captain/preferences').set(c.h).send({ dailyGoalPaise: 50000 })).body.data.dailyGoalPaise).toBe(50000);

    const dest = { lat: DROP.lat, lng: DROP.lng, address: 'Home', radiusM: 2000 };
    expect((await request(t.app).post('/api/captain/destination').set(c.h).send({ ...dest, radiusM: 500 })).status).toBe(400);
    const a1 = await request(t.app).post('/api/captain/destination').set(c.h).send(dest);
    expect(a1.body.data).toEqual({ dailyGoalPaise: 50000, destination: { lat: DROP.lat, lng: DROP.lng, address: 'Home', radiusM: 2000, active: true }, destUsesLeft: 1 });
    expect((await request(t.app).delete('/api/captain/destination').set(c.h)).body.data.destination.active).toBe(false);
    expect((await request(t.app).post('/api/captain/destination').set(c.h).send(dest)).body.data.destUsesLeft).toBe(0);
    const over = await request(t.app).post('/api/captain/destination').set(c.h).send(dest);
    expect(over.status).toBe(429);
    expect(over.body.error.code).toBe('DEST_LIMIT');
    await t.clock.advance(24 * HOUR);
    expect((await request(t.app).post('/api/captain/destination').set(c.h).send(dest)).status).toBe(200);
  });

  test('matching skips a captain whose destination is far from the drop; offers when near', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const c = await t.captain('c1');
    await request(t.app).post('/api/captain/availability').set(c.h).send({ online: true, lat: PICKUP.lat + 0.002, lng: PICKUP.lng });
    // Destination ~20 km away from the drop.
    await request(t.app).post('/api/captain/destination').set(c.h).send({ lat: 18.95, lng: 72.83, radiusM: 3000 });
    const est = (await request(t.app).post('/api/passenger/fare/estimate').set(p.h).send({ pickup: PICKUP, drop: DROP })).body.data;
    const r1 = (await request(t.app).post('/api/passenger/rides').set(p.h).send({ quoteToken: est.quoteToken, paymentMethod: 'CASH' })).body.data;
    expect(t.notifier.events.some((e) => e.event === 'offer:new' && e.to === `user:${c.user.id}`)).toBe(false);
    await request(t.app).post(`/api/passenger/rides/${r1.id}/cancel`).set(p.h).send({});

    await request(t.app).post('/api/captain/destination').set(c.h).send({ lat: DROP.lat + 0.005, lng: DROP.lng, radiusM: 3000 });
    const est2 = (await request(t.app).post('/api/passenger/fare/estimate').set(p.h).send({ pickup: PICKUP, drop: DROP })).body.data;
    const r2 = (await request(t.app).post('/api/passenger/rides').set(p.h).send({ quoteToken: est2.quoteToken, paymentMethod: 'CASH' })).body.data;
    const offer = t.notifier.last('offer:new', `user:${c.user.id}`);
    expect(offer.payload).toMatchObject({ rideId: r2.id, stops: [] });
  });

  test('completing a ride inside the destination radius deactivates it; goal progress', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const c = await t.captain('c1');
    await request(t.app).put('/api/captain/preferences').set(c.h).send({ dailyGoalPaise: 20000 });
    await request(t.app).post('/api/captain/destination').set(c.h).send({ lat: DROP.lat, lng: DROP.lng, radiusM: 1000 });
    const r = await t.ride(p, c, { status: 'STARTED' });
    const done = await request(t.app).post(`/api/captain/rides/${r.public_id}/complete`).set(c.h);
    expect(done.status).toBe(200);
    expect((await request(t.app).get('/api/captain/preferences').set(c.h)).body.data.destination.active).toBe(false);

    await t.topUp(p.user.id, 5000);
    await request(t.app).post(`/api/passenger/rides/${r.public_id}/tip`).set(p.h).send({ amountPaise: 2000 });
    const fare = done.body.data.finalFarePaise;
    const g = (await request(t.app).get('/api/captain/goal-progress').set(c.h)).body.data;
    expect(g).toEqual({
      date: '2026-10-16', earnedTodayPaise: fare, tipsTodayPaise: 2000, ridesToday: 1, dailyGoalPaise: 20000,
      percent: Math.min(100, Math.round(((fare + 2000) / 20000) * 100)),
    });
    expect((await request(t.app).get('/api/passenger/goal-progress').set(p.h)).status).toBe(404);
  });
});
