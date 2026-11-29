'use strict';
const crypto = require('crypto');
const request = require('supertest');
const { loadConfig } = require('../src/config');
const { createApp } = require('../src/app');

const key = () => crypto.randomBytes(32).toString('base64');
const baseEnv = () => ({
  NODE_ENV: 'test',
  DB_USER: 'u', DB_PASSWORD: 'p', DB_NAME: 'd',
  JWT_ACCESS_SECRET: key(), DATA_ENCRYPTION_KEY: key(), SIGNED_URL_SECRET: key(), CSRF_SECRET: key(),
  GOOGLE_CLIENT_IDS: 'a.apps.googleusercontent.com',
  NOMINATIM_BASE_URL: 'https://nominatim.example', OSRM_BASE_URL: 'https://osrm.example',
  MAPS_USER_AGENT: 'E-Taxi test',
  CORS_ORIGINS: 'http://localhost:5173',
});

describe('config', () => {
  test('loads valid env', () => {
    const c = loadConfig(baseEnv());
    expect(c.CORS_ORIGINS).toEqual(['http://localhost:5173']);
    expect(Object.isFrozen(c)).toBe(true);
  });
  test('rejects weak secrets without leaking values', () => {
    const env = { ...baseEnv(), JWT_ACCESS_SECRET: 'short' };
    expect(() => loadConfig(env)).toThrow(/JWT_ACCESS_SECRET/);
    try { loadConfig(env); } catch (e) { expect(e.message).not.toContain('short'); }
  });
  test('production forbids http/wildcard CORS and non-SSL DB', () => {
    expect(() => loadConfig({ ...baseEnv(), NODE_ENV: 'production', DB_SSL: 'true' })).toThrow(/CORS/);
    expect(() => loadConfig({ ...baseEnv(), NODE_ENV: 'production', CORS_ORIGINS: 'https://etaxi.in' })).toThrow(/DB_SSL/);
  });
});

describe('app shell', () => {
  const app = createApp(loadConfig(baseEnv()));
  test('health + helmet headers, no x-powered-by', async () => {
    const r = await request(app).get('/api/health');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ success: true, data: { status: 'up' } });
    expect(r.headers['x-powered-by']).toBeUndefined();
    expect(r.headers['x-content-type-options']).toBe('nosniff');
  });
  test('unknown route -> consistent 404', async () => {
    const r = await request(app).get('/api/nope');
    expect(r.status).toBe(404);
    expect(r.body.error.code).toBe('NOT_FOUND');
  });
  test('disallowed origin gets no CORS grant', async () => {
    const r = await request(app).get('/api/health').set('Origin', 'https://evil.example');
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
  });
  test('oversized body -> 413, no stack trace', async () => {
    const r = await request(app).post('/api/health').set('Content-Type', 'application/json').send(JSON.stringify({ a: 'x'.repeat(200000) }));
    expect(r.status).toBe(413);
    expect(JSON.stringify(r.body)).not.toMatch(/\.js:\d+/);
  });
  test('malformed JSON -> 400 BAD_JSON', async () => {
    const r = await request(app).post('/api/health').set('Content-Type', 'application/json').send('{bad');
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('BAD_JSON');
  });
});

describe('migrations', () => {
  test('all migration modules load and export up/down', () => {
    const fs = require('fs');
    const path = require('path');
    const dir = path.join(__dirname, '../src/db/migrations');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js'));
    expect(files.length).toBeGreaterThanOrEqual(6);
    for (const f of files) {
      const m = require(path.join(dir, f));
      expect(typeof m.up).toBe('function');
      expect(typeof m.down).toBe('function');
    }
  });
  test('fare schema has no surge/multiplier/peak column', () => {
    const fs = require('fs');
    const path = require('path');
    const src = fs.readFileSync(path.join(__dirname, '../src/db/migrations/20261014000003_fare_rides.js'), 'utf8');
    expect(src).not.toMatch(/'[a-z_]*(surge|multiplier|peak)[a-z_]*'/i);
  });
});
