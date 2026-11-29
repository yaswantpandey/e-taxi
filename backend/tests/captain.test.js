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
const { createLocalStorage } = require('../src/lib/storage');
const { createMemoryRepo, createFakeGoogle, fakeIdToken } = require('./helpers/memoryRepo');
const { createMemoryCaptainRepo } = require('./helpers/memoryCaptainRepo');

const key = () => crypto.randomBytes(32).toString('base64');
const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'etaxi-up-'));
const config = loadConfig({
  NODE_ENV: 'test', DB_USER: 'u', DB_PASSWORD: 'p', DB_NAME: 'd',
  JWT_ACCESS_SECRET: key(), DATA_ENCRYPTION_KEY: key(), SIGNED_URL_SECRET: key(), CSRF_SECRET: key(),
  GOOGLE_CLIENT_IDS: 'a.apps.googleusercontent.com',
  NOMINATIM_BASE_URL: 'https://n.example', OSRM_BASE_URL: 'https://o.example', MAPS_USER_AGENT: 'E-Taxi test',
  UPLOAD_DIR: uploadDir, UPLOAD_MAX_BYTES: String(200 * 1024),
});

// Minimal valid-looking files by magic bytes.
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(500)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(500)]);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF');

async function setup() {
  const repo = createMemoryRepo();
  const captainRepo = createMemoryCaptainRepo(repo);
  const auditLog = [];
  const audit = { record: async (req, e) => auditLog.push({ adminId: req.user.id, ...e }) };
  const storage = createLocalStorage(uploadDir);
  const container = buildContainer(config, { repo, captainRepo, verifyGoogle: createFakeGoogle(), audit, storage });
  const app = createApp(config, container);

  const loginMobile = async (role, sub, email) =>
    (await request(app).post(`/api/${role}/auth/google`).send({ idToken: fakeIdToken(sub, email), client: 'MOBILE' })).body.data;

  async function adminToken() {
    await repo.createAdmin({ email: 'boss@corp.com', name: 'Boss' });
    const s1 = await loginMobile('admin', 'gAdmin', 'boss@corp.com');
    const en = await request(app).post('/api/admin/auth/totp/enroll').send({ mfaToken: s1.mfaToken });
    const v = await request(app).post('/api/admin/auth/totp/verify').send({ mfaToken: s1.mfaToken, code: authenticator.generate(en.body.data.secret), client: 'MOBILE' });
    return v.body.data.accessToken;
  }
  return { app, repo, captainRepo, auditLog, loginMobile, adminToken };
}

const bearer = (t) => ({ Authorization: `Bearer ${t}` });
const vehicle = { vehicleNumber: 'mh 12 ab 1234', model: 'Tata Nexon EV', batteryKwh: 40.5, seats: 4 };
const upload = (app, token, type, buf, mime, name = 'f.bin') =>
  request(app).post(`/api/captain/documents/${type}`).set(bearer(token)).attach('file', buf, { filename: name, contentType: mime });

async function fullyOnboard(app, token) {
  await request(app).put('/api/captain/vehicle').set(bearer(token)).send(vehicle);
  await upload(app, token, 'driving-license', PDF, 'application/pdf');
  await upload(app, token, 'vehicle-rc', JPEG, 'image/jpeg');
  await upload(app, token, 'vehicle-photo', PNG, 'image/png');
}

