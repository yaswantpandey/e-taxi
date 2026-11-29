'use strict';
const { z } = require('zod');

module.exports = {
  book: z.object({
    quoteToken: z.string().min(20).max(4096).regex(/^[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+$/),
    paymentMethod: z.enum(['CASH', 'UPI', 'WALLET']),
    promoCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{3,20}$/, 'Promo code must be 3-20 letters or digits').optional(),
  }).strict(),
  rideId: z.object({ id: z.string().uuid() }),
  stopParams: z.object({ id: z.string().uuid(), index: z.coerce.number().int().min(0).max(1) }),
  offerId: z.object({ id: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER) }),
  cancel: z.object({ reason: z.string().trim().max(255).optional() }).strict(),
  start: z.object({ otp: z.string().regex(/^\d{4}$/, 'OTP must be 4 digits') }).strict(),
  nearby: z.object({ lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180) }),

  // Socket payloads
  location: z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    ts: z.number().int().positive(),
    speedKmh: z.number().min(0).max(400).optional(),
    heading: z.number().int().min(0).max(359).optional(),
    accuracyM: z.number().min(0).max(5000).optional(),
  }).strict(),
  subscribe: z.object({ rideId: z.string().uuid() }).strict(),
  chatSend: z.object({ rideId: z.string().uuid(), body: z.string().max(2000) }).strict(),
};
