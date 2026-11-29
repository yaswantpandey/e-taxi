# E-Taxi security checklist

How each requirement is met, where it lives, and which test proves it. Re-check every item before a release.

## 1. Authentication & sessions (OWASP A07)
| Control | Implementation | Test |
|---|---|---|
| Google identity verified server-side (signature, `aud`, `iss`, `email_verified`) | `modules/auth/google.js` | `auth.test.js` |
| Separate login route + API namespace per role; per-role JWT audience | `routes/index.js`, `modules/auth/tokens.js` | `auth.test.js › RBAC` |
| One role per Google account; conflicts → `409 ROLE_CONFLICT` (never auto-converted) | `auth/service.js` + `UNIQUE(users.google_sub/email)` | `auth.test.js` |
| No public admin signup; admins via seed or by another admin (audited) | `seeds/02_admin.js`, `admin/admins.routes.js` | `auth.test.js › admin` |
| Admin TOTP mandatory; secret AES-256-GCM encrypted; codes single-use (step replay guard) | `auth/service.js`, `lib/crypto.js`, migration 006 | `auth.test.js` |
| Access token 10 min, HS256 pinned (`alg=none` rejected) | `auth/tokens.js` | `auth.test.js` |
| Refresh token: opaque, SHA-256 hashed at rest, rotated each use, reuse ⇒ whole family revoked | `auth/service.js`, `auth/repository.js` (row lock) | `auth.test.js › refresh rotation` |
| Web: refresh in `httpOnly; Secure; SameSite=Strict` cookie scoped to `/api/<role>/auth`; double-submit CSRF | `auth/routes.js`, `middleware/csrf.js` | `auth.test.js` |
| Mobile: refresh token only in SecureStore; access token in memory | `mobile/src/lib/api.js` | — |
| Blocked users cut off on the next request (DB re-check) and all sessions revoked | `middleware/authenticate.js`, `admin/repository.js` | `phase78.test.js › user management` |
| Brute-force limits: login, TOTP, refresh, OTP, booking, payments, uploads | `middleware/rateLimit.js`, per-route limiters | `auth.test.js › rate limiting` |

## 2. Authorization / IDOR (A01)
- Every non-auth route sits behind `authenticate(role)`; the role must match the token audience **and** the DB row. → `security.test.js › every non-public endpoint requires authentication`
- Object-level checks in services (ride owner / assigned captain, payment owner, document owner). Foreign objects return **404**, not 403. → `rides.test.js`, `payments.test.js`, `phase78.test.js`
- Socket.io: JWT at handshake, role-gated events, ride rooms joined only after an ownership check, clients cannot broadcast. → `sockets.test.js`

## 3. Injection & input validation (A03)
- Zod schemas on every body, query and param (`.strict()` where unknown keys must be rejected, e.g. fare config and booking). → `VALIDATION_ERROR` tests throughout
- Knex parameter bindings only; `LIKE` input escaped; `multipleStatements: false`. → `phase78.test.js` (search with `%' OR 1=1 --`)
- Free text (comments, disputes) has control characters stripped and is rendered as text (React escaping); no `dangerouslySetInnerHTML` anywhere.
- Outbound map requests: fixed base URLs (no user-controlled host ⇒ no SSRF), timeouts, size caps, `redirect: 'error'`.

## 4. Business-logic integrity
- **No surge, ever**: the fare engine takes only (config, distance, duration); the fare-config schema has no multiplier field; the DB has no surge column. → `fare.test.js › NO SURGE`, `phase78.test.js › rejects surge multiplier`
- Fare computed server-side only; the client books with a signed, passenger-bound, 10-minute quote. → `maps.test.js`, `rides.test.js › booking`
- Ride state machine with compare-and-set `(status, version)` updates; illegal transitions → 409. → `rides.unit.test.js`, `rides.test.js`
- DB guarantees: one active ride per passenger/captain (generated unique columns), EV-only `fuel_type`, `CHECK` constraints on money, coordinates, OTP attempts and ratings.
- Ride OTP: HMAC-derived, shown only to the passenger, 5 attempts then locked (423). → `rides.test.js`
- Location anti-spoofing: speed > 150 km/h, > 2 km jump in 5 s, replayed or skewed timestamps rejected; repeat offenders flagged. → `rides.unit.test.js`, `sockets.test.js`
- Captains can't arrive away from the pickup (300 m), go offline mid-ride, or swap vehicle/documents after approval.

