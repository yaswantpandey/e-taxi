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
const { haversineM } = require('../src/modules/maps/service');
const { istYmd } = require('../src/modules/admin/features.service');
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
  UPLOAD_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'etaxi-adminfeat-')),
});
const CFG = { id: 1, base_fare_paise: 3000, per_km_paise: 1200, per_min_paise: 150, min_fare_paise: 5000, cancellation_fee_paise: 2000, free_cancel_window_sec: 120, currency: 'INR' };
const PICKUP = { lat: 19.076, lng: 72.8777, address: 'CST' };
const DROP = { lat: 19.1197, lng: 72.8468, address: 'Andheri' };
const DAY = 86400000;
const HOUR = 3600000;
let n = 0;

// Every repo is an in-memory fake passed explicitly, so nothing here can reach MySQL.
async function setup() {
  const clock = createManualClock(Date.UTC(2026, 9, 16, 6, 30));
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
    db: () => { throw new Error('DB must not be used in tests'); },
  });
  const app = createApp(config, container);

  async function login(role, sub) {
    const d = (await request(app).post(`/api/${role}/auth/google`).send({ idToken: fakeIdToken(sub, `${sub}@gmail.com`), client: 'MOBILE' })).body.data;
    return { user: repo._users.find((u) => u.google_sub === sub), h: { Authorization: `Bearer ${d.accessToken}` } };
  }
  async function captain(sub) {
    const c = await login('captain', sub);
    await captainRepo.upsertVehicle(c.user.id, { vehicleNumber: `MH02AB${String(1000 + ++n).slice(-4)}`, model: 'Tata Tigor EV', evType: 'BEV', seats: 4, color: 'White' });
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
  async function ride(p, c, { status = 'COMPLETED', method = 'CASH', fare = 12800, at = clock.now(), extra = {} } = {}) {
    const r = await rideRepo.createRide({
      public_id: crypto.randomUUID(), passenger_id: p.user.id, status: 'SEARCHING', pickup_lat: PICKUP.lat, pickup_lng: PICKUP.lng,
      drop_lat: DROP.lat, drop_lng: DROP.lng, pickup_address: PICKUP.address, drop_address: DROP.address, fare_config_id: 1,
      est_distance_m: 6200, est_duration_s: 900, est_fare_paise: fare, payment_method: method,
    });
    const row = rideRepo._rides.find((x) => x.id === r.id);
    Object.assign(row, {
      status, captain_id: c ? c.user.id : null, requested_at: new Date(at), accepted_at: new Date(at),
      final_fare_paise: status === 'COMPLETED' ? fare : null, completed_at: status === 'COMPLETED' ? new Date(clock.now()) : null, discount_paise: 0, ...extra,
    });
    return row;
  }
  return { app, clock, repo, captainRepo, rideRepo, tripsRepo, audit, notifier, features, login, captain, admin, ride };
}

describe('admin feature endpoints: access control', () => {
  const ENDPOINTS = [
    ['get', '/api/admin/ratings'], ['get', '/api/admin/ratings/lowest-captains'], ['post', '/api/admin/ratings/1/hide'], ['post', '/api/admin/ratings/1/unhide'],
    ['get', '/api/admin/scheduled-rides'], ['post', `/api/admin/scheduled-rides/${crypto.randomUUID()}/cancel`],
    ['get', '/api/admin/referrals/summary'], ['get', '/api/admin/referrals'], ['get', '/api/admin/referrals/leaderboard'],
    ['post', `/api/admin/rides/${crypto.randomUUID()}/messages/view`], ['get', '/api/admin/analytics'],
  ];

  test('no token, passenger token and captain token are all rejected', async () => {
    const t = await setup();
    const p = await t.login('passenger', 'p1');
    const c = await t.captain('c1');
    for (const [m, url] of ENDPOINTS) {
      expect((await request(t.app)[m](url).send({ reason: 'looking into it' })).status).toBe(401);
      expect((await request(t.app)[m](url).set(p.h).send({ reason: 'looking into it' })).status).toBe(401);
      expect((await request(t.app)[m](url).set(c.h).send({ reason: 'looking into it' })).status).toBe(401);
    }
    expect(t.audit.logs).toHaveLength(0);
  });

  test('blocked admin gets 403', async () => {
    const t = await setup();
    const a = await t.admin();
    a.user = t.repo._users.find((u) => u.id === a.user.id);
    a.user.status = 'BLOCKED';
    const res = await request(t.app).get('/api/admin/analytics').set(a.h);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('ACCOUNT_BLOCKED');
  });
});

