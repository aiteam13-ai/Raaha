# RAAHA (राह) — Every path, sorted.

A real-time ride-hailing platform: rider and driver apps, live maps, fare estimation, intelligent dispatch, and **RAAHA Predict**, which positions drivers before riders ask. (Formerly "Pulse"; code identifiers such as `pulse/` folders and `PULSE_EVENTS` keep the old name on purpose, see the rename checklist in the PR notes.)

## Phases 0–7

See [PRD.md](PRD.md) for the full plan. This repo implements **Phase 0 (foundation)** **Phase 1 (maps & location)** and **Phase 2 (fare & booking)** **Phase 3 (dispatch + trip lifecycle)** and **Phase 4 (intelligent dispatch)** and **Phase 5 (payments, ratings, history, safety)** and **Phase 6 (simulation engine + admin console)** and **Phase 7 (RAAHA Predict: predictive pre-positioning + wait-time guarantee)**.

## Layout
- `apps/web` — Vite + React + TS + Tailwind v4 + Zustand + React Router
- `apps/server` — Express 5 + Socket.IO + Prisma (SQLite by default)
- `packages/shared` — roles, zod schemas, socket event names

## Run
```bash
npm install
cp .env.example apps/server/.env   # then set JWT_SECRET
npm run seed                        # creates DB + 1 admin, 5 riders, 20 drivers
npm run dev                         # server :4000, web :5173
```
Open http://localhost:5173 and use the **Demo accounts** buttons (mock OTP is auto-filled in dev; also printed in the server console).

Seeded logins: admin `+919000000000`, riders `+919000000101..105`, drivers `+919000000201..220`.

## Scripts
`dev` · `build` · `test` · `seed` · `lint` (typecheck) · `typecheck`

## Auth
Phone/email + mock OTP (hashed, 5 min TTL, 5 attempts) → 7-day JWT. Roles: passenger | driver | admin. Admins cannot be self-created. New drivers start unapproved. Sockets authenticate with the same JWT.

## Notes
- Uses **npm workspaces** (pnpm was not installed in the build environment).
- Dev DB is SQLite; `docker-compose.yml` provides Postgres + Redis for later phases (not exercised in Phase 0).

## Phase 1 demo (two windows)
Each browser **tab** keeps its own session, so use two tabs/windows.
1. Tab A: log in as **Driver** → *Simulate drive* → *Go online*.
2. Tab B: log in as **Passenger** → the driver's 🚗 glides on the map; search a destination to see the route.

Server geo endpoints (`/geo/search`, `/geo/reverse`, `/geo/route`) proxy Nominatim/OSRM with caching and fall back to a haversine estimate if OSRM is down. Presence/location: `POST /driver/status`, socket `driver:location`, `GET /drivers/nearby`. Drivers silent for 30 s are auto-removed.

## Phase 2 notes
- Fares: `GET /fare/estimate` (all 5 vehicle types, ETA, range, itemised "explain" lines). Rates live in `packages/shared/src/pricing.ts`. Promos to try: `PULSE50`, `WELCOME20`.
- Booking: `POST /rides` re-quotes server-side, is idempotent (`idempotencyKey`), allows one active ride per rider, and supports scheduled rides (≥15 min ahead; searching starts 10 min before).
- All status changes go through `RideService.transition` (state machine in `apps/server/src/rideState.ts`), audited and pushed over the `ride:status` socket event.

## Phase 3: dispatch v1 and trip lifecycle
- **Dispatch:** offers go to one driver at a time (15 s timeout), cascade on decline/timeout, and end in `no_drivers` after 60 s. A driver holds at most one offer at a time; accept/decline/timeout are mutually exclusive (atomic). Phase 4 upgraded *who* gets the offer (below).
- **Trip flow:** offer → accept (auto-moves to `driver_arriving`) → *I've arrived* → rider's 4-digit OTP → *Start trip* → *End trip*. Final fare is recomputed from the distance actually driven (capped at 1.5× the quote).
- **Cancellation:** free before a driver is assigned and for 2 min after; then ₹30 (en route) / ₹50 (arrived). Driver cancels raise their cancel rate. Drivers can't go offline mid-ride.
- **Resync:** `GET /driver/me` and `GET /rides/active` restore state after reload/reconnect; the server rehydrates active rides on restart.
- **Full-ride demo:** Tab A: driver → *Simulate* → 10× → *Go online* (seeded driver 201 is an **Auto**). Tab B: passenger → book an **Auto** → accept in tab A → the simulated driver drives to the pickup; tap *I've arrived*, enter the rider's OTP, *Start trip*, then *End trip* when it reaches the drop.
- Env: `GEOFENCE_M=300` makes "I've arrived" require being within 300 m of the pickup (off by default).

