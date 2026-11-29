'use strict';
const crypto = require('crypto');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { authenticator } = require('otplib');
const { loadConfig } = require('../src/config');
const { createApp } = require('../src/app');
const { buildContainer } = require('../src/container');
const { createMemoryRepo, createFakeGoogle, fakeIdToken } = require('./helpers/memoryRepo');

const key = () => crypto.randomBytes(32).toString('base64');
const config = loadConfig({
  NODE_ENV: 'test', DB_USER: 'u', DB_PASSWORD: 'p', DB_NAME: 'd',
  JWT_ACCESS_SECRET: key(), DATA_ENCRYPTION_KEY: key(), SIGNED_URL_SECRET: key(), CSRF_SECRET: key(),
  GOOGLE_CLIENT_IDS: 'a.apps.googleusercontent.com',
  NOMINATIM_BASE_URL: 'https://n.example', OSRM_BASE_URL: 'https://o.example', MAPS_USER_AGENT: 'E-Taxi test',
});

function setup() {
  const repo = createMemoryRepo();
  const auditLog = [];
  const audit = { record: async (req, e) => auditLog.push({ adminId: req.user.id, ...e }) };
  const container = buildContainer(config, { repo, verifyGoogle: createFakeGoogle(), audit });
  return { app: createApp(config, container), repo, auditLog };
}

const login = (app, role, sub, email, client = 'WEB') =>
  request(app).post(`/api/${role}/auth/google`).send({ idToken: fakeIdToken(sub, email), client });

const cookiesOf = (res) => (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]);
const cookieVal = (res, name) => (cookiesOf(res).find((c) => c.startsWith(`${name}=`)) || '').split('=')[1];

describe('passenger & captain login', () => {
  test('first login on passenger route creates a PASSENGER; refresh cookie is httpOnly, SameSite=Strict, path-scoped', async () => {
    const { app, repo } = setup();
    const r = await login(app, 'passenger', 'g1', 'p1@gmail.com');
    expect(r.status).toBe(200);
    expect(r.body.data.user.role).toBe('PASSENGER');
    expect(r.body.data.isNewUser).toBe(true);
    expect(r.body.data.refreshToken).toBeUndefined(); // web never sees the refresh token in JS
    const rt = r.headers['set-cookie'].find((c) => c.startsWith('etaxi_rt_passenger='));
    expect(rt).toMatch(/HttpOnly/);
    expect(rt).toMatch(/SameSite=Strict/);
    expect(rt).toMatch(/Path=\/api\/passenger\/auth/);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(repo._tokens[0].token_hash).toHaveLength(64); // only the hash is stored
  });

  test('same Google account on the captain route gets 409 ROLE_CONFLICT, not a second role', async () => {
    const { app, repo } = setup();
    await login(app, 'passenger', 'g1', 'p1@gmail.com');
    const r = await login(app, 'captain', 'g1', 'p1@gmail.com');
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('ROLE_CONFLICT');
    expect(repo._users).toHaveLength(1);
    expect(repo._users[0].role).toBe('PASSENGER');
  });

  test('a different Google sub with an already-registered email also conflicts (no silent merge)', async () => {
    const { app } = setup();
    await login(app, 'captain', 'g1', 'c@gmail.com');
    const r = await login(app, 'passenger', 'g2', 'c@gmail.com');
    expect(r.status).toBe(409);
  });

  test('invalid Google token gets 401; malformed body gets 400', async () => {
    const { app } = setup();
    expect((await login(app, 'passenger', 'bad', 'x@gmail.com')).status).toBe(401);
    const r = await request(app).post('/api/passenger/auth/google').send({ idToken: 'not-a-jwt' });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('VALIDATION_ERROR');
  });

  test('blocked user cannot log in, and existing access tokens stop working immediately', async () => {
    const { app, repo } = setup();
    const r = await login(app, 'passenger', 'g1', 'p1@gmail.com');
    repo._users[0].status = 'BLOCKED';
    const me = await request(app).get('/api/passenger/auth/me').set('Authorization', `Bearer ${r.body.data.accessToken}`);
    expect(me.status).toBe(403);
    expect((await login(app, 'passenger', 'g1', 'p1@gmail.com')).status).toBe(403);
  });
});

