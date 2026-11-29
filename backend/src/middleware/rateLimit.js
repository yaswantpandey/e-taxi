'use strict';
const { rateLimit } = require('express-rate-limit');

// In-memory store is fine for a single instance; swap for a Redis store when scaling horizontally.
const make = (windowMs, limit, code) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (req, res) =>
      res.status(429).json({ success: false, error: { code, message: 'Too many attempts. Please try again later.' } }),
  });

module.exports = {
  loginLimiter: () => make(15 * 60 * 1000, 20, 'RATE_LIMITED_LOGIN'),
  mfaLimiter: () => make(15 * 60 * 1000, 8, 'RATE_LIMITED_MFA'),
  refreshLimiter: () => make(60 * 1000, 30, 'RATE_LIMITED_REFRESH'),
  otpLimiter: () => make(15 * 60 * 1000, 5, 'RATE_LIMITED_OTP'),
  bookingLimiter: () => make(60 * 1000, 6, 'RATE_LIMITED_BOOKING'),
  apiLimiter: () => make(60 * 1000, 300, 'RATE_LIMITED'),
};