## Phase 4: intelligent dispatch (`apps/server/src/dispatch/`)
| Module | Job |
|---|---|
| `candidates.ts` | Expanding radius 1 → 2 → 4 km (stops once ≥3 candidates); drops busy, already-tried and recently-declined drivers |
| `eta.ts` | One batched OSRM `/table` call per request, LRU+TTL cache, haversine × 1.35 fallback |
| `scoring.ts` | Weighted score: ETA .40, rating .15, acceptance .15, heading .10, fairness .10, reposition .10, cancel-risk −.20 (weights in `config.ts`); returns the factor breakdown and plain-language reasons |
| `batch.ts` | Requests are collected for 2 s, then matched globally with the **Hungarian algorithm** (greedy fallback above 60 requests) |
| `offers.ts` | Offer book: atomic claim so accept / decline / timeout / cancel can't race |
| `service.ts` | Orchestration; after 30 s unmatched it widens to 8 km and adds a ₹25 bonus to the offer |

Every offer stores its score and factor breakdown (`RideOffer.factorsJson`); the rider's **Why this driver?** popover reads it. `policy: "nearest"` keeps the v1 baseline available for A/B tests.

**Benchmark:** `npm run bench -w @raaha/server -- --drivers 450 --seeds 8` (`--escalate 1` adds production escalation). Simulates 1,000 requests with demand bursts against the same fleet under both policies.

Equal 5 km reach, 450 drivers: avg pickup ETA **−3.4%**, unmatched **−12.6%**, tail (P95) ETA and driver fairness ≈ unchanged. 320 drivers: ETA **−7.5%**, unmatched −3.7%. With 30 s escalation: unmatched **−62%**, but rescued rides have longer pickups (avg +13%, P95 +56%). Phase 4 is a modest win; the large gains are expected from Phase 7's predictive pre-positioning, because the benchmark shows supply drifting out of demand hotspots.

## Phase 5: payments, feedback, history, safety
**Money** (`payments.ts`, ledger in `LedgerEntry`; all simulated, no real gateway)
- Platform fee is 20%. **Cash:** driver keeps the cash, fee is debited from their balance. **Wallet:** rider debited, driver credited fare − fee. **UPI/card:** charge recorded (simulated), driver credited.
- Settlement is idempotent (`Payment.rideId` is unique) and re-run at boot for any completed ride missing a payment. Late-cancellation fees are charged to the rider (wallet can go negative = "amount due") and credited to the driver.
- Wallet top-up `POST /wallet/topup` (₹50–5,000). Driver earnings `GET /driver/earnings`.

**Feedback:** `POST /rides/:id/rate` - 1–5 stars, tags, comment, rider-only tip (cash tips are informational). One rating per side, 3-day window. Averages use a weighted prior so one bad rating can't wreck a good driver.

**History & receipts:** `GET /rides/history`, `/driver/rides/history` (status/date/address filters, cursor paging); `GET /rides/:id/detail` (itemised fare, payment, recorded path for **route replay**); `GET /rides/:id/receipt?format=html|pdf` (rider only, HTML-escaped).

**Safety**
- **SOS** `POST /rides/:id/sos` (rider or driver, active ride only): pushed to the admin console over the socket right after the row is saved (before contacts are notified); rider's trusted contacts are "texted" (logged to the server console) with a live link. Admin resolves from the console.
- **Share trip** `POST /rides/:id/share` -> public read-only page `/track/:token` (no login; driver first name, plate, rating, live position; no OTP/rider identity). Expires after 6 h or 30 min after the ride ends; revocable.
- **Trusted contacts** (max 5) and **in-ride chat** over the socket (participants only, active ride only, phone numbers masked, 20 msgs/min).
- Browser notifications for offers, driver arrived, trip complete, chat and SOS fire when the tab is in the background.

New screens: rider **Trips** and **Wallet & safety**; driver **Trips** and **Earnings**; admin **Safety alerts** panel.