describe('RBAC: tokens never cross namespaces', () => {
  test('passenger token is rejected on captain and admin routes', async () => {
    const { app } = setup();
    const { accessToken } = (await login(app, 'passenger', 'g1', 'p1@gmail.com')).body.data;
    const ok = await request(app).get('/api/passenger/auth/me').set('Authorization', `Bearer ${accessToken}`);
    expect(ok.status).toBe(200);
    for (const ns of ['captain', 'admin']) {
      const r = await request(app).get(`/api/${ns}/auth/me`).set('Authorization', `Bearer ${accessToken}`);
      expect(r.status).toBe(401);
    }
    const adm = await request(app).post('/api/admin/admins').set('Authorization', `Bearer ${accessToken}`).send({ email: 'x@y.com', name: 'X' });
    expect(adm.status).toBe(401);
  });

  test('forged token with role claim changed but original audience fails', async () => {
    const { app } = setup();
    const { accessToken } = (await login(app, 'captain', 'g1', 'c@gmail.com')).body.data;
    const decoded = jwt.decode(accessToken);
    const forged = jwt.sign({ role: 'ADMIN' }, 'wrong-secret', { audience: 'etaxi:admin', issuer: 'etaxi-api', subject: decoded.sub });
    const r = await request(app).get('/api/admin/auth/me').set('Authorization', `Bearer ${forged}`);
    expect(r.status).toBe(401);
  });

  test('alg=none tokens are rejected', async () => {
    const { app } = setup();
    const { accessToken } = (await login(app, 'passenger', 'g1', 'p1@gmail.com')).body.data;
    const p = jwt.decode(accessToken);
    const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify(p)).toString('base64url')}.x`;
    expect((await request(app).get('/api/passenger/auth/me').set('Authorization', `Bearer ${none}`)).status).toBe(401);
  });

  test('protected routes without a token get 401', async () => {
    const { app } = setup();
    expect((await request(app).get('/api/captain/anything')).status).toBe(401);
  });
});

describe('refresh rotation (web cookie + CSRF)', () => {
  async function webSession(app) {
    const r = await login(app, 'passenger', 'g1', 'p1@gmail.com');
    return { rt: cookieVal(r, 'etaxi_rt_passenger'), csrf: cookieVal(r, 'etaxi_csrf_passenger') };
  }
  const doRefresh = (app, rt, csrf, header = csrf) =>
    request(app)
      .post('/api/passenger/auth/refresh')
      .set('Cookie', [`etaxi_rt_passenger=${rt}`, `etaxi_csrf_passenger=${csrf}`])
      .set('X-CSRF-Token', header)
      .send({ client: 'WEB' });

  test('refresh without matching CSRF header gets 403', async () => {
    const { app } = setup();
    const { rt, csrf } = await webSession(app);
    expect((await doRefresh(app, rt, csrf, 'wrong')).status).toBe(403);
  });

  test('rotation issues a new token; reusing the old one revokes the whole family', async () => {
    const { app, repo } = setup();
    const { rt, csrf } = await webSession(app);
    const r1 = await doRefresh(app, rt, csrf);
    expect(r1.status).toBe(200);
    const rt2 = cookieVal(r1, 'etaxi_rt_passenger');
    const csrf2 = cookieVal(r1, 'etaxi_csrf_passenger');
    expect(rt2).not.toBe(rt);

    const replay = await doRefresh(app, rt, csrf);
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('REFRESH_REUSED');
    expect(repo._tokens.every((t) => t.revoked_at)).toBe(true);
    expect((await doRefresh(app, rt2, csrf2)).status).toBe(401); // legit holder is logged out too
  });

  test('passenger refresh token cannot be used on captain refresh endpoint', async () => {
    const { app } = setup();
    const r = await login(app, 'passenger', 'g1', 'p1@gmail.com', 'MOBILE');
    const x = await request(app).post('/api/captain/auth/refresh').send({ client: 'MOBILE', refreshToken: r.body.data.refreshToken });
    expect(x.status).toBe(401);
  });

  test('mobile: refresh token in body, rotation works, logout revokes', async () => {
    const { app } = setup();
    const r = await login(app, 'captain', 'g9', 'cap@gmail.com', 'MOBILE');
    const rt = r.body.data.refreshToken;
    expect(rt).toBeTruthy();
    expect(r.headers['set-cookie']).toBeUndefined();
    const r2 = await request(app).post('/api/captain/auth/refresh').send({ client: 'MOBILE', refreshToken: rt });
    expect(r2.status).toBe(200);
    const rt2 = r2.body.data.refreshToken;
    await request(app).post('/api/captain/auth/logout').send({ client: 'MOBILE', refreshToken: rt2 });
    expect((await request(app).post('/api/captain/auth/refresh').send({ client: 'MOBILE', refreshToken: rt2 })).status).toBe(401);
  });
});

describe('admin: no public signup, Google + mandatory TOTP', () => {
  test('unknown Google account cannot become admin', async () => {
    const { app, repo } = setup();
    const r = await login(app, 'admin', 'g1', 'random@gmail.com');
    expect(r.status).toBe(403);
    expect(repo._users).toHaveLength(0);
  });

  test('passenger account on admin route gets generic 403 (does not reveal role)', async () => {
    const { app } = setup();
    await login(app, 'passenger', 'g1', 'p1@gmail.com');
    const r = await login(app, 'admin', 'g1', 'p1@gmail.com');
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('NOT_AUTHORIZED');
  });

  test('seeded admin: Google login yields MFA challenge only, then enroll + verify, then replayed code rejected', async () => {
    const { app, repo, auditLog } = setup();
    await repo.createAdmin({ email: 'boss@corp.com', name: 'Boss' });

    const step1 = await login(app, 'admin', 'gA', 'boss@corp.com');
    expect(step1.status).toBe(200);
    expect(step1.body.data).toMatchObject({ mfaRequired: true, stage: 'ENROLL' });
    expect(step1.body.data.accessToken).toBeUndefined();

    // MFA token must not work as an access token.
    expect((await request(app).get('/api/admin/auth/me').set('Authorization', `Bearer ${step1.body.data.mfaToken}`)).status).toBe(401);

    const enroll = await request(app).post('/api/admin/auth/totp/enroll').send({ mfaToken: step1.body.data.mfaToken });
    expect(enroll.status).toBe(200);
    expect(repo._users[0].totp_secret_enc).toBeInstanceOf(Buffer); // encrypted at rest
    expect(repo._users[0].totp_secret_enc.toString()).not.toContain(enroll.body.data.secret);

    const bad = await request(app).post('/api/admin/auth/totp/verify').send({ mfaToken: step1.body.data.mfaToken, code: '000000' });
    expect(bad.status).toBe(401);

    const code = authenticator.generate(enroll.body.data.secret);
    const ok = await request(app).post('/api/admin/auth/totp/verify').send({ mfaToken: step1.body.data.mfaToken, code });
    expect(ok.status).toBe(200);
    expect(ok.body.data.user.role).toBe('ADMIN');
    expect(repo._users[0].totp_enabled).toBe(true);

    // Next login is VERIFY stage, and the same code cannot be replayed.
    const step2 = await login(app, 'admin', 'gA', 'boss@corp.com');
    expect(step2.body.data.stage).toBe('VERIFY');
    const replay = await request(app).post('/api/admin/auth/totp/verify').send({ mfaToken: step2.body.data.mfaToken, code });
    expect(replay.status).toBe(401);
    // Re-enrolling once enabled is refused.
    expect((await request(app).post('/api/admin/auth/totp/enroll').send({ mfaToken: step2.body.data.mfaToken })).status).toBe(400);

    // Admin can create another admin; action is audited.
    const created = await request(app).post('/api/admin/admins').set('Authorization', `Bearer ${ok.body.data.accessToken}`).send({ email: 'Ops@Corp.com', name: 'Ops' });
    expect(created.status).toBe(201);
    expect(created.body.data.email).toBe('ops@corp.com');
    expect(auditLog[0]).toMatchObject({ action: 'ADMIN_CREATE', targetType: 'USER' });
  });

  test('admin seed bound to one Google sub cannot be claimed by another Google account with same email', async () => {
    const { app, repo } = setup();
    await repo.createAdmin({ email: 'boss@corp.com', name: 'Boss' });
    await login(app, 'admin', 'gA', 'boss@corp.com');
    expect((await login(app, 'admin', 'gEvil', 'boss@corp.com')).status).toBe(403);
  });
});

describe('rate limiting', () => {
  test('login endpoint returns 429 after the limit', async () => {
    const { app } = setup();
    let last;
    for (let i = 0; i < 21; i++) last = await login(app, 'passenger', 'bad', 'x@gmail.com');
    expect(last.status).toBe(429);
    expect(last.body.error.code).toBe('RATE_LIMITED_LOGIN');
  });
});
