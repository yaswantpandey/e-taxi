'use strict';
const express = require('express');
const { validate } = require('../../middleware/validate');
const s = require('../captain/schemas');

// GET /api/files/:id?v&exp&sig — no cookie/bearer needed so <img src> works; authorization comes
// from the short-lived HMAC signature plus an owner/admin check in the service.
function createFilesRouter({ captainService }) {
  const r = express.Router();
  r.get('/:id', validate(s.idParam, 'params'), validate(s.signedQuery, 'query'), async (req, res, next) => {
    try {
      const { doc, stream } = await captainService.openDocument(req.valid.params.id, req.valid.query);
      res.set({
        'Content-Type': doc.mime_type,
        'Content-Length': String(doc.size_bytes),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Content-Disposition': `${doc.mime_type === 'application/pdf' ? 'attachment' : 'inline'}; filename="${doc.type.toLowerCase()}.${doc.storage_key.split('.').pop()}"`,
        'Referrer-Policy': 'no-referrer',
      });
      stream.on('error', next);
      stream.pipe(res);
    } catch (e) {
      next(e);
    }
  });
  return r;
}

module.exports = { createFilesRouter };
