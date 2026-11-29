'use strict';
const { z } = require('zod');

const jwtLike = z.string().min(20).max(4096).regex(/^[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+$/);

module.exports = {
  googleLogin: z.object({
    idToken: jwtLike,
    client: z.enum(['WEB', 'MOBILE']).default('WEB'),
  }),
  refresh: z.object({
    client: z.enum(['WEB', 'MOBILE']).default('WEB'),
    refreshToken: z.string().min(20).max(200).optional(), // MOBILE only
  }),
  mfaEnroll: z.object({ mfaToken: jwtLike }),
  mfaVerify: z.object({
    mfaToken: jwtLike,
    code: z.string().regex(/^\d{6}$/),
    client: z.enum(['WEB', 'MOBILE']).default('WEB'),
  }),
  createAdmin: z.object({
    email: z.string().email().max(320).transform((e) => e.toLowerCase()),
    name: z.string().trim().min(1).max(120),
  }),
};
