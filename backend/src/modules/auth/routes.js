'use strict';
const express = require('express');
const { ok, AppError } = require('../../lib/response');
const { validate } = require('../../middleware/validate');
const { issueCsrf, requireCsrf, csrfCookieName } = require('../../middleware/csrf');
const limiters = require('../../middleware/rateLimit');
const s = require('./schemas');

const rtCookieName = (role) => `etaxi_rt_${role.toLowerCase()}`;
const publicUser = (u) => ({ id: u.public_id, email: u.email, name: u.name, avatarUrl: u.avatar_url || null, role: u.role, lang: u.lang || 'en' });

// One router instance per role, mounted at /api/<role>/auth. Cookies are scoped per role and per path,
// so a passenger's refresh cookie is never even sent to the captain or admin endpoints.
function createAuthRouter(role, { authService, config, authenticate }) {
  const r = express.Router();
  const base = `/api/${role.toLowerCase()}/auth`;
  const ctxOf = (req, client) => ({ client, ip: req.ip, userAgent: req.get('user-agent') });

  const cookieOpts = () => ({
    httpOnly: true,
    secure: config.isProd,
    sameSite: 'strict',
    path: base,
    maxAge: config.REFRESH_TOKEN_TTL_DAYS * 86400 * 1000,
  });

  function sendSession(req, res, session, client, extra = {}) {
    const body = { user: publicUser(session.user), accessToken: session.accessToken, expiresIn: session.expiresIn, ...extra };
    if (client === 'WEB') {
      res.cookie(rtCookieName(role), session.refreshToken, cookieOpts());
      issueCsrf(res, role, config);
    } else {
      body.refreshToken = session.refreshToken; // mobile stores it in SecureStore
    }
    res.set('Cache-Control', 'no-store');
    return ok(res, body);
  }

  // For WEB the refresh token comes only from the cookie (CSRF required); for MOBILE only from the body.
  function readRefresh(req) {
    const { client, refreshToken } = req.valid.body;
    if (client === 'MOBILE') return refreshToken;
    return req.cookies[rtCookieName(role)];
  }
  const csrfIfWeb = (req, res, next) => (req.valid.body.client === 'WEB' ? requireCsrf(role)(req, res, next) : next());

  r.post('/google', limiters.loginLimiter(), validate(s.googleLogin), async (req, res, next) => {
    try {
      const { idToken, client } = req.valid.body;
      const result = await authService.login(role, idToken, ctxOf(req, client));
      if (result.mfaRequired) {
        res.set('Cache-Control', 'no-store');
        return ok(res, { mfaRequired: true, stage: result.stage, mfaToken: result.mfaToken });
      }
      return sendSession(req, res, result, client, { isNewUser: result.isNewUser });
    } catch (e) {
      next(e);
    }
  });

  if (role === 'ADMIN') {
    r.post('/totp/enroll', limiters.mfaLimiter(), validate(s.mfaEnroll), async (req, res, next) => {
      try {
        res.set('Cache-Control', 'no-store');
        ok(res, await authService.enrollTotp(req.valid.body.mfaToken));
      } catch (e) {
        next(e);
      }
    });
    r.post('/totp/verify', limiters.mfaLimiter(), validate(s.mfaVerify), async (req, res, next) => {
      try {
        const { mfaToken, code, client } = req.valid.body;
        const session = await authService.verifyTotp(mfaToken, code, ctxOf(req, client));
        sendSession(req, res, session, client);
      } catch (e) {
        next(e);
      }
    });
  }

  r.post('/refresh', limiters.refreshLimiter(), validate(s.refresh), csrfIfWeb, async (req, res, next) => {
    try {
      const { client } = req.valid.body;
      const session = await authService.refresh(role, readRefresh(req), ctxOf(req, client));
      sendSession(req, res, session, client);
    } catch (e) {
      if (req.valid.body.client === 'WEB' && e instanceof AppError && e.status === 401) clearCookies(res);
      next(e);
    }
  });

  r.post('/logout', validate(s.refresh), csrfIfWeb, async (req, res, next) => {
    try {
      await authService.logout(readRefresh(req));
      clearCookies(res);
      ok(res, { loggedOut: true });
    } catch (e) {
      next(e);
    }
  });

  r.get('/me', authenticate(role), (req, res) =>
    ok(res, { user: { id: req.user.publicId, email: req.user.email, name: req.user.name, role: req.user.role, lang: req.user.lang || 'en' } })
  );

  function clearCookies(res) {
    res.clearCookie(rtCookieName(role), { path: base, httpOnly: true, secure: config.isProd, sameSite: 'strict' });
    res.clearCookie(csrfCookieName(role), { path: '/', secure: config.isProd, sameSite: 'strict' });
  }

  return r;
}

module.exports = { createAuthRouter, rtCookieName };
