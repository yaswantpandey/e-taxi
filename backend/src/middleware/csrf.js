'use strict';
const { AppError } = require('../lib/response');
const { randomToken, safeEqual } = require('../lib/crypto');

// Double-submit CSRF for the cookie-based refresh/logout endpoints (web only).
// Bearer-authenticated routes don't need it: browsers never attach Authorization automatically.
const csrfCookieName = (role) => `etaxi_csrf_${role.toLowerCase()}`;

function issueCsrf(res, role, config) {
  const value = randomToken(24);
  res.cookie(csrfCookieName(role), value, {
    httpOnly: false, // JS must read it to echo in X-CSRF-Token
    secure: config.isProd,
    sameSite: 'strict',
    path: '/',
    maxAge: config.REFRESH_TOKEN_TTL_DAYS * 86400 * 1000,
  });
  return value;
}

function requireCsrf(role) {
  return (req, res, next) => {
    const cookie = req.cookies && req.cookies[csrfCookieName(role)];
    const header = req.get('x-csrf-token');
    if (!cookie || !header || !safeEqual(cookie, header)) {
      return next(new AppError(403, 'CSRF_FAILED', 'Request could not be verified'));
    }
    next();
  };
}

module.exports = { issueCsrf, requireCsrf, csrfCookieName };
