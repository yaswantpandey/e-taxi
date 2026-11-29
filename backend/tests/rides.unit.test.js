'use strict';
const { TRANSITIONS, canTransition, assertTransition } = require('../src/modules/rides/stateMachine');
const { createLocationGuard, LIMITS } = require('../src/modules/rides/locationGuard');
const { createRideOtp } = require('../src/modules/rides/otp');
const crypto = require('crypto');

describe('ride state machine', () => {
  test.each([
    ['SEARCHING', 'ACCEPTED', 'SYSTEM', true],
    ['SEARCHING', 'NO_CAPTAIN', 'SYSTEM', true],
    ['SEARCHING', 'CANCELLED', 'PASSENGER', true],
    ['ACCEPTED', 'ARRIVED', 'CAPTAIN', true],
    ['ARRIVED', 'STARTED', 'CAPTAIN', true],
    ['STARTED', 'COMPLETED', 'CAPTAIN', true],
    ['STARTED', 'CANCELLED', 'ADMIN', true],
    // illegal
    ['SEARCHING', 'STARTED', 'CAPTAIN', false], // skip steps
    ['SEARCHING', 'ACCEPTED', 'PASSENGER', false], // wrong actor
    ['ACCEPTED', 'STARTED', 'CAPTAIN', false], // must arrive first
    ['ARRIVED', 'ACCEPTED', 'CAPTAIN', false], // backwards
    ['STARTED', 'CANCELLED', 'PASSENGER', false], // can't cancel a running trip
    ['STARTED', 'CANCELLED', 'CAPTAIN', false],
    ['COMPLETED', 'CANCELLED', 'ADMIN', false], // terminal
    ['CANCELLED', 'SEARCHING', 'SYSTEM', false],
    ['NO_CAPTAIN', 'SEARCHING', 'PASSENGER', false],
    ['ACCEPTED', 'ARRIVED', 'PASSENGER', false],
  ])('%s -> %s by %s = %s', (from, to, actor, expected) => {
    expect(canTransition(from, to, actor)).toBe(expected);
  });

  test('terminal states have no exits; assert throws 409', () => {
    for (const s of ['COMPLETED', 'CANCELLED', 'NO_CAPTAIN']) expect(Object.keys(TRANSITIONS[s])).toHaveLength(0);
    expect(() => assertTransition('COMPLETED', 'STARTED', 'CAPTAIN')).toThrow(expect.objectContaining({ status: 409, code: 'ILLEGAL_RIDE_TRANSITION' }));
    expect(Object.isFrozen(TRANSITIONS)).toBe(true);
  });
});

describe('location anti-spoofing guard', () => {
  let t;
  let flagged;
  const mk = () => { t = 1_800_000_000_000; flagged = []; return createLocationGuard({ now: () => t, onFlag: (id, r) => flagged.push([id, r]) }); };
  const at = (lat, lng, dtMs) => { t += dtMs; return { lat, lng, ts: t }; };

  test('accepts realistic driving', () => {
    const g = mk();
    expect(g.check(1, at(19.0, 72.8, 0)).ok).toBe(true);
    expect(g.check(1, at(19.0009, 72.8, 5000)).ok).toBe(true); // 100 m in 5 s = 72 km/h
  });

  test('rejects teleport jumps, impossible speed, replays and clock skew; flags repeat offenders', () => {
    const g = mk();
    g.check(1, at(19.0, 72.8, 0));
    expect(g.check(1, at(19.05, 72.8, 3000))).toMatchObject({ ok: false, reason: 'JUMP' }); // 5.5 km in 3 s
    expect(g.check(1, at(19.01, 72.8, 10000))).toMatchObject({ ok: false, reason: 'SPEED' }); // 1.1 km in 13 s ≈ 300 km/h
    expect(g.check(1, { lat: 19.0, lng: 72.8, ts: t - 60000 })).toMatchObject({ ok: false }); // replayed old fix
    expect(g.check(1, { lat: 19.0, lng: 72.8, ts: t + LIMITS.MAX_CLOCK_SKEW_MS + 1000 })).toMatchObject({ ok: false, reason: 'CLOCK_SKEW' });
    expect(g.check(1, at(19.2, 72.8, 2000)).ok).toBe(false); // 22 km in 15 s -> SPEED (5th strike)
    expect(flagged).toEqual([[1, 'SPEED']]);
    expect(g.isFlagged(1)).toBe(true);
    // Last good fix is unchanged by rejected ones.
    expect(g.lastFix(1)).toMatchObject({ lat: 19.0, lng: 72.8 });
  });

  test('drops over-frequent updates silently; reset clears history', () => {
    const g = mk();
    g.check(2, at(19, 72.8, 0));
    expect(g.check(2, at(19.0001, 72.8, 200))).toMatchObject({ ok: false, silent: true });
    g.reset(2);
    expect(g.check(2, at(20, 73, 1000)).ok).toBe(true); // new session, no false jump
  });
});

describe('ride OTP', () => {
  test('4 digits, stable per ride, differs across rides and keys, constant-time verify', () => {
    const k = crypto.randomBytes(32).toString('base64');
    const otp = createRideOtp(k);
    const a = otp.forRide('11111111-1111-1111-1111-111111111111');
    expect(a).toMatch(/^\d{4}$/);
    expect(otp.forRide('11111111-1111-1111-1111-111111111111')).toBe(a);
    expect(otp.verify('11111111-1111-1111-1111-111111111111', a)).toBe(true);
    expect(otp.verify('11111111-1111-1111-1111-111111111111', '12345')).toBe(false);
    const other = createRideOtp(crypto.randomBytes(32).toString('base64'));
    const ids = Array.from({ length: 50 }, (_, i) => `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`);
    expect(new Set(ids.map(otp.forRide)).size).toBeGreaterThan(40);
    expect(ids.filter((id) => otp.forRide(id) === other.forRide(id)).length).toBeLessThan(5);
  });
});
