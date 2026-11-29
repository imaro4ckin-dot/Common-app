# common_

[![CI](https://github.com/imaro4ckin-dot/Common-app/actions/workflows/ci.yml/badge.svg)](https://github.com/imaro4ckin-dot/Common-app/actions/workflows/ci.yml)
![Node.js >= 22.5](https://img.shields.io/badge/node-%3E%3D22.5.0-339933?logo=node.js&logoColor=white)
![Zero Dependencies](https://img.shields.io/badge/dependencies-0-blue)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

> **Weekly small-group meetups that help newcomers build lasting friendships — built end-to-end with zero npm dependencies.**

---

## Overview

Moving to a new city makes building real friendships surprisingly hard: large one-off events create surface-level small talk, and you rarely see the same people twice.

**Common** is a full-stack web application designed around **repeated, small-group rituals** — 4 to 8 people meeting at the same time and place every week around a shared interest (a Tuesday river run, Thursday board games, a Sunday photo walk). The product focuses on reducing first-time awkwardness and turning repeat attendance into genuine familiarity.

### Why zero dependencies?
Every part of the backend and frontend runs directly on standard platform APIs:
- **No Express/Fastify** — raw `node:http` router + Server-Sent Events (SSE)
- **No ORM / native SQLite bindings** — built-in `node:sqlite` (`DatabaseSync` with WAL mode & safe migrations)
- **No React / bundler / build step** — modular native browser ES modules (`public/views/`, `public/events/`)
- **No test framework** — built-in `node:test` + `node:assert/strict`

---

## Key Features

- **Worldwide Discovery, Search & Multi-Country Map** — Select **any country** (full ISO 3166-1 list) in Onboarding, Profile, Discover, and Start/Edit Group; search by name, place, city, country, or description; filter by activity, country, language (14 global languages), distance, friends, or newcomers. Interactive OpenStreetMap / Leaflet map with distance rings and country-aware global Nominatim location search.
- **Per-Session Attendance & Co-Attendance** — Weekly Going / Skip RSVPs reset cleanly per session, track real meetups attended, highlight member streaks/tenure, and display `"Met N×"` co-attendance history.
- **Anti-Awkwardness Toolkit** — Day-of `"I'm here"` arrival check-ins with `"what I'm wearing"` notes, a rotating **Welcome buddy** volunteer role (arrives 5 minutes early for newcomers), pinned weekly icebreakers, and newcomer tips.
- **Post-Meetup Connection Loop** — 6-hour post-session rating window paired with `"Who did you click with?"` 1-tap familiar-face and coffee catch-up prompts.
- **Live Chat with Timestamps & Unread Badges** — Server-Sent Events (`/api/events`) keep group chat, extra plans, RSVPs, and arrival check-ins synced live, with relative message timestamps and per-group unread badges in My Groups and the navigation bar.
- **People Directory, Host Controls & Community Safety** — People tab sorted by shared groups, newcomers, and shared interests; host group editing (`#edit-group-*`), co-host delegation, host transfer, 2-week pause, inline two-step member removal (`kick`) and group deletion; user **blocking** (hides messages & removes friendship) and **reporting** for users and groups.
- **Waitlists & 1-Click Spin-Offs** — Automatic waitlist promotion with in-app notifications when a spot opens, plus 1-click spin-off group creation that invites waitlisted peers when 2+ people are waiting.
- **Live Real-Time Sync** — Server-Sent Events (`/api/events`) keep group chat, extra plans, RSVPs, and arrival check-ins updated live without polling.
- **RFC 5545 Live Calendar Subscriptions** — Hand-rolled `.ics` / `webcal://` feeds with `RRULE:FREQ=WEEKLY` and automatic `EXDATE` exclusions for skipped or paused weeks, secured by rotatable 192-bit per-user feed tokens.
- **Auth0 Authentication** — Authorization Code + PKCE login/signup via Auth0 SPA JS (in-memory token cache), read-only public Discover view while signed out, and automatic first-login user provisioning with 3-step onboarding.

---

## Architecture

```mermaid
flowchart LR
    Browser["Browser SPA<br/>Vanilla ES Modules · Leaflet · Auth0 SPA JS"]
    Auth0["Auth0 Tenant<br/>Universal Login (PKCE) · /userinfo"]
    Server["Node.js Server<br/>node:http · REST API · SSE"]
    AuthMod["Auth Layer<br/>Bearer Verification · SHA-256 Cache · SSE Tickets"]
    DB[("SQLite (node:sqlite)<br/>WAL Mode · Schema Migrations")]
    OSM["OpenStreetMap / Nominatim<br/>Map Tiles & Geocoding"]

    Browser -->|"PKCE Login / Logout"| Auth0
    Browser -->|"REST (Bearer Token) & SSE (Single-Use Ticket)"| Server
    Browser -->|"Map Tiles & Place Search"| OSM
    Server --> AuthMod
    AuthMod -->|"Verify Access Token"| Auth0
    Server --> DB
```

### Security & Engineering Highlights
- **No client-trusted identity**: Removed client-controlled user headers; all protected routes require a verified Auth0 `Authorization: Bearer` token mapped to `users.auth0_sub`.
- **No hand-decoded JWTs**: Access tokens are verified against Auth0's `/userinfo` endpoint with a bounded, SHA-256-keyed in-memory TTL cache.
- **No tokens in URLs**: Live SSE streams use short-lived, single-use opaque tickets minted via `POST /api/events/ticket`, so Bearer tokens never appear in query strings or logs.
- **Private-by-default redaction**: Signed-out `GET /api/state` redacts `friends_only` groups, private chat, meeting spots, and individual attendance; non-members never receive member chat over the wire.
- **Non-spoofable verification**: `PATCH /api/me` ignores client-supplied `verified` flags — the Verified badge is derived strictly from Auth0 `email_verified`.
- **Revocable calendar URLs**: Personal `webcal://` feeds authenticate via high-entropy per-user tokens (`/api/calendar/:token.ics`) that users can rotate at any time.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Runtime & Server | Node.js ≥ 22.5 (`node:http`, Server-Sent Events, `process.loadEnvFile`) |
| Database | SQLite via built-in `node:sqlite` (`WAL` mode + `busy_timeout`) |
| Authentication | [Auth0 SPA JS](https://auth0.com/docs/libraries/auth0-spa-js) (PKCE) + server-side OIDC verification |
| Frontend | Modular Vanilla JavaScript ES modules, semantic HTML, custom CSS tokens |
| Maps & Geocoding | [Leaflet](https://leafletjs.com/) + [OpenStreetMap](https://www.openstreetmap.org/) + [Nominatim](https://nominatim.org/) |
| Calendar | Hand-rolled RFC 5545 `.ics` generator (`RRULE` + `EXDATE`) |
| Quality & CI | Built-in `node:test`, custom ES module graph checker (`npm run check`), GitHub Actions |

---

## Getting Started

**Requires Node.js ≥ 22.5.0** (for the built-in `node:sqlite` module).

### 1. Clone and configure Auth0
```bash
git clone https://github.com/imaro4ckin-dot/Common-app.git
cd Common-app
cp .env.example .env
```

Edit `.env` and set your Auth0 **Single Page Application** credentials:
```env
AUTH0_DOMAIN=your-tenant.us.auth0.com
AUTH0_CLIENT_ID=your-spa-client-id
```

In the [Auth0 Dashboard](https://manage.auth0.com) → **Applications** → your **Single Page Application** → **Settings**, add:
- **Allowed Callback URLs**: `http://127.0.0.1:3456, http://localhost:3456`
- **Allowed Logout URLs**: `http://127.0.0.1:3456, http://localhost:3456`
- **Allowed Web Origins**: `http://127.0.0.1:3456, http://localhost:3456`

### 2. Verify and run
```bash
npm run check   # syntax + ES module import/export verification
npm test        # unit, auth, migration, API, ICS, and SSE tests
npm start       # starts at http://127.0.0.1:3456
```

Open **http://127.0.0.1:3456**. Signed-out visitors can browse public groups immediately; click **Sign up** or **Log in** to authenticate, complete the 3-step onboarding, and join or start groups.

The SQLite database (`data/common.db`) is created and seeded automatically on first launch. Delete `data/common.db` and restart to reset everything (or set `ALLOW_DEMO_RESET=true` in `.env` during local development).

---

## Project Structure

```text
common-app/
├── .github/workflows/
│   └── ci.yml           # GitHub Actions CI (Node 22 & 24: check + test)
├── scripts/
│   └── check.js         # Zero-dependency syntax & ES module import/export verifier
├── src/
│   ├── server.js        # HTTP server, SSE stream, REST API routes
│   ├── auth.js          # Auth0 config, Bearer verification cache, SSE tickets
│   ├── db.js            # SQLite schema, migrations, seed data, queries
│   ├── data.js          # Seed people, groups, areas, categories
│   └── ics.js           # Per-group & per-user RFC 5545 ICS calendar generator
├── public/
│   ├── index.html       # SPA shell (loads Auth0 SPA JS SDK + ES module entry)
│   ├── app.js           # Router, render loop, and startup bootstrap
│   ├── auth.js          # Auth0 SPA client init, login/logout, silent tokens
│   ├── api.js           # Authenticated fetch client & SSE reconnection logic
│   ├── state.js         # Shared state, UI flags, formatting, unread & calendar helpers
│   ├── countries.js     # Complete ISO 3166-1 country list & normalization helpers
│   ├── sheets.js        # Toast, 3-step onboarding dialog, and modal/report sheets
│   ├── events/
│   │   ├── clicks.js    # Delegated click action handlers
│   │   └── forms.js     # Form change, input, and submit handlers
│   ├── views/
│   │   ├── discover.js  # Discover grid/map view, filters, group card
│   │   ├── group.js     # Group detail, RSVP, arrival check-in, chat
│   │   ├── forms.js     # Start group & Edit group forms + live previews
│   │   └── pages.js     # My Groups, Calendar, People, Profile, sign-in gate
│   ├── schedule.js      # Shared session-date & 6h rating-window logic
│   ├── map.js           # Leaflet discover map, mini-map, global location picker
│   ├── icons.js         # Inline SVG icon library + category definitions
│   └── styles.css       # Design tokens, responsive layout, components
├── test/
│   └── app.test.js      # Unit, migration, Auth0 security, API, ICS & SSE tests
├── .env.example         # Environment variable template
├── LICENSE              # MIT License
└── package.json
```

---

## API Reference

Protected endpoints require `Authorization: Bearer <access_token>`. Signed-out requests to `GET /api/state` receive a redacted public Discover payload.

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/health` | Public | Health check |
| `GET` | `/api/auth/config` | Public | Public Auth0 SPA configuration (`configured`, `domain`, `clientId`, `audience`) |
| `GET` | `/api/state` | Optional | Public discovery state (signed out) or full personalised state (authenticated) |
| `POST` | `/api/events/ticket` | Bearer | Issue a single-use 60s SSE stream ticket |
| `GET` | `/api/events?ticket=` | Ticket | Server-Sent Events stream for live updates |
| `PATCH` | `/api/me` | Bearer | Update profile, home location, interests, languages, availability |
| `POST` | `/api/me/calendar-token/rotate` | Bearer | Rotate the user's private calendar subscription token |
| `POST` | `/api/notifications/read` | Bearer | Mark notifications read |
| `POST` | `/api/groups` | Bearer | Create a group (supports `spinoffFrom` waitlist invites) |
| `PATCH` | `/api/groups/:id` | Host / Co-host | Update operational notes (co-host) or full group details (host) |
| `POST` | `/api/groups/:id/join` | Bearer | Join a group |
| `POST` | `/api/groups/:id/leave` | Bearer | Leave a group (auto-promotes & notifies first waitlisted user) |
| `POST` | `/api/groups/:id/rsvp` | Bearer | Per-session RSVP (`going` / `skip`) with attendance milestones |
| `POST` | `/api/groups/:id/arrive` | Bearer | Toggle `"I'm here"` check-in & optional arrival note |
| `POST` | `/api/groups/:id/welcome-buddy` | Bearer | Toggle weekly Welcome buddy role |
| `POST` | `/api/groups/:id/messages` | Bearer | Post a chat message or propose an extra plan |
| `POST` | `/api/groups/:id/plans/:msgId/toggle` | Bearer | Join / leave an extra plan in chat |
| `POST` | `/api/groups/:id/waitlist` | Bearer | Join / leave waitlist for a full group |
| `POST` | `/api/groups/:id/rate` | Bearer | Rate meetup within 6h after session end (`1` or `-1`) |
| `POST` | `/api/groups/:id/pause` | Host / Co-host | Pause or resume group for 2 weeks |
| `POST` | `/api/groups/:id/transfer` | Host | Transfer group hosting to another member |
| `POST` | `/api/groups/:id/kick` | Host | Remove a member from the group |
| `POST` | `/api/groups/:id/delete` | Host | Delete the group |
| `GET` | `/api/groups/:id/calendar.ics` | Optional | Download recurring group `.ics` invite (pass `?token=` for personal `EXDATE`) |
| `GET` | `/api/calendar/:token.ics` | Feed token | Combined live `.ics` subscription feed for all joined groups |
| `POST` | `/api/wishlist` | Bearer | Toggle category demand wish |
| `POST` | `/api/friends/:id/toggle` | Bearer | Add / remove a familiar face |
| `POST` | `/api/blocks/:id/toggle` | Bearer | Block / unblock a user (hides chat messages & removes friendship) |
| `POST` | `/api/reports` | Bearer | Submit a safety report for a user or group |
| `POST` | `/api/reset` | Bearer + flag | Re-seed database (only when `ALLOW_DEMO_RESET=true`) |

---

## Configuration

| Environment Variable | Default | Description |
|---|---|---|
| `AUTH0_DOMAIN` | — | Auth0 tenant hostname (e.g. `your-tenant.us.auth0.com`, no `https://`) |
| `AUTH0_CLIENT_ID` | — | Auth0 Single Page Application Client ID |
| `AUTH0_AUDIENCE` | — | Optional Auth0 API identifier |
| `ALLOW_DEMO_RESET` | `false` | Set to `true` in local development to enable `POST /api/reset` |
| `PORT` | `3456` | HTTP server port |
| `COMMON_DB_PATH` | `data/common.db` | SQLite database file path |

---

## License

[MIT](./LICENSE)
