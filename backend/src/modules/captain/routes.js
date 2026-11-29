'use strict';
const express = require('express');
const { ok, AppError } = require('../../lib/response');
const { validate } = require('../../middleware/validate');
const { singleUpload } = require('../../middleware/upload');
const { rateLimit } = require('express-rate-limit');
const s = require('./schemas');

// Mounted under /api/captain (already authenticated as CAPTAIN).
function createCaptainRouter({ captainService, config }) {
  const r = express.Router();
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
  const uploadLimiter = rateLimit({
    windowMs: 60 * 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false,
    keyGenerator: (req) => `cap:${req.user.id}`,
    handler: (req, res) => res.status(429).json({ success: false, error: { code: 'RATE_LIMITED_UPLOAD', message: 'Too many uploads. Try again later.' } }),
  });

  r.get('/onboarding', wrap(async (req, res) => ok(res, await captainService.onboarding(req.user))));

  r.put('/vehicle', validate(s.vehicle), wrap(async (req, res) => ok(res, await captainService.saveVehicle(req.user, req.valid.body))));

  r.post('/documents/:type', uploadLimiter, validate(s.docTypeParam, 'params'), singleUpload('file', config.UPLOAD_MAX_BYTES),
    wrap(async (req, res) => ok(res, await captainService.uploadDocument(req.user, req.valid.params.type, req.file), 201)));

  r.post('/availability', validate(s.availability), wrap(async (req, res) => {
    const b = req.valid.body;
    if (b.online && (b.lat === undefined || b.lng === undefined)) throw new AppError(400, 'LOCATION_REQUIRED', 'Current location is required to go online');
    ok(res, await captainService.setAvailability(req.user, b));
  }));

  return r;
}

module.exports = { createCaptainRouter };