describe('admin ratings', () => {
  async function rated() {
    const t = await setup();
    const a = await t.admin();
    const c = await t.captain('c1');
    const c2 = await t.captain('c2');
    const ps = [await t.login('passenger', 'p1'), await t.login('passenger', 'p2'), await t.login('passenger', 'p3')];
    for (const [i, stars] of [5, 5, 1].entries()) {
      const r = await t.ride(ps[i], c);
      expect((await request(t.app).post(`/api/passenger/rides/${r.public_id}/rating`).set(ps[i].h).send({ stars, comment: `c${stars}` })).status).toBe(201);
    }
    // c2 has only two ratings -> excluded from lowest list.
    for (const i of [0, 1]) {
      const r = await t.ride(ps[i], c2);
      await request(t.app).post(`/api/passenger/rides/${r.public_id}/rating`).set(ps[i].h).send({ stars: 1 });
    }
    // One captain -> passenger rating.
    const r = await t.ride(ps[0], c);
    await request(t.app).post(`/api/captain/rides/${r.public_id}/rating`).set(c.h).send({ stars: 2 });
    return { t, a, c, c2, ps };
  }

  test('list is paginated, filterable by stars and rater role', async () => {
    const { t, a } = await rated();
    const all = (await request(t.app).get('/api/admin/ratings').set(a.h)).body.data;
    expect(all).toMatchObject({ total: 6, page: 1, pageSize: 25 });
    expect(all.items[0]).toMatchObject({ stars: 2, raterRole: 'CAPTAIN', rateeRole: 'PASSENGER', raterName: 'c1', rateeName: 'p1', hidden: false });
    expect(all.items[0].ridePublicId).toMatch(/^[0-9a-f-]{36}$/);

    const low = (await request(t.app).get('/api/admin/ratings?maxStars=2&role=PASSENGER').set(a.h)).body.data;
    expect(low.total).toBe(3);
    expect(low.items.every((r) => r.stars <= 2 && r.raterRole === 'PASSENGER')).toBe(true);
    expect((await request(t.app).get('/api/admin/ratings?minStars=5').set(a.h)).body.data.total).toBe(2);
    const p2 = (await request(t.app).get('/api/admin/ratings?page=2&limit=4').set(a.h)).body.data;
    expect(p2).toMatchObject({ total: 6, page: 2, pageSize: 4 });
    expect(p2.items).toHaveLength(2);

    expect((await request(t.app).get('/api/admin/ratings?minStars=4&maxStars=2').set(a.h)).status).toBe(400);
    expect((await request(t.app).get('/api/admin/ratings?minStars=9').set(a.h)).status).toBe(400);
    expect((await request(t.app).get('/api/admin/ratings?role=ADMIN').set(a.h)).status).toBe(400);
  });

  test('lowest captains need at least 3 ratings, ascending', async () => {
    const { t, a } = await rated();
    const list = (await request(t.app).get('/api/admin/ratings/lowest-captains').set(a.h)).body.data;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: 'c1', email: 'c1@gmail.com', ratingAvg: 3.67, ratingCount: 3 });
  });

  test('hide recomputes the ratee average excluding hidden ratings; unhide restores it; audited', async () => {
    const { t, a, c } = await rated();
    const one = t.tripsRepo._ratings.find((r) => r.ratee_id === c.user.id && r.stars === 1);

    expect((await request(t.app).post(`/api/admin/ratings/${one.id}/hide`).set(a.h).send({ reason: 'x' })).status).toBe(400);
    expect((await request(t.app).post(`/api/admin/ratings/${one.id}/hide`).set(a.h).send({})).status).toBe(400);
    expect((await request(t.app).post('/api/admin/ratings/99999/hide').set(a.h).send({ reason: 'abusive language' })).status).toBe(404);
    expect((await request(t.app).post('/api/admin/ratings/abc/hide').set(a.h).send({ reason: 'abusive language' })).status).toBe(400);

    const hide = await request(t.app).post(`/api/admin/ratings/${one.id}/hide`).set(a.h).send({ reason: 'abusive language' });
    expect(hide.status).toBe(200);
    expect(hide.body.data).toEqual({ id: one.id, hidden: true, ratingAvg: 5, ratingCount: 2 });
    expect(t.captainRepo._profiles.get(c.user.id)).toMatchObject({ rating_avg: 5, rating_count: 2 });
    expect((await request(t.app).get('/api/captain/profile-rating').set(c.h)).body.data).toEqual({ ratingAvg: 5, ratingCount: 2 });
    // Hidden review no longer shown to the captain.
    expect((await request(t.app).get('/api/captain/ratings').set(c.h)).body.data.items.map((r) => r.stars)).toEqual([5, 5]);
    const row = (await request(t.app).get('/api/admin/ratings?maxStars=1&role=PASSENGER').set(a.h)).body.data.items.find((r) => r.id === one.id);
    expect(row).toMatchObject({ hidden: true, hiddenReason: 'abusive language' });
    expect(t.audit.logs.at(-1)).toMatchObject({ action: 'RATING_HIDE', target_type: 'RATING', target_id: String(one.id), after_state: { hidden: true, reason: 'abusive language', ratingAvg: 5, ratingCount: 2 } });

    const again = await request(t.app).post(`/api/admin/ratings/${one.id}/hide`).set(a.h).send({ reason: 'abusive language' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('NO_CHANGE');

    // A new rating after hiding keeps the running average consistent with the visible set.
    const p4 = await t.login('passenger', 'p4');
    const r4 = await t.ride(p4, c);
    await request(t.app).post(`/api/passenger/rides/${r4.public_id}/rating`).set(p4.h).send({ stars: 2 });
    expect(t.captainRepo._profiles.get(c.user.id)).toMatchObject({ rating_avg: 4, rating_count: 3 });

    const un = await request(t.app).post(`/api/admin/ratings/${one.id}/unhide`).set(a.h);
    expect(un.body.data).toEqual({ id: one.id, hidden: false, ratingAvg: 3.25, ratingCount: 4 });
    expect(t.audit.logs.at(-1)).toMatchObject({ action: 'RATING_UNHIDE', before_state: { hidden: true, reason: 'abusive language' } });
    expect((await request(t.app).post(`/api/admin/ratings/${one.id}/unhide`).set(a.h)).status).toBe(409);
  });

  test('hiding a captain->passenger rating updates the passenger profile', async () => {
    const { t, a, ps } = await rated();
    const g = t.tripsRepo._ratings.find((r) => r.ratee_id === ps[0].user.id);
    await request(t.app).post(`/api/admin/ratings/${g.id}/hide`).set(a.h).send({ reason: 'retaliation' });
    expect(t.tripsRepo._passengerProfiles.get(ps[0].user.id)).toMatchObject({ rating_avg: 0, rating_count: 0 });
  });
});

