'use strict';

// Parses req[part] with a Zod schema; unknown keys are stripped, failures go to the central error handler.
const validate = (schema, part = 'body') => (req, res, next) => {
  const r = schema.safeParse(req[part]);
  if (!r.success) return next(r.error);
  req.valid = { ...(req.valid || {}), [part]: r.data };
  next();
};

module.exports = { validate };