## Phase 6: simulation engine & admin console
**Simulation** (`apps/server/src/sim/`): virtual drivers and riders that drive the *real* services (booking, dispatch, offers, trip lifecycle, payments), so everything you see is the production code path.
- Riders request rides from a **time-of-day demand model**: offices peak at rush hour, the station in the morning/evening, the mall in the afternoon, nightlife late (wrapping past midnight). Drivers accept, decline, ignore or cancel with configurable probabilities, move along (estimated or real OSRM) routes, take the rider's OTP, drive, and complete.
- **Speed multiplier** (1×/5×/20×/50×) scales virtual time. **Seeded RNG**: the same seed reproduces the same fleet and demand.
- Controls: start / pause / resume / reset (reset deletes every simulated user, ride, payment and audit row).
- "Fast" routing never calls the public routing server, so large fleets are safe; "Real roads" is for small visual demos.

**Admin console** (`/admin/*`): **Live** (KPI cards + sparklines, live fleet map with clustering, simulation controls and a health check), **Approvals** (approve or decline drivers with a reason), **Pricing** (surge: off / automatic / manual with a cap, and per-vehicle fare rates with a live preview), **Safety** (SOS alerts and disputes with refunds), **Rides**.
- Auto surge = waiting requests ÷ idle drivers in a ~2 km zone, smoothed per zone. Off by default.
- Riders and drivers can report a finished trip from their trip history; admins refund (capped at what was paid, once) or dismiss.

**Scaling the live map:** instead of one socket message per driver update, each client tells the server which map area it is viewing (`viewport:set`) and gets **one batched snapshot per second** with only those drivers (clustered for admins when zoomed out, nearest 60 for riders). With nobody watching the hub does no work.

**Database note:** SQLite allows one writer, so the app uses a single pooled connection (`connection_limit=1`) plus WAL. A load test with the default pool hit "socket timeout" errors under simulation load, which this fixed.

**Performance test result** (500 drivers + 200 riders, 10 min, 5× speed, an admin watching the whole city): tick time p95 **5.6 ms** (budget 2,000 ms), event-loop lag p99 ≤ **12.8 ms**, heap **28.3 → 30 MB (+0.18 MB/min)**, **0 errors**, 391 rides requested / 206 completed. **PASS**.

**Performance test:** `npm run perf -w @raaha/server -- --minutes 10 --drivers 500 --riders 200 --speed 5` (isolated `perf.db`, an admin watching the whole city over a real socket; exits non-zero on failure).

## Phase 7: RAAHA Predict — predictive pre-positioning + wait-time guarantee
Most apps react: a rider taps *Request*, then the nearest driver is found. RAAHA Predict predicts where requests are about to appear, nudges idle drivers there first, and — because supply is shaped ahead of time — can **promise** a pickup time.

**How it works** (`apps/server/src/pulse/`)
- **Zones** (`zones.ts`): a ~1 km grid over the city (500 m cells are too sparse to forecast at city-scale volumes).
- **Forecast** (`forecast.ts`): per zone, a blend of a *seasonal baseline* (requests/min at this hour of the week), an *EWMA of recent demand* and the *neighbouring zones' recent demand* (0.5 / 0.35 / 0.15), with a confidence score. Transparent maths, no black box. Seeded from the simulation's demand profile; logged every minute to `ZoneDemandLog` with idle supply.
- **Planner** (`reposition.ts`): a zone is short when forecast demand × confidence exceeds the idle drivers there or on their way. Donors are idle drivers in zones with surplus. A min-total-distance **Hungarian** assignment sends the *nearest* donors, one per missing driver, so zones are never overcrowded. Suggestions say *"move 1.2 km — about 3 rides expected — +₹40 bonus on arrival"*.
- **Live** (`service.ts`): suggestions every 30 s, accept/ignore, expiry after 10 min, withdrawn if the driver is matched on the way, bonus paid once on arrival, and "pre-positioned for this zone" becomes a **dispatch scoring feature** (`reposition` weight 0.10).
- **Guarantee** (`guarantee.ts`): at quote time the badge **✅ Guaranteed pickup ≤ N min** appears only when RAAHA Predict is confident (≥ 0.70: enough nearby drivers, tight ETAs, low competing demand). If the driver is more than 2 min late (or no driver is found) the rider's wallet is credited (10% of the fare, ₹10–50) exactly once and they're notified. Rider cancellations count as neither. Scheduled rides are never promised.
- **Driver RAAHA Predict score** (acceptance, rating, reliability, following tips) and the **fairness boost** for long waits are shown in the driver app.
- **Admin:** *Live* has RAAHA Predict switches, forecast heatmap overlay, forecast-vs-actual chart and outcome counters; **RAAHA Predict impact** runs the A/B comparison below.

