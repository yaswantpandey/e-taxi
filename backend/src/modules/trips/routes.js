'use strict';
const express = require('express');
const { z } = require('zod');
const { ok } = require('../../lib/response');
const { validate } = require('../../middleware/validate');

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const s = {
  rideId: z.object({ id: z.string().uuid() }),
  page: z.object({ limit: z.coerce.number().int().min(1).max(50).default(20), before: z.string().uuid().optional() }),
  ratingsPage: z.object({ limit: z.coerce.number().int().min(1).max(50).default(20), before: z.coerce.number().int().positive().optional() }),
  rate: z.object({ stars: z.number().int().min(1).max(5), comment: z.string().max(300).optional() }).strict(),
  dispute: z.object({
    category: z.enum(['FARE', 'BEHAVIOUR', 'SAFETY', 'PAYMENT', 'OTHER']),
    description: z.string().trim().min(10).max(1000),
  }).strict(),
};

// Shared by passenger and captain namespaces; the service enforces per-role ownership.
function commonRoutes(r, tripsService) {
  r.get('/history', validate(s.page, 'query'), wrap(async (req, res) => ok(res, await tripsService.history(req.user, req.valid.query))));
  r.get('/rides/:id/receipt', validate(s.rideId, 'params'), wrap(async (req, res) => ok(res, await tripsService.receipt(req.user, req.valid.params.id))));
  r.get('/trips/:id/receipt', validate(s.rideId, 'params'), wrap(async (req, res) => ok(res, await tripsService.tripReceipt(req.user, req.valid.params.id))));
  r.post('/rides/:id/rating', validate(s.rideId, 'params'), validate(s.rate), wrap(async (req, res) =>
    ok(res, await tripsService.rate(req.user, req.valid.params.id, req.valid.body), 201)));
  r.post('/rides/:id/disputes', validate(s.rideId, 'params'), validate(s.dispute), wrap(async (req, res) =>
    ok(res, await tripsService.raiseDispute(req.user, req.valid.params.id, req.valid.body), 201)));
  r.get('/disputes', wrap(async (req, res) => ok(res, await tripsService.myDisputes(req.user))));
}

function createPassengerTripsRouter({ tripsService }) {
  const r = express.Router();
  commonRoutes(r, tripsService);
  return r;
}

function createCaptainTripsRouter({ tripsService }) {
  const r = express.Router();
  commonRoutes(r, tripsService);
  r.get('/earnings', validate(s.page, 'query'), wrap(async (req, res) => ok(res, await tripsService.earnings(req.user, req.valid.query))));
  r.get('/profile-rating', wrap(async (req, res) => ok(res, await tripsService.profileRating(req.user))));
  r.get('/ratings', validate(s.ratingsPage, 'query'), wrap(async (req, res) => ok(res, await tripsService.ratingsReceived(req.user, req.valid.query))));
  return r;
}

module.exports = { createPassengerTripsRouter, createCaptainTripsRouter };
