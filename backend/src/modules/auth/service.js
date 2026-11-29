'use strict';
const { randomUUID } = require('crypto');
const { authenticator } = require('otplib');
const { AppError } = require('../../lib/response');
const { sha256, randomToken, encrypt, decrypt } = require('../../lib/crypto');

authenticator.options = { step: 30, window: 1, digits: 6 };

const ROLE_LABEL = { PASSENGER: 'passenger', CAPTAIN: 'captain', ADMIN: 'admin' };
// Deliberately generic for the admin route so it doesn't reveal which emails are admins.
const adminDenied = () => new AppError(403, 'NOT_AUTHORIZED', 'This account is not authorized for admin access');

function createAuthService({ repo, verifyGoogle, tokens, config, now = () => Date.now() }) {
  const refreshTtlMs = config.REFRESH_TOKEN_TTL_DAYS * 86400 * 1000;

  function newRefreshRow(user, { familyId, client, ip, userAgent }) {
    const raw = randomToken(32);
    return {
      raw,
      row: {
        user_id: user.id,
        token_hash: sha256(raw),
        family_id: familyId || randomUUID(),
        role: user.role,
        client,
        expires_at: new Date(now() + refreshTtlMs),
        created_ip: ip ? String(ip).slice(0, 45) : null,
        user_agent: userAgent ? String(userAgent).slice(0, 255) : null,
      },
    };
  }

  async function issueSession(user, ctx) {
    const { raw, row } = newRefreshRow(user, ctx);
    await repo.insertRefreshToken(row);
    await repo.touchLogin(user.id);
    return { user, accessToken: tokens.signAccess(user), refreshToken: raw, expiresIn: config.JWT_ACCESS_TTL_SEC };
  }

  function assertActive(user) {
    if (user.status !== 'ACTIVE') throw new AppError(403, 'ACCOUNT_BLOCKED', 'This account has been blocked. Contact support.');
  }

  // Passenger / captain: find-or-create, never cross roles.
  async function loginPublicRole(role, idToken, ctx) {
    const g = await verifyGoogle(idToken);
    let user = await repo.findUserByGoogleSub(g.sub);

    if (!user) {
      const byEmail = await repo.findUserByEmail(g.email);
      if (byEmail) {
        // Email already registered (different Google sub, or seeded admin). Never merge or convert silently.
        throw roleConflict(byEmail.role, role);
      }
      user = await repo.createUserWithProfile({ googleSub: g.sub, email: g.email, name: g.name, avatarUrl: g.picture, role });
      ctx.isNewUser = true;
    } else if (user.role !== role) {
      throw roleConflict(user.role, role);
    }
    assertActive(user);
    const session = await issueSession(user, ctx);
    return { ...session, isNewUser: Boolean(ctx.isNewUser) };
  }

  function roleConflict(existingRole, requestedRole) {
    if (existingRole === 'ADMIN') {
      return new AppError(409, 'ROLE_CONFLICT', 'This Google account cannot be used here. Use a different account.');
    }
    return new AppError(
      409,
      'ROLE_CONFLICT',
      `This Google account is already registered as a ${ROLE_LABEL[existingRole]}. Sign in from the ${ROLE_LABEL[existingRole]} login, or use a different Google account to sign up as a ${ROLE_LABEL[requestedRole]}.`,
      { existingRole: ROLE_LABEL[existingRole] }
    );
  }

  // Admin step 1: Google identity -> MFA challenge. Never issues tokens directly.
  async function loginAdmin(idToken) {
    const g = await verifyGoogle(idToken);
    let user = await repo.findUserByGoogleSub(g.sub);
    if (!user) {
      const seeded = await repo.findUserByEmail(g.email);
      if (!seeded || seeded.role !== 'ADMIN' || seeded.google_sub) throw adminDenied();
      if (!(await repo.bindGoogleSub(seeded.id, g.sub))) throw adminDenied();
      user = await repo.findUserById(seeded.id);
    }
    if (user.role !== 'ADMIN') throw adminDenied();
    assertActive(user);
    const stage = user.totp_enabled ? 'VERIFY' : 'ENROLL';
    return { mfaRequired: true, stage, mfaToken: tokens.signMfa(user, stage) };
  }

  async function userFromMfa(mfaToken, expectedStage) {
    const p = tokens.verifyMfa(mfaToken);
    const user = await repo.findUserByPublicId(p.sub);
    if (!user || user.role !== 'ADMIN') throw adminDenied();
    assertActive(user);
    if (expectedStage && p.stage !== expectedStage) throw new AppError(400, 'MFA_STAGE_INVALID', 'Invalid sign-in step');
    return { user, stage: p.stage };
  }

  async function enrollTotp(mfaToken) {
    const { user } = await userFromMfa(mfaToken, 'ENROLL');
    if (user.totp_enabled) throw new AppError(409, 'TOTP_ALREADY_ENABLED', 'Two-factor is already set up');
    const secret = authenticator.generateSecret(20);
    await repo.setTotpSecret(user.id, encrypt(config.DATA_ENCRYPTION_KEY, secret));
    // Secret is returned exactly once, for QR display during enrollment.
    return { otpauthUrl: authenticator.keyuri(user.email, 'E-Taxi Admin', secret), secret };
  }

  async function verifyTotp(mfaToken, code, ctx) {
    const { user, stage } = await userFromMfa(mfaToken);
    if (!user.totp_secret_enc) throw new AppError(400, 'TOTP_NOT_ENROLLED', 'Set up two-factor first');
    const secret = decrypt(config.DATA_ENCRYPTION_KEY, user.totp_secret_enc);
    const delta = authenticator.checkDelta(code, secret);
    if (delta === null) throw new AppError(401, 'TOTP_INVALID', 'Invalid authentication code');
    const step = Math.floor(now() / 1000 / 30) + delta;
    if (!(await repo.consumeTotpStep(user.id, step))) throw new AppError(401, 'TOTP_INVALID', 'Invalid authentication code');
    if (stage === 'ENROLL') await repo.enableTotp(user.id);
    return issueSession(user, ctx);
  }

  async function refresh(role, rawToken, ctx) {
    if (!rawToken) throw new AppError(401, 'REFRESH_INVALID', 'Session expired, please log in again');
    const hash = sha256(rawToken);
    let fresh;
    const result = await repo.rotateRefreshToken(hash, (old) => {
      if (old.role !== role) return null;
      fresh = newRefreshRow({ id: old.user_id, role: old.role }, { familyId: old.family_id, client: old.client, ...ctx });
      return fresh.row;
    });

    if (result.status === 'REUSED') {
      // A rotated token was presented again: assume theft and kill the whole session family.
      await repo.revokeFamily(result.row.family_id, 'REUSE_DETECTED');
      throw new AppError(401, 'REFRESH_REUSED', 'Session invalidated for security. Please log in again.');
    }
    if (result.status !== 'OK' || !fresh) throw new AppError(401, 'REFRESH_INVALID', 'Session expired, please log in again');

    const user = await repo.findUserById(result.row.user_id);
    if (!user || user.role !== role || user.status !== 'ACTIVE') {
      await repo.revokeFamily(result.row.family_id, 'USER_INVALID');
      throw new AppError(401, 'REFRESH_INVALID', 'Session expired, please log in again');
    }
    return { user, accessToken: tokens.signAccess(user), refreshToken: fresh.raw, expiresIn: config.JWT_ACCESS_TTL_SEC };
  }

  async function logout(rawToken) {
    if (rawToken) await repo.revokeByHash(sha256(rawToken), 'LOGOUT');
  }

  return {
    login: (role, idToken, ctx) => (role === 'ADMIN' ? loginAdmin(idToken) : loginPublicRole(role, idToken, ctx)),
    enrollTotp,
    verifyTotp,
    refresh,
    logout,
  };
}

module.exports = { createAuthService };