describe('captain onboarding', () => {
  test('new captain starts PENDING with a checklist; vehicle number is normalized; EV only', async () => {
    const { app, loginMobile } = await setup();
    const { accessToken } = await loginMobile('captain', 'c1', 'c1@gmail.com');
    const ob = await request(app).get('/api/captain/onboarding').set(bearer(accessToken));
    expect(ob.body.data).toMatchObject({ approvalStatus: 'PENDING', checklist: { readyForReview: false, vehicleSubmitted: false } });

    const v = await request(app).put('/api/captain/vehicle').set(bearer(accessToken)).send(vehicle);
    expect(v.status).toBe(200);
    expect(v.body.data).toMatchObject({ vehicleNumber: 'MH12AB1234', fuelType: 'ELECTRIC', evType: 'BEV' });

    const ice = await request(app).put('/api/captain/vehicle').set(bearer(accessToken)).send({ ...vehicle, evType: 'PETROL' });
    expect(ice.status).toBe(400);
    const extra = await request(app).put('/api/captain/vehicle').set(bearer(accessToken)).send({ ...vehicle, fuelType: 'DIESEL' });
    expect(extra.status).toBe(400); // strict schema: unknown keys rejected
    const badNum = await request(app).put('/api/captain/vehicle').set(bearer(accessToken)).send({ ...vehicle, vehicleNumber: "1'; DROP TABLE x;--" });
    expect(badNum.status).toBe(400);
  });

  test('duplicate vehicle number across captains is rejected', async () => {
    const { app, loginMobile } = await setup();
    const a = await loginMobile('captain', 'c1', 'c1@gmail.com');
    const b = await loginMobile('captain', 'c2', 'c2@gmail.com');
    await request(app).put('/api/captain/vehicle').set(bearer(a.accessToken)).send(vehicle);
    const r = await request(app).put('/api/captain/vehicle').set(bearer(b.accessToken)).send(vehicle);
    expect(r.status).toBe(409);
  });

  test('passenger cannot use captain onboarding endpoints', async () => {
    const { app, loginMobile } = await setup();
    const p = await loginMobile('passenger', 'p1', 'p1@gmail.com');
    expect((await request(app).get('/api/captain/onboarding').set(bearer(p.accessToken))).status).toBe(401);
    expect((await upload(app, p.accessToken, 'vehicle-rc', JPEG, 'image/jpeg')).status).toBe(401);
  });
});

describe('secure document upload', () => {
  test('valid files are stored under random names outside the web root; original filename never used', async () => {
    const { app, loginMobile, captainRepo } = await setup();
    const { accessToken } = await loginMobile('captain', 'c1', 'c1@gmail.com');
    const r = await upload(app, accessToken, 'driving-license', PDF, 'application/pdf', '../../etc/passwd.pdf');
    expect(r.status).toBe(201);
    const stored = captainRepo._docs[0];
    expect(stored.storage_key).toMatch(/^[0-9a-f-]{36}\.pdf$/);
    expect(fs.existsSync(path.join(uploadDir, stored.storage_key))).toBe(true);
    expect(stored.sha256).toHaveLength(64);
    expect(r.body.data.url).toMatch(/^\/api\/files\/[0-9a-f-]{36}\?v=.+&exp=\d+&sig=[0-9a-f]{64}$/);
  });

  test.each([
    ['disallowed declared type', Buffer.from('<svg onload=alert(1)>'), 'image/svg+xml', 415],
    ['spoofed type: HTML sent as image/jpeg', Buffer.from('<html><script>alert(1)</script></html>'), 'image/jpeg', 415],
    ['declared PNG but content is JPEG', JPEG, 'image/png', 415],
    ['JPEG header with embedded script (polyglot)', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from('<script>x</script>')]), 'image/jpeg', 415],
    ['PDF with JavaScript action', Buffer.from('%PDF-1.4 /OpenAction << /S /JavaScript /JS (app.alert(1)) >>'), 'application/pdf', 415],
    ['oversized file', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(300 * 1024)]), 'image/jpeg', 413],
  ])('rejects %s', async (_n, buf, mime, status) => {
    const { app, loginMobile } = await setup();
    const { accessToken } = await loginMobile('captain', 'c1', 'c1@gmail.com');
    const r = await upload(app, accessToken, 'vehicle-rc', buf, mime);
    expect(r.status).toBe(status);
  });

  test('vehicle photo must be an image; unknown doc type is 400', async () => {
    const { app, loginMobile } = await setup();
    const { accessToken } = await loginMobile('captain', 'c1', 'c1@gmail.com');
    expect((await upload(app, accessToken, 'vehicle-photo', PDF, 'application/pdf')).status).toBe(415);
    expect((await upload(app, accessToken, 'passport', JPEG, 'image/jpeg')).status).toBe(400);
  });

  test('re-upload supersedes the previous document of the same type', async () => {
    const { app, loginMobile } = await setup();
    const { accessToken } = await loginMobile('captain', 'c1', 'c1@gmail.com');
    await upload(app, accessToken, 'vehicle-rc', JPEG, 'image/jpeg');
    await upload(app, accessToken, 'vehicle-rc', PNG, 'image/png');
    const ob = await request(app).get('/api/captain/onboarding').set(bearer(accessToken));
    expect(ob.body.data.documents.filter((d) => d.type === 'VEHICLE_RC')).toHaveLength(1);
    expect(ob.body.data.documents[0].mimeType).toBe('image/png');
  });
});

