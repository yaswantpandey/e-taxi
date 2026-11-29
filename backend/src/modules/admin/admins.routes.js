'use strict';
const express = require('express');
const { ok, AppError } = require('../../lib/response');
const { validate } = require('../../middleware/validate');
const s = require('../auth/schemas');

// Admin creation is admin-only (plus the seed script). There is no public admin signup anywhere.
function createAdminsRouter({ repo, audit }) {
  const r = express.Router();

  r.post('/', validate(s.createAdmin), async (req, res, next) => {
    try {
      const { email, name } = req.valid.body;
      if (await repo.findUserByEmail(email)) {
        throw new AppError(409, 'EMAIL_IN_USE', 'An account with this email already exists');
      }
      const admin = await repo.createAdmin({ email, name });
      await audit.record(req, { action: 'ADMIN_CREATE', targetType: 'USER', targetId: admin.public_id, after: { email, name } });
      ok(res, { id: admin.public_id, email: admin.email, name: admin.name, role: admin.role }, 201);
    } catch (e) {
      next(e);
    }
  });

  return r;
}

module.exports = { createAdminsRouter };
