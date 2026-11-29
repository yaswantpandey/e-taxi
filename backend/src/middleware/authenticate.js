'use strict';
const { AppError } = require('../lib/response');

// Authenticates a Bearer access token for exactly one role (RBAC) and reloads the user so
// blocked accounts are cut off immediately rather than at token expiry.
function createAuthenticate({ tokens, repo }) {
  return function authenticate(role) {
    return async (req, res, next) => {
      try {
        const header = req.get('authorization') || '';
        const m = /^Bearer ([A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+)$/.exec(header);
        if (!m) throw new AppError(401, 'INVALID_TOKEN', 'Authentication required');
        const payload = tokens.verifyAccess(m[1], role);
        const user = await repo.findUserByPublicId(payload.sub);
        if (!user || user.role !== role) throw new AppError(401, 'INVALID_TOKEN', 'Authentication required');
        if (user.status !== 'ACTIVE') throw new AppError(403, 'ACCOUNT_BLOCKED', 'This account has been blocked');
        req.user = { id: user.id, publicId: user.public_id, role: user.role, email: user.email, name: user.name, lang: user.lang || 'en' };
        next();
      } catch (e) {
        next(e);
      }
    };
  };
}

module.exports = { createAuthenticate };
