
# Architecture

```
            ┌──────────────┐        ┌───────────────────────┐
 Browser ──▶│ nginx (web)  │──/api─▶│ Express API + Socket.io│──▶ MySQL 8 (spatial, CHECKs, triggers)
 (React)    │ SPA + CSP    │──/ws──▶│  routes → services →   │──▶ Private uploads (local / S3-compatible)
            └──────────────┘        │  repositories (Knex)   │──▶ Nominatim / OSRM (swappable providers)
 Expo app ──────────────── https ──▶│                        │──▶ Razorpay (orders, refunds, webhooks)
                                    └───────────────────────┘
```

## Backend layout (`backend/src`)

| Path                    | Responsibility                                                                            |
| ----------------------- | ----------------------------------------------------------------------------------------- |
| `config/`             | Zod-validated env; production guardrails                                                  |
| `container.js`        | Composition root (dependency injection); tests swap in memory repos and fakes             |
| `routes/index.js`     | Mounts the three isolated namespaces `/api/passenger`, `/api/captain`, `/api/admin` |
| `middleware/`         | authenticate (per-role), CSRF, rate limits, validation, uploads, central error handler    |
| `modules/auth`        | Google login, JWT, refresh rotation, admin TOTP                                           |
| `modules/captain`     | Onboarding, vehicle, documents, approvals                                                 |
| `modules/maps`        | Provider-agnostic geocoding/routing with caching and throttling                           |
| `modules/fare`        | Pure fare engine (no surge input) + signed quotes                                         |
| `modules/rides`       | State machine, matching dispatcher, OTP, location guard, lifecycle                        |
| `modules/payments`    | Razorpay client, wallet ledger, ride/cash/UPI payments, refunds, webhooks                 |
| `modules/trips`       | History, receipts, ratings, earnings, disputes                                            |
| `modules/admin`       | Dashboard, users, rides, payments, disputes, fare config, audit log                       |
| `modules/maintenance` | Hourly retention and cleanup jobs                                                         |
| `sockets/`            | Authenticated Socket.io server and notifier                                               |

## Ride lifecycle

```
SEARCHING ──accept──▶ ACCEPTED ──arrive(≤300 m)──▶ ARRIVED ──start(OTP)──▶ STARTED ──complete──▶ COMPLETED
    │                     │                           │                        │
    ├─▶ NO_CAPTAIN        └────────── cancel ─────────┴──▶ CANCELLED ◀── admin ─┘
    └─ cancel ─▶ CANCELLED
```

Matching offers the ride to the nearest eligible captain (approved, online, EV, fresh location, not busy) within 5 km, one at a time, with a 20 s timeout. It gives up after 10 offers or 3 minutes.

## Money flow

- **Fare**: quote (pinned config version) → booking → final fare = quote unless the route really changed (>15 % and >1 km longer, or drop moved), recomputed at the **same** rates.
- **Wallet**: top-up (Razorpay) → ledger credit; ride / cancellation fee → ledger debit. Every entry is unique per (wallet, reason, reference), so it can't apply twice.
- **Refunds**: to wallet (ledger credit) or back to UPI (Razorpay refund); top-up refunds also debit the wallet.

## Scaling notes

Stateless API apart from in-process timers, socket rooms and rate-limit counters. See "Known limitations" in `SECURITY.md` for the Redis/queue changes needed before running several instances.
