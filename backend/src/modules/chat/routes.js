'use strict';
const express = require('express');
const { z } = require('zod');
const { ok } = require('../../lib/response');
const { validate } = require('../../middleware/validate');

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const rideId = z.object({ id: z.string().uuid() });

// Shared by passenger and captain namespaces; the service enforces ride ownership.
function createChatRouter({ chatService }) {
  const r = express.Router();
  r.get('/rides/:id/messages', validate(rideId, 'params'), wrap(async (req, res) => ok(res, await chatService.list(req.user, req.valid.params.id))));
  return r;
}

module.exports = { createChatRouter };
