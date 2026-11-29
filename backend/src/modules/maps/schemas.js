'use strict';
const { z } = require('zod');

const lat = z.coerce.number().min(-90).max(90);
const lng = z.coerce.number().min(-180).max(180);
const point = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), address: z.string().trim().max(300).optional() }).strict();

module.exports = {
  point,
  search: z.object({
    q: z.string().trim().min(3).max(120).regex(/^[^<>{}\\]*$/, 'Invalid characters'),
    lat: lat.optional(),
    lng: lng.optional(),
  }),
  reverse: z.object({ lat, lng }),
  estimate: z.object({ pickup: point, drop: point, stops: z.array(point).max(2).optional() }).strict(),
  navRoute: z.object({ fromLat: lat, fromLng: lng, toLat: lat, toLng: lng, rideId: z.string().uuid().optional() }),
};