**The A/B comparison** (`world.ts`, `compare.ts`; admin → *RAAHA Predict impact*, or `npx tsx bench/pulseCompare.ts --seeds 5`): a fast deterministic model of the market replays one seeded day of demand under three policies using the *real* scoring, batching, forecast and planner code. Same riders, same drivers, same accept/decline behaviour — only the policy differs.

| Policy | What idle drivers do |
|---|---|
| **Wait** | stay where their last trip ended (the most favourable baseline for empty mileage) |
| **Chase** (reactive) | each drives toward the hottest nearby zone on the *recent*-demand map, uncoordinated → herding. The realistic status quo |
| **RAAHA Predict** | follow coordinated, forecast-based suggestions |

**Results** (default scenario: 500 drivers, ~11 requests/min, 07:00–11:00; 5 fresh seeds 200–204):

| | vs **chase** | vs **wait** |
|---|---|---|
| Pickup ETA | −5.4% | **−27.2%** |
| Dead mileage per ride | **−37.7%** | **+30.9% (worse)** |
| Cancellations / unserved | −11.2% | −47.6% |
| Promises kept | 97.6% (target 90%) | |

**Honest reading of the targets (−25% ETA and −20% dead mileage):** *no single baseline shows both.* Against drivers who chase the surge map RAAHA Predict meets the dead-mileage target by a wide margin but ETA improves only ~5–10%; against drivers who wait in place it meets the ETA target but drives more empty kilometres. The truth for real fleets lies between those two assumptions. The structural reason: a relocated driver is typically matched within ~20 minutes and then ends up elsewhere, so the pickup distance saved by one move is usually less than the empty distance driven to make it. Pre-positioning therefore trades some empty mileage for speed unless it replaces something worse, which is exactly what it does to uncoordinated chasing.

**Sensitivity (3 seeds, vs chase / vs wait):** fleet 350 → ETA −4% / −10%, dead km −17% / +23%; 420 → −10% / −20%, −27% / +25%; 520 → −10% / −30%, −40% / +36%; 650 → −4% / −35%, −55% / +42%; 800 → −8% / −42%, −67% / +54%. Gains are largest when the fleet is moderately loaded (shortage hurts everyone; surplus makes positioning moot). Robustness (500 drivers): forecast history 40% too low → dead km −36%, ETA −3.6%; 60% too high → −37%, −4.5%; only half the drivers following tips → −38%, ETA −1.8%. The dead-mileage win is robust; the ETA win shrinks when the forecast is wrong or drivers ignore tips.

**How RAAHA Predict was tuned** (planner `minDeficit 0.4`, `maxMoveKm 5`, `maxMovesPerRound 60`, `minConfidence 0.3`, planning every 30 s, 3-min cooldown): a 96-point grid search over deficit threshold, need-per-ride, max move distance, cadence, cooldown and move cap, scored by `min(ETA gain ÷ 25, dead-km gain ÷ 20)` against the chase baseline on **training seeds 1–2**, then validated on **held-out seeds 101–103** (ETA −9.4%, dead km −27.3%, cancellations −15.4%) and again on fresh seeds 200–204 (table above). A first sweep of conservative settings against the wait baseline found nothing better than doing nothing, which is how the structural trade-off above was discovered. The weights were not tuned to flatter the numbers; the realistic-baseline framing was added because it's what the PRD describes (a surge map shows where demand *was*), and both baselines are always reported.

**Live check:** with RAAHA Predict on and 120 simulated drivers at 20×, 57 tips were sent in the first minute, 84% followed, 22 drivers arrived and earned bonuses; riders saw **Guaranteed pickup ≤ 4 min** on Bike/Mini and ≤ 5 on Auto, with no badge where supply was thin (one sedan, no XL).

RAAHA Predict is **off by default**; switch it on from the admin Live page.


## Commute Pass (daily rides on autopilot)
A rider buys a pass for a home ↔ office route; **RAAHA books every ride for them** through the normal matching engine and only sends a notification with the driver's details.

