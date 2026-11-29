'use strict';
const express = require('express');
const { ok } = require('../../lib/response');
const { validate } = require('../../middleware/validate');
const s = require('./schemas');

// Mounted under /api/admin (already authenticated as ADMIN).
function createAdminCaptainsRouter({ captainService }) {
  const r = express.Router();
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

  r.get('/captains', validate(s.listQuery, 'query'), wrap(async (req, res) => ok(res, { items: await captainService.listCaptains(req.valid.query) })));
  r.get('/captains/:id', validate(s.idParam, 'params'), wrap(async (req, res) => ok(res, await captainService.captainDetail(req.user, req.valid.params.id))));

  r.post('/captains/:id/approve', validate(s.idParam, 'params'), wrap(async (req, res) =>
    ok(res, await captainService.changeApproval(req, req.valid.params.id, 'approve'))));
  r.post('/captains/:id/reject', validate(s.idParam, 'params'), validate(s.reasonBody), wrap(async (req, res) =>
    ok(res, await captainService.changeApproval(req, req.valid.params.id, 'reject', req.valid.body.reason))));
  r.post('/captains/:id/suspend', validate(s.idParam, 'params'), validate(s.reasonBody), wrap(async (req, res) =>
    ok(res, await captainService.changeApproval(req, req.valid.params.id, 'suspend', req.valid.body.reason))));
  r.post('/captains/:id/reinstate', validate(s.idParam, 'params'), wrap(async (req, res) =>
    ok(res, await captainService.changeApproval(req, req.valid.params.id, 'reinstate'))));

  r.post('/documents/:id/review', validate(s.idParam, 'params'), validate(s.docReview), wrap(async (req, res) =>
    ok(res, await captainService.reviewDocument(req, req.valid.params.id, req.valid.body))));

  return r;
}

module.exports = { createAdminCaptainsRouter };