describe('admin scheduled rides', () => {
  async function seeded() {
    const t = await setup();
    const a = await t.admin();
    const p = await t.login('passenger', 'p1');
    const mk = (status, h) => t.features.scheduledRepo.create({
      passenger_id: p.user.id, pickup_lat: PICKUP.lat, pickup_lng: PICKUP.lng, pickup_address: 'CST', drop_lat: DROP.lat, drop_lng: DROP.lng,
      drop_address: 'Andheri', payment_method: 'CASH', promo_code: null, pickup_at: new Date(t.clock.now() + h * HOUR), status, created_at: new Date(t.clock.now()),
    });
    const s1 = await mk('SCHEDULED', 2);
    const s2 = await mk('FAILED', 1);
    t.features.scheduledRepo._rows.find((x) => x.id === s2.id).fail_reason = 'No route';
    return { t, a, p, s1, s2 };
  }

  test('list with status filter and pagination shape', async () => {
    const { t, a, s1 } = await seeded();
    const all = (await request(t.app).get('/api/admin/scheduled-rides').set(a.h)).body.data;
    expect(all).toMatchObject({ total: 2, page: 1, pageSize: 25 });
    expect(all.items[0]).toMatchObject({ id: s1.public_id, status: 'SCHEDULED', passengerName: 'p1', passengerEmail: 'p1@gmail.com', pickup: { address: 'CST' }, drop: { address: 'Andheri' }, ridePublicId: null });
    const failed = (await request(t.app).get('/api/admin/scheduled-rides?status=FAILED').set(a.h)).body.data;
    expect(failed.items).toHaveLength(1);
    expect(failed.items[0]).toMatchObject({ status: 'FAILED', failReason: 'No route' });
    expect((await request(t.app).get('/api/admin/scheduled-rides?status=NOPE').set(a.h)).status).toBe(400);
  });

  test('cancel only SCHEDULED, requires reason, audits and notifies the passenger', async () => {
    const { t, a, p, s1, s2 } = await seeded();
    const url = (id) => `/api/admin/scheduled-rides/${id}/cancel`;
    expect((await request(t.app).post(url(s1.public_id)).set(a.h).send({})).status).toBe(400);
    expect((await request(t.app).post(url(crypto.randomUUID())).set(a.h).send({ reason: 'duplicate booking' })).status).toBe(404);
    const bad = await request(t.app).post(url(s2.public_id)).set(a.h).send({ reason: 'duplicate booking' });
    expect(bad.status).toBe(409);
    expect(bad.body.error.code).toBe('NOT_CANCELLABLE');

    const res = await request(t.app).post(url(s1.public_id)).set(a.h).send({ reason: 'duplicate booking' });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ id: s1.public_id, status: 'CANCELLED' });
    expect(t.features.scheduledRepo._rows.find((x) => x.id === s1.id).status).toBe('CANCELLED');
    expect(t.audit.logs.at(-1)).toMatchObject({ action: 'SCHEDULED_RIDE_CANCEL', target_id: s1.public_id, after_state: { status: 'CANCELLED', reason: 'duplicate booking' } });
    expect(t.notifier.last('scheduled:update', `user:${p.user.id}`).payload).toMatchObject({ id: s1.public_id, status: 'CANCELLED' });
    expect((await request(t.app).post(url(s1.public_id)).set(a.h).send({ reason: 'duplicate booking' })).status).toBe(409);
  });
});

