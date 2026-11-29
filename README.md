# common_

[![CI](https://github.com/imaro4ckin-dot/Common-app/actions/workflows/ci.yml/badge.svg)](https://github.com/imaro4ckin-dot/Common-app/actions/workflows/ci.yml)
![Node.js >= 22.5](https://img.shields.io/badge/node-%3E%3D22.5.0-339933?logo=node.js&logoColor=white)
![PostgreSQL 17 / Supabase](https://img.shields.io/badge/Supabase-PostgreSQL%2017-3ECF8E?logo=supabase&logoColor=white)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

> **Weekly small-group meetups that help newcomers build lasting friendships — built on Node.js, Vanilla ES Modules, Auth0, and Supabase PostgreSQL.**

---

## Overview

Moving to a new city makes building real friendships surprisingly hard: large one-off events create surface-level small talk, and you rarely see the same people twice.

**Common** is a full-stack web application designed around **repeated, small-group rituals** — 4 to 8 people meeting at the same time and place every week around a shared interest (a Tuesday river run, Thursday board games, a Sunday photo walk). The product focuses on reducing first-time awkwardness and turning repeat attendance into genuine familiarity.

### Lightweight by design
- **Minimal runtime footprint** — raw `node:http` router + Server-Sent Events (SSE) and a single production dependency (`pg`) connecting to **Supabase PostgreSQL**
- **No React / bundler / build step** — modular native browser ES modules (`public/views/`, `public/events/`)
- **No test framework** — built-in `node:test` + `node:assert/strict` running against real PostgreSQL 17 (`postgres:17-alpine` in CI / Docker, or embedded `@electric-sql/pglite` locally)

---

## Key Features

- **Worldwide Discovery, Multi-Currency & Timezones** — Select **any country** (195 ISO 3166-1 countries), **30 currencies**, and **IANA timezones** in Onboarding, Profile, Discover, and Start/Edit Group; search by name, place, city, country, or description; filter by activity, country, language, distance, friends, or newcomers. Interactive OpenStreetMap / Leaflet map with live country-aware Nominatim auto-geocoding and browser geolocation.
- **Shareable Invite Links & Open Graph Cards** — Every group has a rich `/g/:id` preview page and a rotatable invite token so hosts can share private Friends-only groups safely.
- **1-to-1 Direct Messages & Rich Group Chat** — Private DMs between friends and groupmates with unread badges and read receipts, plus group chat emoji reactions, message editing/deletion, host-pinned notices, extra plans, and live SSE updates.
- **Per-Session Attendance & Anti-Awkwardness Toolkit** — Weekly Going / Skip RSVPs, day-of `"I'm here"` arrival check-ins with `"what I'm wearing"` notes, a rotating **Welcome buddy** volunteer role, pinned weekly icebreakers, newcomer tips, and a 6-hour post-meetup connection & rating window.
- **Avatars, Themes & Installable PWA** — Custom photo upload (resized WebP/JPEG data URLs) or Auth0 picture sync, Dark/Light theme toggle, installable PWA manifest (`manifest.webmanifest`), and opt-in browser notifications.
- **Host Controls & Community Safety** — Full group editing, co-host delegation, host transfer, 2-week pause, member removal (`kick`), group deletion, waitlists with auto-promotion & 1-click spin-offs, bi-directional user **blocking**, and **safety reports**.
- **RFC 5545 Live Calendar Subscriptions** — Hand-rolled `.ics` / `webcal://` feeds with per-group `TZID`, `RRULE:FREQ=WEEKLY`, and automatic `EXDATE` exclusions, secured by rotatable 192-bit per-user feed tokens.
- **Auth0 Authentication** — Authorization Code + PKCE login/signup via Auth0 SPA JS (in-memory token cache), read-only public Discover view while signed out, and automatic first-login user provisioning.

---

## Architecture

```mermaid
flowchart LR
    Browser["Browser SPA<br/>Vanilla ES Modules · Leaflet · Auth0 SPA JS"]
    Auth0["Auth0 Tenant<br/>Universal Login (PKCE) · /userinfo"]
    Server["Node.js Server<br/>node:http · REST API · SSE · /healthz"]
    AuthMod["Auth Layer<br/>Bearer Verification · SHA-256 Cache · SSE Tickets"]
    DB[("Supabase PostgreSQL 17<br/>pg Pool · SQL Migrations · RLS Enabled")]
    OSM["OpenStreetMap / Nominatim<br/>Map Tiles & Geocoding"]

    Browser -->|"PKCE Login / Logout"| Auth0
    Browser -->|"REST (Bearer Token) & SSE (Single-Use Ticket)"| Server
    Browser -->|"Map Tiles & Place Search"| OSM
    Server --> AuthMod
    AuthMod -->|"Verify Access Token"| Auth0
    Server -->|"SSL / Supavisor Pooler"| DB
```

### Security & Database Engineering Highlights
- **Supabase PostgreSQL best practices**: Versioned SQL migration (`supabase/migrations/`), `BIGINT GENERATED ALWAYS AS IDENTITY` keys, `JSONB` arrays, `CHECK` constraints, complete foreign-key index coverage, partial unique indexes, and Row-Level Security (RLS) enabled on all 15 `public` tables with direct `anon`/`authenticated` grants revoked so every read and write goes through the Auth0-verified Node API.
- **Supavisor pooler compatible**: Uses `pg.Pool` with unnamed parameterized queries (`$1..$N`), compatible with both Supabase Transaction Pooler (`:6543`) and Session Pooler (`:5432`).
- **No client-trusted identity**: All protected routes require a verified Auth0 `Authorization: Bearer` token mapped to `users.auth0_sub`, verified against Auth0's `/userinfo` endpoint with a bounded SHA-256-keyed TTL cache.
- **Production hardening**: Strict `Content-Security-Policy` (inline theme script pinned by SHA-256 hash, `frame-ancestors 'none'`, no `unsafe-inline` scripts), `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, HSTS behind HTTPS, and `Cache-Control: no-store` on every API response.
- **Rate limiting**: Per-IP buckets (`read` 300/min, `write` 90/min, `heavy` 20/min for creating groups and reports) returning `429` + `Retry-After`; health checks and static files are exempt. Set `TRUST_PROXY=true` behind a reverse proxy to key on `X-Forwarded-For`.
- **Structured logging**: One JSON line per request (`id`, `method`, `path`, `status`, `ms`, `ip`) with personal calendar tokens and query strings redacted; `X-Request-Id` is returned to clients and 5xx responses never leak SQL or stack traces.
- **Avatars on a CDN**: Uploaded photos go to a public Supabase Storage `avatars` bucket (server-side upload with the service-role key, no client storage policies) and only the URL is stored in Postgres. Without `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` it transparently falls back to small base64 data URLs.
- **No tokens in URLs**: Live SSE streams use short-lived, single-use opaque tickets minted via `POST /api/events/ticket`.
- **Private-by-default redaction**: Signed-out `GET /api/state` redacts `friends_only` groups, private chat, meeting spots, invite tokens, and attendance; non-members never receive member chat or private group details over the wire.
- **Non-spoofable verification**: `PATCH /api/me` ignores client-supplied `verified` flags — the Verified badge is derived strictly from Auth0 `email_verified`.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Runtime & Server | Node.js ≥ 22.5 (`node:http`, Server-Sent Events, `process.loadEnvFile`) |
| Database | [Supabase](https://supabase.com/) PostgreSQL 17 (`pg` connection pool + SQL migrations) |
| Authentication | [Auth0 SPA JS](https://auth0.com/docs/libraries/auth0-spa-js) (PKCE) + server-side OIDC verification |
| Frontend | Modular Vanilla JavaScript ES modules, semantic HTML, custom CSS light/dark tokens |
| Maps & Geocoding | [Leaflet](https://leafletjs.com/) + [OpenStreetMap](https://www.openstreetmap.org/) + [Nominatim](https://nominatim.org/) |
| Calendar | Hand-rolled RFC 5545 `.ics` generator (`TZID` + `RRULE` + `EXDATE`) |
| Quality & CI | Built-in `node:test` + coverage gates, `@electric-sql/pglite` (local), `postgres:17-alpine` (CI & Docker) |

---

## Getting Started

**Requires Node.js ≥ 22.5.0.**

### 1. Clone, install, and configure `.env`
```bash
git clone https://github.com/imaro4ckin-dot/Common-app.git
cd Common-app
npm install
cp .env.example .env
```

Edit `.env` and fill in your **Supabase PostgreSQL** connection string and **Auth0 Single Page Application** credentials:
```env
DATABASE_URL=postgresql://postgres.<project-ref>:<db-password>@aws-0-eu-central-1.pooler.supabase.com:6543/postgres
AUTH0_DOMAIN=your-tenant.us.auth0.com
AUTH0_CLIENT_ID=your-spa-client-id
```

- **Supabase**: In your [Supabase Dashboard](https://supabase.com/dashboard) → **Connect** (or **Project Settings → Database**), copy the **Transaction pooler** (or Session pooler) URI into `DATABASE_URL`. Schema migrations live in `supabase/migrations/` and are also applied idempotently on server startup.
- **Auth0**: In the [Auth0 Dashboard](https://manage.auth0.com) → **Applications** → your **Single Page Application** → **Settings**, add `http://127.0.0.1:3456, http://localhost:3456` to **Allowed Callback URLs**, **Allowed Logout URLs**, and **Allowed Web Origins**.

### 2. Verify and run
```bash
npm run check          # syntax, ES module graph, SQL migration & config hygiene
npm run test:coverage  # unit, API & security tests with coverage thresholds
npm run smoke          # live HTTP & PostgreSQL smoke test
npm run test:e2e       # Playwright browser E2E (desktop + mobile Chromium)
npm start              # starts at http://127.0.0.1:3456
```

> First-time E2E setup: `npx playwright install chromium`. The E2E server (`scripts/e2e-server.js`) runs against embedded PostgreSQL 17 with Auth0 intentionally unconfigured, so it covers the public signed-out experience without any credentials.

### Optional: Supabase Storage for avatars
Add your project URL and **service-role key** (a secret, never commit it) to `.env`; the `avatars` bucket is created by `supabase/migrations/20261129130000_avatars_storage_bucket.sql`:
```env
SUPABASE_URL=https://<project-ref>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<service-role-key>
```

### Alternative: Run locally with Docker Compose (local Postgres 17)
```bash
docker compose up --build
```
This boots a local `postgres:17-alpine` database alongside the Common app container at `http://127.0.0.1:3456`.

### Deploy to Render (Free Tier)
Common ships with [`render.yaml`](./render.yaml) configured for Render's Free Docker web service (Frankfurt region, `/healthz` health check, `SEED_DEMO_DATA=false`):

1. Push your repository, then open:
   `https://render.com/deploy?repo=https://github.com/imaro4ckin-dot/Common-app`
2. When prompted, fill in the three required environment variables from your local `.env`:
   - `DATABASE_URL` (your Supabase Transaction/Session pooler URI)
   - `AUTH0_DOMAIN`
   - `AUTH0_CLIENT_ID`
   - *(Optional, for CDN-hosted avatars)* `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`
3. Once Render gives you `https://<your-service>.onrender.com`, add it to your Auth0 SPA application's **Allowed Callback URLs**, **Allowed Logout URLs**, and **Allowed Web Origins**.

---

## Project Structure

```text
common-app/
├── .github/workflows/
│   └── ci.yml                       # Multi-job CI (check + Node 22/24 Postgres 17 tests + smoke)
├── supabase/migrations/
│   └── 20261129000000_init_common.sql # PostgreSQL 17 schema, FK indexes & RLS lockdown
├── scripts/
│   ├── check.js                     # Syntax, ES module graph, migration & hygiene checker
│   └── smoke.js                     # Live HTTP + PostgreSQL smoke suite
├── src/
│   ├── server.js                    # HTTP server, /healthz, SSE stream, OG pages & REST API
│   ├── auth.js                      # Auth0 config, Bearer verification cache, SSE tickets
│   ├── db.js                        # Async PostgreSQL (pg.Pool) queries, init & seeding
│   ├── data.js                      # International seed people, groups & categories
│   └── ics.js                       # Per-group & per-user RFC 5545 ICS calendar generator
├── public/
│   ├── index.html                   # SPA shell (Auth0 SPA JS + ES module entry + PWA tags)
│   ├── manifest.webmanifest         # Installable PWA manifest
│   ├── icon.svg                     # App icon
│   ├── app.js                       # Router, render loop, deep links & startup bootstrap
│   ├── auth.js                      # Auth0 SPA client init, login/logout, silent tokens
│   ├── api.js                       # Authenticated fetch client & SSE reconnection logic
│   ├── state.js                     # Shared state, theme, unread, formatting & calendar helpers
│   ├── countries.js                 # 195 ISO countries, 30 currencies & IANA timezones
│   ├── sheets.js                    # Toasts, onboarding, invites, DMs, avatar cropper & reports
│   ├── events/                      # Delegated click, form & chat handlers
│   ├── views/                       # Discover, Group, Forms, My Groups, Calendar, People, Profile
│   ├── schedule.js                  # Shared session-date & 6h rating-window logic
│   ├── map.js                       # Leaflet discover map, mini-map & auto-geocoding picker
│   ├── icons.js                     # Inline SVG icon library + category definitions
│   └── styles.css                   # Dark/light design tokens & responsive layout
├── test/
│   ├── helpers.js                   # Postgres test harness (TEST_DATABASE_URL or PGlite)
│   ├── unit.test.js                 # Pure unit tests (countries, schedule, auth, db, ICS)
│   ├── security.test.js             # Auth boundaries, XSS escaping, privacy & traversal tests
│   ├── hardening.test.js            # Rate limiter, CSP/headers helpers & Supabase Storage avatar store
│   └── app.test.js                  # End-to-end API, SSE, chat, DM & invite integration tests
├── e2e/
│   ├── public.spec.js               # Playwright signed-out tests (discovery, map, theme, gates, headers)
│   └── authenticated.spec.js        # Playwright signed-in tests (onboarding, groups, chat/pins, DMs, profile)
├── playwright.config.js             # Desktop + mobile Chromium projects, auto-starts the E2E server
├── Dockerfile
├── docker-compose.yml
├── render.yaml                      # Render Free Docker blueprint (Frankfurt + /healthz)
├── .env.example
└── package.json
```

---

## Configuration

| Environment Variable | Default | Description |
|---|---|---|
| `DATABASE_URL` | — | **Required.** Supabase PostgreSQL (or local Postgres) connection URI |
| `PG_POOL_MAX` | `10` | Maximum `pg.Pool` connections |
| `PGSSLMODE` | auto | Set to `disable` for local Postgres without SSL; auto-enabled for `supabase.co`/`supabase.com` |
| `TEST_DATABASE_URL` | — | Optional Postgres URI for running `npm test` against a networked Postgres instance (uses embedded PGlite if unset) |
| `AUTH0_DOMAIN` | — | Auth0 tenant hostname (e.g. `your-tenant.us.auth0.com`, no `https://`) |
| `AUTH0_CLIENT_ID` | — | Auth0 Single Page Application Client ID |
| `AUTH0_AUDIENCE` | — | Optional Auth0 API identifier |
| `SEED_DEMO_DATA` | `false` | Set to `true` in local development to seed sample groups/users when `public.users` is empty |
| `ALLOW_DEMO_RESET` | `false` | Set to `true` in local development to enable `POST /api/reset` |
| `PORT` | `3456` | HTTP server port |
| `BIND_HOST` | `127.0.0.1` | Interface to bind (the Dockerfile sets `0.0.0.0`) |
| `TRUST_PROXY` | `false` | Trust `X-Forwarded-For` / `X-Forwarded-Proto` behind a reverse proxy |
| `LOG_REQUESTS` | `true` | Structured JSON access logs (`false` to silence) |
| `SUPABASE_URL` | — | Optional. Enables Supabase Storage avatar uploads |
| `SUPABASE_SERVICE_ROLE_KEY` | — | Optional **secret** used server-side only for avatar uploads |

---

## License

[MIT](./LICENSE)