describe('signed document URLs (no public access, IDOR-safe)', () => {
  test('owner link works with hardened headers; tampered, expired or other-viewer links fail', async () => {
    const { app, loginMobile } = await setup();
    const a = await loginMobile('captain', 'c1', 'c1@gmail.com');
    const b = await loginMobile('captain', 'c2', 'c2@gmail.com');
    const url = (await upload(app, a.accessToken, 'vehicle-rc', JPEG, 'image/jpeg')).body.data.url;

    const okRes = await request(app).get(url);
    expect(okRes.status).toBe(200);
    expect(okRes.headers['content-type']).toBe('image/jpeg');
    expect(okRes.headers['x-content-type-options']).toBe('nosniff');
    expect(okRes.headers['cache-control']).toBe('private, no-store');
    expect(okRes.headers['content-security-policy']).toMatch(/sandbox/);

    const tampered = url.replace(/sig=([0-9a-f])/, (m, c) => `sig=${c === 'a' ? 'b' : 'a'}`);
    expect((await request(app).get(tampered)).status).toBe(403);

    // Re-binding the link to captain B (an IDOR attempt) breaks the signature.
    const bUser = (await request(app).get('/api/captain/auth/me').set(bearer(b.accessToken))).body.data.user;
    const rebound = url.replace(/v=[^&]+/, `v=${bUser.id}`);
    expect((await request(app).get(rebound)).status).toBe(403);

    const expired = url.replace(/exp=\d+/, 'exp=1000');
    expect((await request(app).get(expired)).status).toBe(403);

    // Bare path without signature is never served.
    expect((await request(app).get(url.split('?')[0])).status).toBe(400);
  });
});