describe('admin referrals', () => {
  test('summary, suspicious flags and leaderboard', async () => {
    const t = await setup();
    const a = await t.admin();
    const ref = await t.login('passenger', 'ref');
    const ref2 = await t.login('passenger', 'ref2');
    const base = t.clock.now();
    const rewards = t.features.referralRepo._rewards;
    // Slow, legit referral by ref2.
    const slow = await t.login('passenger', 'slow');
    Object.assign(slow.user = t.repo._users.find((u) => u.id === slow.user.id), { referred_by: ref2.user.id, referred_at: new Date(base - 3 * DAY) });
    rewards.push({ id: 1, referrer_id: ref2.user.id, referee_id: slow.user.id, ride_id: 1, amount_paise: 5000, created_at: new Date(base - 2 * DAY) });
    // ref refers 11 users inside 24 h; the first is rewarded 30 min after applying.
    for (let i = 0; i < 11; i++) {
      const u = await t.login('passenger', `e${i}`);
      Object.assign(t.repo._users.find((x) => x.id === u.user.id), { referred_by: ref.user.id, referred_at: new Date(base - (11 - i) * HOUR) });
      if (i === 0) rewards.push({ id: 2, referrer_id: ref.user.id, referee_id: u.user.id, ride_id: 2, amount_paise: 5000, created_at: new Date(base - 11 * HOUR + 30 * 60000) });
    }

    expect((await request(t.app).get('/api/admin/referrals/summary').set(a.h)).body.data).toEqual({ totalReferrals: 12, rewardedReferrals: 2, totalPaidPaise: 20000 });

    const page1 = (await request(t.app).get('/api/admin/referrals').set(a.h)).body.data;
    expect(page1).toMatchObject({ total: 12, page: 1, pageSize: 25 });
    const by = Object.fromEntries(page1.items.map((r) => [r.refereeEmail, r]));
    expect(by['slow@gmail.com']).toMatchObject({ referrerEmail: 'ref2@gmail.com', amountPaise: 5000, suspicious: false, suspiciousReason: null });
    expect(by['e0@gmail.com']).toMatchObject({ suspicious: true, suspiciousReason: 'rewarded within 1 hour of applying code', amountPaise: 5000 });
    expect(by['e9@gmail.com']).toMatchObject({ suspicious: false, rewardedAt: null });
    expect(by['e10@gmail.com']).toMatchObject({ suspicious: true, suspiciousReason: 'referrer had 11 referrals in 24 hours' });

    const board = (await request(t.app).get('/api/admin/referrals/leaderboard').set(a.h)).body.data;
    expect(board).toEqual([
      { name: 'ref', email: 'ref@gmail.com', count: 11, earnedPaise: 5000 },
      { name: 'ref2', email: 'ref2@gmail.com', count: 1, earnedPaise: 5000 },
    ]);
    expect((await request(t.app).get('/api/admin/referrals?page=0').set(a.h)).status).toBe(400);
  });
});