## 5. Payments
- Razorpay **test keys enforced outside production** (`rzp_live_` refused). → `payments.test.js › config guardrails`
- Checkout signature verified **and** the payment re-fetched from Razorpay (amount, currency, order) before settling. → `payments.test.js`
- Webhook HMAC over the raw body; event-id replay table. → `payments.test.js › webhook`
- `Idempotency-Key` on every money-creating request; the same key with a different body → 422.
- Wallet: row lock (`SELECT … FOR UPDATE`), unique ledger reference, `CHECK (balance_paise >= 0)`. → `payments.test.js › double-spend` (10 concurrent debits)
- Refunds: one transaction (lock → validate remaining → wallet effect → provider → ledger → audit), idempotent, capped at the remaining amount. → `phase78.test.js`
- Outstanding cancellation dues block new bookings until cleared. → `security.test.js`

## 6. File uploads
- Allow-list (JPEG/PNG/PDF), ≤ 5 MB, magic-byte sniffing, declared-vs-actual type match, polyglot and active-PDF rejection. → `captain.test.js`
- Random UUID storage names, private directory outside any web root, `wx` (no overwrite), path-traversal guard.
- Served only via 5-minute HMAC-signed, viewer-bound links with `nosniff`, sandbox CSP and `no-store`; owner captain or admin only. → `captain.test.js › signed document URLs`

## 7. Data protection & logging (A02, A09)
- Secrets only via env (validated at boot, never echoed); `.env*` git-ignored; gitleaks in CI.
- At rest: TOTP secrets AES-256-GCM; refresh tokens SHA-256; OTPs never stored.
- pino logs redact `authorization`, cookies, tokens, OTP/TOTP and phone numbers. The error handler never returns stacks, SQL or hosts. → `security.test.js › error handling`
- Retention: GPS trails of finished rides are deleted after `LOCATION_RETENTION_DAYS` (default 90); expired sessions and old webhook markers are purged hourly (`modules/maintenance`).
- `admin_audit_logs` is append-only: DB triggers reject UPDATE/DELETE. Every state-changing admin action writes one row, inside the same transaction where possible.

## 8. Transport & headers (A05)
- API: helmet (HSTS, nosniff, frame-options, CORP, referrer-policy), strict CORS allow-list (https-only in production), 100 KB JSON limit, request/header timeouts.
- Web (nginx): CSP limited to self + Google Identity + Razorpay + OSM tiles, `frame-ancestors 'none'`, Permissions-Policy, `server_tokens off`, `index.html` `no-store`.
- Containers: non-root, read-only root FS, `cap_drop: ALL`, `no-new-privileges`; only nginx published; MySQL never exposed.
- Production boot refuses: http/wildcard CORS, DB without TLS, `DOCS_ENABLED=true`, live Razorpay keys outside production.

## 9. Dependencies (A06)
- `npm audit --omit=dev --audit-level=high` runs in CI for backend and web (`.github/workflows/ci.yml`). Run it locally with `npm run audit` before each release.
- Lockfiles committed; CI uses `npm ci`.

## 10. Release checklist
- [ ] All CI jobs green (tests, audit, migrations up/down on MySQL 8, web build, gitleaks)
- [ ] Fresh secrets generated per environment (`JWT_ACCESS_SECRET`, `DATA_ENCRYPTION_KEY`, `SIGNED_URL_SECRET`, `CSRF_SECRET`); none reused from staging
- [ ] `NODE_ENV=production`, `DB_SSL=true`, https `CORS_ORIGINS`, `DOCS_ENABLED` unset
- [ ] Razorpay live keys only in production; webhook secret set; webhook URL uses https
- [ ] Self-hosted or commercial Nominatim/OSRM/tiles (public OSM servers forbid production load)
- [ ] TLS terminated in front of nginx; HSTS preload considered
- [ ] Admin seeded, TOTP enrolled, seed email removed from env
- [ ] Backups for MySQL and the uploads volume/bucket, with a tested restore
- [ ] Rate-limit store moved to Redis if running more than one API instance

## Known limitations (accepted for MVP, tracked)
1. **Single-instance assumptions**: matching timers, socket rooms and rate-limit counters live in process memory. Before scaling out, add the Redis adapter for Socket.io, a Redis rate-limit store and a shared job queue for offer timeouts. DB compare-and-set already keeps data correct across instances.
2. **Signed document links are bearer links** for their 5-minute life (needed so `<img src>` works). For stricter control, fetch documents with the access token instead.
3. **Location anti-spoofing is heuristic.** It stops teleporting and obvious mock-GPS replays, not a careful attacker. Device attestation (Play Integrity / App Attest) is the next step.
4. **Phone OTP is not implemented** (optional in scope); Google email is the identity.
5. **The tests in this repo use in-memory repositories.** The Knex/MySQL implementations (spatial queries, row locks, triggers) are exercised by the CI migration job and must be smoke-tested against MySQL before release.
