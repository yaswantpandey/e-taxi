'use strict';
require('dotenv').config();
const { z } = require('zod');

const b64Key = (bytes) =>
  z.string().refine((v) => Buffer.from(v, 'base64').length >= bytes, `must be >= ${bytes} bytes base64`);
const csv = z.string().transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(4000),
  LOG_LEVEL: z.string().default('info'),
  CORS_ORIGINS: csv.default('http://localhost:5173'),

  DB_HOST: z.string().default('127.0.0.1'),
  DB_PORT: z.coerce.number().int().default(3306),
  DB_USER: z.string(),
  DB_PASSWORD: z.string(),
  DB_NAME: z.string(),
  DB_SSL: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),

  JWT_ACCESS_SECRET: b64Key(32),
  JWT_ACCESS_TTL_SEC: z.coerce.number().int().min(60).max(3600).default(600),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(60).default(14),
  FIREBASE_PROJECT_ID: z.string().default(''),
  GOOGLE_CLIENT_IDS: csv.default(''), // legacy, unused since Firebase Auth
  DATA_ENCRYPTION_KEY: b64Key(32),
  SIGNED_URL_SECRET: b64Key(32),
  CSRF_SECRET: b64Key(32),

  SEED_ADMIN_EMAIL: z.string().email().optional(),
  SEED_ADMIN_NAME: z.string().default('Admin'),

  NOMINATIM_BASE_URL: z.string().url(),
  OSRM_BASE_URL: z.string().url(),
  // Fallbacks used when the primary provider is down or rate-limited. Empty string disables.
  PHOTON_BASE_URL: z.union([z.string().url(), z.literal('')]).default('https://photon.komoot.io'),
  OSRM_FALLBACK_BASE_URL: z.union([z.string().url(), z.literal('')]).default('https://routing.openstreetmap.de/routed-car'),
  MAPS_USER_AGENT: z.string().min(5),

  RAZORPAY_KEY_ID: z.string().default(''),
  RAZORPAY_KEY_SECRET: z.string().default(''),
  RAZORPAY_WEBHOOK_SECRET: z.string().default(''),
  WALLET_MAX_BALANCE_PAISE: z.coerce.number().int().min(10000).max(20000000).default(2000000), // ₹20,000

  UPLOAD_DIR: z.string().default('./storage/private'),
  UPLOAD_MAX_BYTES: z.coerce.number().int().max(10 * 1024 * 1024).default(5 * 1024 * 1024),

  MATCH_RADIUS_M: z.coerce.number().int().default(5000),
  LOCATION_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
  DOCS_ENABLED: z.enum(['true', 'false']).optional(),
  MAX_RIDE_KM: z.coerce.number().int().min(1).max(500).default(100),
  OFFER_TIMEOUT_SEC: z.coerce.number().int().min(5).max(60).default(20),

  REFERRAL_REWARD_PAISE: z.coerce.number().int().min(0).max(100000).default(5000), // ₹50 to each party
  SCHEDULE_DISPATCH_LEAD_MIN: z.coerce.number().int().min(1).max(60).default(10),

  FIREBASE_SERVICE_ACCOUNT_FILE: z.string().default(''), // enables FCM web push when set
  TIP_MAX_PAISE: z.coerce.number().int().min(1000).max(1000000).default(50000), // ₹500
  DEST_FILTER_DAILY_USES: z.coerce.number().int().min(0).max(20).default(2),
});

function loadConfig(env = process.env) {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    // Print only variable names, never values.
    const keys = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n  ${keys.join('\n  ')}`);
  }
  const c = parsed.data;
  // Guardrail: only Razorpay TEST keys outside production, so dev/staging can never move real money.
  if (c.NODE_ENV !== 'production' && c.RAZORPAY_KEY_ID && !c.RAZORPAY_KEY_ID.startsWith('rzp_test_')) {
    throw new Error('RAZORPAY_KEY_ID must be a test key (rzp_test_...) outside production');
  }
  if (c.RAZORPAY_KEY_ID && (!c.RAZORPAY_KEY_SECRET || !c.RAZORPAY_WEBHOOK_SECRET)) {
    throw new Error('RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET are required when RAZORPAY_KEY_ID is set');
  }
  if (c.NODE_ENV === 'production') {
    if (c.CORS_ORIGINS.some((o) => o === '*' || o.startsWith('http://'))) {
      throw new Error('CORS_ORIGINS must be explicit https origins in production');
    }
    if (!c.DB_SSL) throw new Error('DB_SSL must be true in production');
    if (c.DOCS_ENABLED === 'true') throw new Error('DOCS_ENABLED must not be true in production (API docs reveal the attack surface)');
  }
  // API docs: on by default in dev/test, always off in production.
  const docsEnabled = c.NODE_ENV !== 'production' && c.DOCS_ENABLED !== 'false';
  return Object.freeze({ ...c, isProd: c.NODE_ENV === 'production', docsEnabled });
}

module.exports = { loadConfig, schema };
