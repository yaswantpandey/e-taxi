# E-Taxi ⚡

A ride-sharing platform where **only electric taxis** operate. Fares are fixed at market-equivalent rates and there is **no surge pricing, ever**.

| Folder       | What                                                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `backend/` | Node.js + Express REST API, Socket.io real-time, MySQL 8 via Knex                                                        |
| `web/`     | React + Tailwind (passenger, captain and admin areas)                                                                    |
| `mobile/`  | Expo (React Native) app for passengers and captains                                                                      |
| `docs/`    | [Security checklist](docs/SECURITY.md), [Architecture](docs/ARCHITECTURE.md), API spec at `backend/openapi/openapi.yaml` |

## Features

- **Three roles, three separate logins**: `/passenger/login`, `/captain/login`, `/admin/login` (Google sign-in; admins also need TOTP). Each has its own API namespace and token audience.
- **Passengers**: OSM map with search, pin drop and current location; fare estimate with breakdown; booking; live captain tracking and ETA; ride OTP; cancellation; cash / UPI / wallet; history with receipts; ratings; disputes.
- **Captains**: EV onboarding with document upload and admin approval; online/offline (location shared only while online); 20 s ride offers; navigation; OTP start; complete; cash confirmation; earnings dashboard; ratings.
- **Admins**: dashboard; captain approvals; block/unblock users; rides and payments; disputes and refunds; editable fare config (versioned, no surge); append-only audit log.

Fare formula (server-side only): `fare = max(minimum_fare, base_fare + per_km × km + per_minute × min)`.
Default config: ₹30 base, ₹12/km, ₹1.5/min, ₹50 minimum, ₹20 cancellation fee after a 2-minute grace window.

## Quick start (development)

Requirements: Node 20+, Docker (for MySQL 8.4), a Google OAuth **Web** client ID, optionally Razorpay **test** keys.

```bash
# 1. Database (published on 127.0.0.1:3306 by the dev override)
export DB_PASSWORD=devpass MYSQL_ROOT_PASSWORD=rootpass
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d mysql

# 2. Backend
cp .env.example backend/.env       # fill in secrets — generation command is in the file
cd backend && npm install
npm run migrate && npm run seed    # seeds fare config + first admin (SEED_ADMIN_EMAIL)
npm run dev                        # http://localhost:4000  ·  API docs: http://localhost:4000/api/docs

# 3. Web
cd ../web && cp .env.example .env  # set VITE_GOOGLE_CLIENT_ID
npm install && npm run dev         # http://localhost:5173 (proxies /api and /socket.io)

# 4. Mobile (optional)
cd ../mobile && cp .env.example .env && npm install && npx expo start
```

First admin login: sign in at `/admin/login` with the `SEED_ADMIN_EMAIL` Google account, then scan the TOTP secret into an authenticator app.

### Google OAuth setup

Create an OAuth client (type **Web application**) and add `http://localhost:5173` (and your production origin) as authorised JavaScript origins. Put the client ID in `web/.env` and in `GOOGLE_CLIENT_IDS` in `backend/.env`. For mobile, also create Android/iOS client IDs and add them to `GOOGLE_CLIENT_IDS` (comma-separated).

### Razorpay (test mode)

Create test keys in the Razorpay dashboard and set `RAZORPAY_KEY_ID` (`rzp_test_…`), `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET`. Point the webhook at `https://<host>/api/payments/razorpay/webhook` with events `payment.captured`, `order.paid`, `payment.failed`. Locally, use a tunnel (e.g. `cloudflared`) for webhooks. Checkout verification works without one. The server refuses live keys outside production.

## Full stack with Docker

```bash
cp .env.example backend/.env   # NODE_ENV=development and CORS_ORIGINS=http://localhost:8080 for a local stack
export DB_PASSWORD=... MYSQL_ROOT_PASSWORD=... VITE_GOOGLE_CLIENT_ID=...
docker compose up -d --build
docker compose run --rm backend node node_modules/knex/bin/cli.js --knexfile knexfile.js seed:run
open http://localhost:8080
```

Only nginx is published (on 127.0.0.1:8080). The API and MySQL stay on an internal network. Containers run as non-root with read-only filesystems. For production, put TLS in front of nginx, use managed MySQL with `DB_SSL=true`, and see the release checklist in [docs/SECURITY.md](docs/SECURITY.md).

## Tests

```bash
cd backend && npm test        # Jest + Supertest + socket.io-client
cd web && npm run build       # type/compile check of the SPA
```

The suite covers the fare engine (including "no surge"), auth/RBAC/refresh rotation/TOTP, captain onboarding and upload security, maps providers, the ride state machine, matching and timeouts, OTP, anti-spoofing, sockets, payments (signatures, webhooks, idempotency, wallet double-spend), refunds, admin actions and audit, and security regressions.
Tests use in-memory repositories so they run without a database. CI (`.github/workflows/ci.yml`) also runs every migration up and down against MySQL 8, `npm audit`, and a secrets scan.

## Configuration reference

All variables are documented in [`.env.example`](.env.example) and validated at boot (`backend/src/config/index.js`). Misconfiguration fails fast and prints the variable name, never its value.

## Project status

MVP feature-complete across the planned phases. Before production, read **Known limitations** in [docs/SECURITY.md](docs/SECURITY.md): single-instance timers, sockets and rate limits; heuristic anti-spoofing; and smoke-testing the MySQL repositories against a real database.
