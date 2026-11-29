'use strict';
const express = require('express');
const { z } = require('zod');
const { ok } = require('../../lib/response');
const { validate } = require('../../middleware/validate');
const { LANGS } = require('../../lib/i18n');

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const s = { lang: z.object({ lang: z.enum(LANGS) }).strict() };

// Language preference (passenger + captain); drives localized notification text.
function createLanguageRouter({ repo }) {
  const r = express.Router();
  r.put('/language', validate(s.lang), wrap(async (req, res) => {
    await repo.setLang(req.user.id, req.valid.body.lang);
    ok(res, { lang: req.valid.body.lang });
  }));
  return r;
}

module.exports = { createLanguageRouter };
