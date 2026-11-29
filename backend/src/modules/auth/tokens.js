'use strict';
const jwt = require('jsonwebtoken');
const { AppError } = require('../../lib/response');

const ISSUER = 'etaxi-api';
const ROLES = ['PASSENGER', 'CAPTAIN', 'ADMIN'];
// Per-role audience: a passenger token is cryptographically unusable on captain/admin verifiers.
const audienceFor = (role) => `etaxi:${role.toLowerCase()}`;
const MFA_AUDIENCE = 'etaxi:admin-mfa';

function createTokenService(config) {
  const secret = Buffer.from(config.JWT_ACCESS_SECRET, 'base64');
  const verifyOpts = (audience) => ({ algorithms: ['HS256'], issuer: ISSUER, audience });

  return {
    signAccess(user) {
      return jwt.sign({ role: user.role }, secret, {
        algorithm: 'HS256',
        issuer: ISSUER,
        audience: audienceFor(user.role),
        subject: user.public_id,
        expiresIn: config.JWT_ACCESS_TTL_SEC,
      });
    },
    verifyAccess(token, role) {
      try {
        const p = jwt.verify(token, secret, verifyOpts(audienceFor(role)));
        if (p.role !== role) throw new Error('role mismatch');
        return p;
      } catch {
        throw new AppError(401, 'INVALID_TOKEN', 'Authentication required');
      }
    },
    // Short-lived token bridging Google login and TOTP step for admins. Not an access token.
    signMfa(user, stage) {
      return jwt.sign({ stage }, secret, {
        algorithm: 'HS256', issuer: ISSUER, audience: MFA_AUDIENCE, subject: user.public_id, expiresIn: 300,
      });
    },
    verifyMfa(token) {
      try {
        return jwt.verify(token, secret, verifyOpts(MFA_AUDIENCE));
      } catch {
        throw new AppError(401, 'MFA_SESSION_INVALID', 'Sign-in session expired, please log in again');
      }
    },
  };
}

module.exports = { createTokenService, audienceFor, ROLES };