describe('admin approval flow and go-online gating', () => {
  test('unapproved captain cannot go online; approval requires complete onboarding; full lifecycle audited', async () => {
    const { app, loginMobile, adminToken, auditLog, captainRepo } = await setup();
    const cap = await loginMobile('captain', 'c1', 'c1@gmail.com');
    const capId = (await request(app).get('/api/captain/auth/me').set(bearer(cap.accessToken))).body.data.user.id;
    const admin = await adminToken();
    const goOnline = () => request(app).post('/api/captain/availability').set(bearer(cap.accessToken)).send({ online: true, lat: 19.07, lng: 72.87 });

    expect((await goOnline()).status).toBe(403);

    const early = await request(app).post(`/api/admin/captains/${capId}/approve`).set(bearer(admin));
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('ONBOARDING_INCOMPLETE');

    await fullyOnboard(app, cap.accessToken);

    const pending = await request(app).get('/api/admin/captains?status=PENDING').set(bearer(admin));
    expect(pending.body.data.items.map((c) => c.id)).toContain(capId);

    const detail = await request(app).get(`/api/admin/captains/${capId}`).set(bearer(admin));
    expect(detail.body.data.documents).toHaveLength(3);
    // Admin's signed link opens the captain's document.
    expect((await request(app).get(detail.body.data.documents[0].url)).status).toBe(200);

    expect((await request(app).post(`/api/admin/captains/${capId}/approve`).set(bearer(admin))).status).toBe(200);
    expect(captainRepo._docs.filter((d) => d.status === 'APPROVED')).toHaveLength(3);

    expect((await goOnline()).status).toBe(200);
    expect((await request(app).post('/api/captain/availability').set(bearer(cap.accessToken)).send({ online: true })).status).toBe(400); // location required

    // Approved captains can't silently swap vehicle or documents.
    expect((await request(app).put('/api/captain/vehicle').set(bearer(cap.accessToken)).send({ ...vehicle, model: 'Other EV' })).status).toBe(409);
    expect((await upload(app, cap.accessToken, 'vehicle-rc', JPEG, 'image/jpeg')).status).toBe(409);

    // Suspend forces offline and blocks going online.
    expect((await request(app).post(`/api/admin/captains/${capId}/suspend`).set(bearer(admin)).send({ reason: 'Customer complaints' })).status).toBe(200);
    expect([...captainRepo._profiles.values()][0].is_online).toBe(false);
    expect((await goOnline()).status).toBe(403);

    // Illegal transition.
    expect((await request(app).post(`/api/admin/captains/${capId}/approve`).set(bearer(admin))).status).toBe(409);
    expect((await request(app).post(`/api/admin/captains/${capId}/reinstate`).set(bearer(admin))).status).toBe(200);

    expect(auditLog.map((a) => a.action)).toEqual(['CAPTAIN_APPROVE', 'CAPTAIN_SUSPEND', 'CAPTAIN_REINSTATE']);
    expect(auditLog[1]).toMatchObject({ targetType: 'CAPTAIN', targetId: capId, before: { approval_status: 'APPROVED' } });
  });

  test('reject requires a reason; rejected captain re-uploading goes back to PENDING', async () => {
    const { app, loginMobile, adminToken } = await setup();
    const cap = await loginMobile('captain', 'c1', 'c1@gmail.com');
    const capId = (await request(app).get('/api/captain/auth/me').set(bearer(cap.accessToken))).body.data.user.id;
    const admin = await adminToken();
    await fullyOnboard(app, cap.accessToken);

    expect((await request(app).post(`/api/admin/captains/${capId}/reject`).set(bearer(admin)).send({})).status).toBe(400);
    expect((await request(app).post(`/api/admin/captains/${capId}/reject`).set(bearer(admin)).send({ reason: 'RC photo is blurry' })).status).toBe(200);

    const ob = await request(app).get('/api/captain/onboarding').set(bearer(cap.accessToken));
    expect(ob.body.data).toMatchObject({ approvalStatus: 'REJECTED', rejectionReason: 'RC photo is blurry' });

    await upload(app, cap.accessToken, 'vehicle-rc', JPEG, 'image/jpeg');
    const ob2 = await request(app).get('/api/captain/onboarding').set(bearer(cap.accessToken));
    expect(ob2.body.data.approvalStatus).toBe('PENDING');
  });

  test('document review: rejecting needs a note; per-document review is audited', async () => {
    const { app, loginMobile, adminToken, auditLog } = await setup();
    const cap = await loginMobile('captain', 'c1', 'c1@gmail.com');
    const admin = await adminToken();
    const doc = (await upload(app, cap.accessToken, 'vehicle-rc', JPEG, 'image/jpeg')).body.data;
    expect((await request(app).post(`/api/admin/documents/${doc.id}/review`).set(bearer(admin)).send({ status: 'REJECTED' })).status).toBe(400);
    expect((await request(app).post(`/api/admin/documents/${doc.id}/review`).set(bearer(admin)).send({ status: 'REJECTED', note: 'Expired RC' })).status).toBe(200);
    expect(auditLog[0]).toMatchObject({ action: 'DOCUMENT_REJECTED', targetType: 'DOCUMENT', targetId: doc.id });
  });

  test('captain token cannot call admin approval endpoints', async () => {
    const { app, loginMobile } = await setup();
    const cap = await loginMobile('captain', 'c1', 'c1@gmail.com');
    const capId = (await request(app).get('/api/captain/auth/me').set(bearer(cap.accessToken))).body.data.user.id;
    expect((await request(app).post(`/api/admin/captains/${capId}/approve`).set(bearer(cap.accessToken))).status).toBe(401);
  });
});