describe('admin ride chat view', () => {
  test('requires a reason, returns messages with sender names, audits every view', async () => {
    const t = await setup();
    const a = await t.admin();
    const p = await t.login('passenger', 'p1');
    const c = await t.captain('c1');
    const r = await t.ride(p, c);
    await t.features.chatRepo.insert({ ride_id: r.id, sender_id: p.user.id, sender_role: 'PASSENGER', body: 'Where are you?', created_at: new Date(t.clock.now()) });
    await t.features.chatRepo.insert({ ride_id: r.id, sender_id: c.user.id, sender_role: 'CAPTAIN', body: 'At the gate', created_at: new Date(t.clock.now() + 1000) });
    const url = (id) => `/api/admin/rides/${id}/messages/view`;

    expect((await request(t.app).post(url(r.public_id)).set(a.h).send({ reason: 'ab' })).status).toBe(400);
    expect((await request(t.app).post(url('not-a-uuid')).set(a.h).send({ reason: 'dispute review' })).status).toBe(400);
    expect((await request(t.app).post(url(crypto.randomUUID())).set(a.h).send({ reason: 'dispute review' })).status).toBe(404);
    expect(t.audit.logs).toHaveLength(0);

    const res = await request(t.app).post(url(r.public_id)).set(a.h).send({ reason: 'dispute review' });
    expect(res.status).toBe(200);
    expect(res.body.data.messages).toEqual([
      { id: expect.any(Number), senderRole: 'PASSENGER', senderName: 'p1', body: 'Where are you?', createdAt: expect.any(String) },
      { id: expect.any(Number), senderRole: 'CAPTAIN', senderName: 'c1', body: 'At the gate', createdAt: expect.any(String) },
    ]);
    expect(t.audit.logs.at(-1)).toMatchObject({ action: 'RIDE_CHAT_VIEW', target_type: 'RIDE', target_id: r.public_id, after_state: { reason: 'dispute review', messageCount: 2 } });
  });
});

describe('admin analytics', () => {
  test('totals, zero-filled daily series and payment mix', async () => {
    const t = await setup();
    const a = await t.admin();
    const c = await t.captain('c1');
    const c2 = await t.captain('c2');
    const p = await t.login('passenger', 'p1');
    const now = t.clock.now();
    await t.ride(p, c, { fare: 10000, method: 'CASH', at: now - 2 * DAY, extra: { discount_paise: 1000 } });
    await t.ride(p, c2, { fare: 20000, method: 'UPI', at: now - 2 * DAY });
    await t.ride(p, c, { fare: 30000, method: 'UPI', at: now });
    await t.ride(p, null, { status: 'CANCELLED', method: 'WALLET', at: now });
    await t.ride(p, c, { fare: 99999, at: now - 40 * DAY }); // out of range

    const today = istYmd(now);
    const from = istYmd(now - 6 * DAY);
    const res = await request(t.app).get(`/api/admin/analytics?from=${from}&to=${today}`).set(a.h);
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.totals).toEqual({ rides: 4, completed: 3, cancelled: 1, revenuePaise: 60000, discountPaise: 1000, avgFarePaise: 20000, activeCaptains: 2, newUsers: expect.any(Number) });
    expect(d.daily).toHaveLength(7);
    expect(d.daily[0]).toEqual({ date: from, rides: 0, completed: 0, cancelled: 0, revenuePaise: 0, discountPaise: 0 });
    expect(d.daily[4]).toEqual({ date: istYmd(now - 2 * DAY), rides: 2, completed: 2, cancelled: 0, revenuePaise: 30000, discountPaise: 1000 });
    expect(d.daily[6]).toEqual({ date: today, rides: 2, completed: 1, cancelled: 1, revenuePaise: 30000, discountPaise: 0 });
    expect(d.paymentMix).toEqual([{ method: 'UPI', count: 2 }, { method: 'CASH', count: 1 }, { method: 'WALLET', count: 1 }]);
  });

  test('defaults to the last 30 days; validates range', async () => {
    const t = await setup();
    const a = await t.admin();
    const d = (await request(t.app).get('/api/admin/analytics').set(a.h)).body.data;
    expect(d.daily).toHaveLength(30);
    expect(d.to).toBe(istYmd(t.clock.now()));
    expect(d.totals).toMatchObject({ rides: 0, revenuePaise: 0, avgFarePaise: 0 });

    const bad = async (q) => (await request(t.app).get(`/api/admin/analytics?${q}`).set(a.h)).status;
    expect(await bad('from=2026-01-10&to=2026-01-01')).toBe(400);
    expect(await bad('from=2024-01-01&to=2025-01-02')).toBe(400); // 368 days
    expect(await bad('from=2026-02-30&to=2026-03-02')).toBe(400);
    expect(await bad('from=16-10-2026')).toBe(400);
    expect((await request(t.app).get('/api/admin/analytics?from=2025-01-01&to=2025-12-31').set(a.h)).body.data.daily).toHaveLength(365);
    expect((await request(t.app).get('/api/admin/analytics?from=2024-01-01&to=2024-12-31').set(a.h)).body.data.daily).toHaveLength(366);
  });
});