- **Config:** every number lives in one file, `packages/shared/src/commute.ts` → `COMMUTE` (discount %, time windows, escalation radius, hint radius, lead times).
- **Price:** `(fare home→office + fare office→home) × commute days − 10%`, computed by the server from the existing fare estimator (no booking fee, no surge). One-way = one ride per day. The client never sends a price. Savings are shown against paying per ride at today's fares.
- **Scheduler** (`apps/server/src/commute/scheduler.ts`): books a fixed-fare trip 30 min before each window; never twice for a slot; skips weekends/skipped days/paused passes. **Guarantee:** if no driver is assigned 5 min before pickup it escalates (wider radius, priority boost) and notifies the rider; every miss is logged.
- **Money:** the driver is paid exactly what a normal ride on that fare pays; RAAHA absorbs the discount as a *subsidy* (ledger `pass_subsidy`, shown on the driver's Earnings and the admin page).
- **Matcher hints:** idle drivers near a pickup in the next 15 min are held back for it, and RAAHA Predict gets those pickups as demand hints.
- **Screens:** rider → *Commute Pass* (builder, today's rides, skip / pause / resume / cancel / renew); admin → *Commute Pass* (revenue vs pay-per-ride, rides per pass, renewals, subsidy, guarantee log).
- **Schema:** additive only (`CommutePass`, `PassRide`, `PassEvent`, `Ride.passId`, `Payment.subsidy`). Existing data is untouched; update with `npm run db:push`.
- **Tests:** `apps/server/test/commute.test.ts` (20 integration tests) and `packages/shared/src/commute.test.ts` (pricing, eligibility). `npm test` runs everything.

## Brand & design system
- **Tokens:** `apps/web/src/design/tokens.css` (Saffron `#F59E0B`, Deep indigo `#1F1B4D`, Terracotta `#C2512E`, Peacock `#0F766E`, Off-white `#FFF8EE`, Sand `#F3E6D3`; light by default, charcoal-indigo dark). Fonts: Plus Jakarta Sans + Mukta / Tiro Devanagari Hindi (bundled via npm, no CDN).
- **Components:** `apps/web/src/components/ui/index.tsx` (Button, Card, Chip, BottomSheet, Modal, Input, Select, Toggle, SegmentedControl, StatCard, EmptyState, Avatar, Toast, Tabs, NavTabs). Icons: Lucide.
- **Logo:** `components/Logo.tsx` and `apps/web/public/` (`raaha-logo.svg`, `raaha-logo-dark.svg`, `raaha-icon.svg`, `raaha-app-icon.svg`, `raaha-mono.svg`, favicons, app icons, `manifest.webmanifest`).
- **Language:** English / हिन्दी toggle (`lib/i18n.ts`), rupee formatting with Indian grouping (`lib/format.ts`).
- **Maps:** Leaflet with OpenStreetMap tiles toned by CSS to a calm Positron-style palette (CARTO's free basemaps now require an API key; the brief rules keys out).


## Architecture
```mermaid
flowchart LR
  R[Rider app] & D[Driver app] & A[Admin: RAAHA Ops] -->|REST + Socket.IO| S[Express + Socket.IO server]
  S --> DB[(SQLite dev / Postgres)]
  S --> DS[Dispatch: scoring, batch matching, offers]
  S --> P[RAAHA Predict: forecast, planner, guarantee]
  S --> C[Commute scheduler]
  S --> SIM[Simulation engine]
  S -.-> OSM[OSM routing, geocoding, tiles]
```

## Setup and demo
```bash
npm install
npm run db:push && npm run seed
npm run dev        # server :4000, web :5173
npm run demo       # seeds, runs a deterministic simulation, opens rider / driver / admin windows
npm test           # 31 shared + 143 server tests
```
See [DEMO.md](DEMO.md) for the 5-minute script and fallback plan.

## Phase 8: hardening and QA
- **Server:** global and per-route rate limits, helmet, input validation (zod), JSON request logs, `/health` and `/ready` (checks the database), malformed or oversized bodies return 400 or 413 instead of 500.
- **Web:** error boundary, offline banner, skeleton, empty and error states, dark mode, checked for horizontal overflow at 360 px.
- **Tests:** the five scenarios from the plan (full ride, driver decline cascade, rider cancel, guarantee breach credit, reconnect resync) are covered by server integration tests (`dispatch.test.ts`, `phase5-7.test.ts`) that run the real server and sockets; there is no browser-level Playwright suite.
