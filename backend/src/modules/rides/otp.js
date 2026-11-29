'use strict';
const crypto = require('crypto');
const { safeEqual } = require('../../lib/crypto');

// 4-digit ride OTP derived with HMAC from a server key + ride id: unpredictable without the key,
// never stored in plaintext, and recomputable so the passenger can always see it again.
function createRideOtp(keyB64) {
  const key = Buffer.from(keyB64, 'base64');
  const derive = (ridePublicId) => {
    const mac = crypto.createHmac('sha256', key).update(`ride-otp:v1:${ridePublicId}`).digest();
    return String(mac.readUInt32BE(0) % 10000).padStart(4, '0');
  };
  return {
    forRide: derive,
    verify: (ridePublicId, candidate) => /^\d{4}$/.test(String(candidate)) && safeEqual(derive(ridePublicId), String(candidate)),
  };
}

const MAX_OTP_ATTEMPTS = 5;

module.exports = { createRideOtp, MAX_OTP_ATTEMPTS };
