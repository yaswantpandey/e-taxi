'use strict';
const { z } = require('zod');

const uuid = z.string().uuid();

module.exports = {
  vehicle: z.object({
    // Indian registration formats, e.g. MH12AB1234, DL1CAB1234, 22BH1234AB. Normalized: uppercase, no spaces/dashes.
    vehicleNumber: z.string().trim().max(20)
      .transform((v) => v.toUpperCase().replace(/[\s-]/g, ''))
      .pipe(z.string().regex(/^([A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}|\d{2}BH\d{4}[A-Z]{1,2})$/, 'Invalid vehicle registration number')),
    model: z.string().trim().min(2).max(80).regex(/^[\w .\-()+]+$/, 'Invalid characters in model'),
    evType: z.literal('BEV').default('BEV'), // battery-electric only; hybrids/ICE are not accepted
    batteryKwh: z.number().positive().max(200).optional(),
    color: z.string().trim().max(30).regex(/^[\w -]*$/).optional(),
    seats: z.number().int().min(1).max(8).default(4),
  }).strict(),

  docTypeParam: z.object({
    type: z.enum(['driving-license', 'vehicle-rc', 'vehicle-photo']).transform((t) => t.toUpperCase().replace(/-/g, '_')),
  }),

  availability: z.object({
    online: z.boolean(),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
  }).strict(),

  idParam: z.object({ id: uuid }),
  listQuery: z.object({
    status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED']).optional(),
    page: z.coerce.number().int().min(1).max(10000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  }),
  reasonBody: z.object({ reason: z.string().trim().min(3).max(500) }).strict(),
  docReview: z.object({
    status: z.enum(['APPROVED', 'REJECTED']),
    note: z.string().trim().max(500).optional(),
  }).strict().refine((b) => b.status !== 'REJECTED' || (b.note && b.note.length >= 3), { message: 'A note is required when rejecting', path: ['note'] }),
  signedQuery: z.object({ v: uuid, exp: z.string().regex(/^\d{1,12}$/), sig: z.string().regex(/^[0-9a-f]{64}$/) }),
};
