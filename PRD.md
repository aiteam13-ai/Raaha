# PRD — "PULSE": Real-Time Ride-Hailing Platform (Web App)

**Hackathon:** AI Proficiency Hackathon · **Problem:** Real-Time Ride-Hailing Platform with live maps, location tracking, fare estimation, trip management, and intelligent driver matching / real-time dispatch.
**Format:** Responsive web app (PWA-ready) with Passenger app, Driver app, and Admin/Ops console.

---

## 1. Vision & One-Liner

> **Pulse is a ride-hailing platform that doesn't just *react* to ride requests. It *predicts* them, positions drivers before demand appears, and guarantees your wait time.**

Uber and Rapido solve "find the nearest driver after you tap Request." Pulse solves "make sure a good driver is already nearby *before* you tap."

## 2. Problem Statement

| Pain | Who feels it | Today's behaviour |
|---|---|---|
| Long, unpredictable pickup waits | Passenger | "Nearest driver" matching ignores where demand is going |
| Drivers idle in dead zones, then rush to surge areas too late | Driver | Surge heatmaps show *where demand was*, not *where it will be* |
| Cancellations after acceptance | Both | Greedy per-request matching picks drivers likely to cancel |
| Unfair income spread | Driver | Same drivers win best rides |
| Opaque pricing / matching | Passenger | No explanation of fare or driver choice |

## 3. Goals & Non-Goals

**Goals (hackathon scope)**
1. Complete Uber/Rapido-parity core loop: request → match → pickup → trip → pay → rate.
2. Intelligent, explainable dispatch (multi-factor scoring + batch optimal assignment).
3. One flagship innovation: **Predictive Pre-Positioning + Wait-Time Guarantee.**
4. A flawless 5-minute live demo using a built-in **Simulation Engine** (fake drivers/riders, no real fleet needed).

**Non-Goals:** real payment gateway (mock wallet/cash/UPI-simulated), KYC/background checks, native mobile apps, real-money payouts.

## 4. Personas

- **Aarav (Passenger, 21, student):** wants cheapest fast ride, bike taxis, hates waiting.
- **Meera (Passenger, 34, commuter):** wants reliability, safety sharing, predictable fares.
- **Ravi (Driver, 40, full-time):** wants steady income, fewer dead kilometres, fair ride distribution.
- **Ops Lead (Admin):** wants live fleet view, demand heatmaps, dispatch health, dispute handling.

## 5. Feature Scope

### 5.1 Core features (must-have, Uber/Rapido parity)

**Auth & profiles**
- Email/phone + OTP (mock OTP in dev), JWT sessions, role = passenger | driver | admin.
- Driver onboarding: vehicle type, plate, document upload (mock verification, admin approval).

**Passenger**
- Live map (Leaflet + OpenStreetMap), current location, pickup/drop search with autocomplete (Nominatim), saved places (Home/Work).
- Vehicle options: **Bike, Auto, Mini, Sedan, XL** with per-option ETA + fare.
- **Fare estimation** before booking (distance, duration, base, surge, tolls/taxes, promo).
- Ride request, live driver tracking on map with smooth marker interpolation, ETA countdown.
- Share trip link, SOS button, call/chat with driver (in-app chat via WebSocket; masked number).
- Ride OTP for pickup verification.
- Cancel with reason (cancellation fee logic), trip history, receipts, ratings & tip.
- Payment methods: cash, wallet (mock), UPI/card (simulated).
- Scheduled rides (book for later).

**Driver**
- Online/offline toggle, live location broadcast (1–3 s), incoming ride offer card with countdown (15 s), accept/decline.
- Navigation to pickup/drop (route polyline + turn list via OSRM), start trip with OTP, end trip, fare summary.
- Earnings dashboard (today/week), trip log, acceptance rate, ratings.
- Heat/demand map with pre-position suggestions (innovation).

**Admin / Ops console**
- Live map of all drivers & trips, KPIs (avg wait, match rate, cancellations, utilisation), driver approvals, fare/surge config, dispute viewer, simulation controls.

**Platform**
- Real-time via WebSockets (Socket.IO), geospatial indexing (Redis GEO or PostGIS), surge pricing by zone, promo codes, notifications (in-app + browser push), audit logging.

### 5.2 Intelligent Dispatch (the stated core challenge)

**Dispatch pipeline**
1. **Candidate generation:** geo-query drivers within expanding radius (1 → 2 → 4 km) that are online, idle (or finishing a trip nearby), and vehicle-compatible.
2. **Real ETA:** road-network ETA via OSRM table API (fallback: haversine × road factor).
3. **Scoring** each (driver, request) pair:

```
score = 0.40·(1 − ETA/ETA_max)        # pickup proximity
      + 0.15·rating_norm              # quality
      + 0.15·acceptance_prob          # predicted from history
      + 0.10·heading_alignment        # moving toward pickup?
      + 0.10·fairness_boost           # longer idle → higher boost
      + 0.10·reposition_bonus         # driver was pre-positioned for this zone
      − 0.20·cancel_risk              # driver's cancel rate
```
4. **Batch matching (2-second window):** collect concurrent requests, solve assignment with the **Hungarian algorithm** to minimise total pickup time across all riders, instead of greedy per-request.
5. **Offer cascade:** offer to top driver with 15 s timeout → next best → widen radius. Auto-escalate to nearby-surge bonus if unmatched after 45 s.
6. **Explainable match:** passenger sees "Matched with Ravi · 3 min away · 4.9★ · why this driver?" (top 2 factors).
7. **Edge cases:** driver goes offline mid-offer, double-accept race (atomic lock), rider cancels during offer, GPS jitter, no drivers available, trip chaining (driver finishing a nearby ride gets queued next).

### 5.3 ⭐ Flagship Innovation: **Predictive Pre-Positioning + Wait-Time Guarantee**

**Idea:** Dispatch normally starts when the rider requests. Pulse runs a **demand forecast per zone (hex grid, 5-min horizon)** and **nudges idle drivers to move toward zones about to spike**, so a driver is already close when the request appears. Because supply is shaped ahead of time, Pulse can *promise* a pickup time.

**Components**
1. **Demand forecaster:** H3/hex grid cells (or 500 m squares). Features: time-of-day, day-of-week, recent request velocity (EWMA of last 5/15 min), neighbouring-cell flow, event/weather flags (mock input). Hackathon model = EWMA + seasonal baseline (explainable, no heavy ML); optional upgrade = small gradient-boosted model trained on simulated history.
2. **Supply-demand gap map:** `gap(zone) = forecast_demand − idle_supply_within_2km`.
3. **Pre-position engine:** assigns idle drivers to under-supplied zones using min-cost flow (move the *least* distance, don't overcrowd). Driver sees a gentle card: *"Move 600 m to Koramangala 5th Block — ~4 rides expected in 8 min, +₹60 bonus if you arrive."* Drivers can accept/ignore.
4. **Wait-Time Guarantee:** at booking, rider sees "**Pickup in ≤ 4 min — guaranteed**." If the actual pickup ETA exceeds the promise by > 2 min, rider auto-gets wallet credit (₹ / %) — judged transparently in the UI. Guarantee shown only when confidence ≥ threshold, which keeps it honest.
5. **Pulse Score (driver fairness):** transparent score combining idle time, acceptance, rating; used for fairness boost so income spreads evenly.
6. **Impact dashboard (demo gold):** A/B toggle in the Admin console: **"Reactive dispatch (baseline)" vs "Pulse predictive dispatch"** running the same simulated demand. Live charts show avg wait time, driver idle km, and cancellation rate. This *proves* the innovation to judges with numbers.

**Success claim to demonstrate:** ≥ 25% lower average pickup ETA and ≥ 20% less driver dead mileage vs. baseline in simulation.

### 5.4 Additional innovation options (pick 1–2 as stretch; ranked by demo impact/effort)

| # | Idea | Why it stands out | Effort |
|---|---|---|---|
| A | **Safety Shield:** auto-detect route deviation, long unexpected stop, or speed anomaly → silent check-in prompt → auto-alert trusted contacts with live link | Strong social-impact story | Medium |
| B | **Explain-My-Fare:** one-tap breakdown showing why this price (distance, time, surge zone & reason, vs. average) | Trust/transparency | Low |
| C | **Corridor Pooling:** match riders whose routes overlap ≥ 70% into a shared ride with split fare | Lower price + CO₂ | High |
| D | **Voice/Natural-language booking:** "Book a bike to Indiranagar metro, leaving in 10 mins" parsed by an LLM into a ride request | Great AI-hackathon fit | Low-Med |
| E | **Carbon Meter:** per-trip CO₂ estimate, "green ride" badge for EV/bike, monthly total | Sustainability | Low |
| F | **Driver Co-pilot (LLM):** end-of-day insights and "best 2 hours to drive tomorrow" suggestions | AI showcase | Low |

**Recommended combo:** Flagship (5.3) + **B (Explain-My-Fare)** + **D (NL booking)**. These three are cheap, visual, and reinforce an "intelligent, transparent" theme.

## 6. User Flows

**Passenger:** Open app → location detected → enter drop → see vehicle cards (ETA, fare, guarantee badge) → Request → "Finding driver…" (animated radar) → Matched (driver card, OTP, live ETA) → driver arrives → trip starts → live route → arrive → pay → rate/tip → receipt.

**Driver:** Go online → (idle) sees pre-position suggestion → receives offer (15 s) → accepts → navigates to pickup → verifies OTP → trip → completes → collects/auto-pays → earnings update → next offer.

**Admin:** Open console → toggle Simulation → set demand profile → watch live map + KPIs → flip Baseline ↔ Pulse → compare.

## 7. System Architecture

```
React (Vite) PWA ── Passenger / Driver / Admin routes
   │  REST + Socket.IO
Node.js (Express/NestJS) API gateway
   ├─ Auth Service (JWT)
   ├─ Ride Service (state machine)
   ├─ Dispatch Service (scoring, Hungarian batch, offers)
   ├─ Forecast Service (zone demand, pre-position engine)
   ├─ Pricing Service (fare, surge, promo)
   ├─ Location Service (ingest, geo index, interpolation)
   ├─ Simulation Engine (virtual drivers/riders)
   └─ Notification Service
Redis (geo index, pub/sub, locks, ephemeral state)  ·  PostgreSQL (+PostGIS)  ·  OSRM (routing/ETA)  ·  Nominatim (geocoding)
```

**Recommended hackathon stack (fast, free):** React + Vite + TypeScript, Tailwind, Leaflet + OSM tiles, Zustand, Node + Express + Socket.IO, PostgreSQL (or SQLite for the demo) + Prisma, in-memory/Redis geo index, public OSRM demo server (fallback haversine), Recharts for dashboards, Vitest/Jest + Playwright.

**Ride state machine:** `REQUESTED → SEARCHING → OFFERED → ACCEPTED → DRIVER_ARRIVING → ARRIVED → IN_PROGRESS → COMPLETED` (+ `CANCELLED_BY_RIDER | CANCELLED_BY_DRIVER | NO_DRIVERS | EXPIRED`). Transitions are validated server-side; every transition emits a socket event and an audit row.

## 8. Data Model (core tables)

`users(id, role, name, phone, email, rating, wallet_balance)` · `drivers(user_id, vehicle_type, plate, status, lat, lng, heading, last_seen, acceptance_rate, cancel_rate, idle_since, pulse_score)` · `rides(id, rider_id, driver_id, pickup_geo, drop_geo, vehicle_type, status, est_fare, final_fare, surge_mult, otp, requested_at, accepted_at, started_at, ended_at, guarantee_eta, guarantee_met)` · `ride_offers(ride_id, driver_id, score, factors_json, sent_at, response, responded_at)` · `zones(id, polygon, surge_mult)` · `zone_demand_log(zone_id, ts, requests, idle_supply)` · `forecasts(zone_id, horizon_ts, predicted_demand, confidence)` · `reposition_suggestions(driver_id, zone_id, bonus, status)` · `payments(ride_id, method, amount, status)` · `ratings(ride_id, from, to, stars, comment)` · `promos`, `sos_events`, `audit_log`.

## 9. API & Realtime Contract (summary)

**REST:** `POST /auth/otp`, `POST /auth/verify`, `GET /fare/estimate`, `POST /rides`, `GET /rides/:id`, `POST /rides/:id/cancel`, `POST /rides/:id/rate`, `GET /rides/history`, `POST /driver/status`, `POST /driver/offers/:id/accept|decline`, `POST /rides/:id/start|end`, `GET /driver/earnings`, `GET /forecast/zones`, `GET /admin/kpis`, `POST /admin/sim/start|stop|config`.

**Socket events:** `driver:location` (driver→server, 1–3 s), `ride:offer`, `ride:matched`, `ride:status`, `driver:position` (server→rider), `reposition:suggest`, `guarantee:breach`, `chat:message`, `sos:raised`, `admin:fleet_tick`.

## 10. Fare Engine

```
fare = max(min_fare, base + per_km·distance + per_min·duration) · surge_mult + booking_fee + taxes − promo
```
Per-vehicle rates (Bike < Auto < Mini < Sedan < XL). Surge = f(demand/supply ratio per zone), capped at 2.5× and smoothed (no flicker). Pulse reduces surge spikes because pre-positioning lowers the gap — report this in the impact dashboard.

## 11. Non-Functional Requirements

| Area | Target |
|---|---|
| Location latency | driver → rider map < 1.5 s end-to-end |
| Match decision | < 2.5 s for 95% of requests (excluding driver response) |
| Scale (demo) | 500 simulated drivers + 200 concurrent riders smoothly |
| Reliability | reconnect with state resync after socket drop; idempotent endpoints |
| Security | JWT, role-based guards, rate limiting, input validation, phone masking, no secrets in client |
| Accessibility | WCAG AA contrast, keyboard nav, large tap targets |
| UX | Mobile-first, dark mode, skeleton loaders, offline banner |

## 12. Success Metrics

- **Avg pickup ETA** (baseline vs Pulse) — target −25%.
- **Driver dead mileage** — target −20%.
- **Match rate within 60 s** ≥ 95% in simulation.
- **Guarantee kept rate** ≥ 90%.
- **Cancellation rate** −15%.
- Demo: full ride loop under 90 seconds, zero crashes.

## 13. Risks & Mitigations

| Risk | Mitigation |
|---|---|
| Public OSRM/Nominatim rate limits | Cache aggressively; haversine fallback; pre-seed demo city data |
| Scope creep | Phase gates (Section 14); innovation phase comes only after core loop is stable |
| Forecast looks "fake" | Seasonal-baseline + EWMA is transparent; show forecast vs actual chart |
| Live demo failure | Simulation Engine + recorded fallback video; seeded deterministic scenario |
| Race conditions in dispatch | Redis locks / DB transactions on offer accept |

## 14. Phased Delivery Plan

| Phase | Name | Deliverable | Exit criteria |
|---|---|---|---|
| 0 | Foundation | Repo, stack, auth, DB schema, design system | Login works for 3 roles |
| 1 | Maps & Location | Live map, geocoding, driver location streaming | Moving marker visible to rider |
| 2 | Fare & Booking | Estimates, vehicle options, ride request | Rider can request a ride |
| 3 | Basic Dispatch & Trip Lifecycle | Nearest-driver offer/accept, full state machine, OTP | End-to-end ride completes |
| 4 | Intelligent Dispatch | Scoring, OSRM ETA, Hungarian batch, cascade, explainability | Beats nearest-driver in tests |
| 5 | Payments, Ratings, History, Safety | Wallet/cash, receipts, SOS, share trip, chat | Post-trip loop complete |
| 6 | Simulation Engine & Admin Console | Virtual fleet, KPIs, live ops map | 500 drivers run smoothly |
| 7 | ⭐ Innovation: Pulse Predictive Engine | Forecast, pre-position, guarantee, A/B dashboard | Measurable improvement shown |
| 8 | Polish, Testing & Demo | UX polish, E2E tests, pitch assets | Rehearsed 5-min demo |

---

## 15. PROMPT LIBRARY

> **How to use:** Run Prompt 15.1 first in a fresh AI coding session (Claude Code recommended). Then run each phase prompt **in order**, starting a new message per phase, and only move on when the phase's exit criteria pass. Paste the *Master Context* (15.2) at the start of every new session so the AI never loses the plan.

### 15.1 PROMPT — "Divide the app into phases"

```
You are a principal engineer and technical program manager.

I am building "Pulse", a real-time ride-hailing web app (passenger app, driver app,
admin console) for a 48-hour hackathon. The attached PRD (PRD.md) is the source of truth.
Core challenge: intelligent driver matching and real-time dispatch. Flagship innovation:
predictive pre-positioning of drivers plus a wait-time guarantee.

TASK: Divide the entire app into build phases.

Rules:
1. Produce 8–10 phases, ordered so that every phase ends with something RUNNABLE and demoable.
2. Phase 0 must be foundation only. The innovation phase must come AFTER the core ride loop
   works end to end.
3. For each phase output:
   - Goal (1 sentence)
   - Features included (bullets)
   - Files/modules to create or change
   - Data models/API endpoints/socket events touched
   - Dependencies on earlier phases
   - Exit criteria (3–6 testable checks)
   - Estimated time (hours) and risk level (L/M/H)
   - What can be cut if time runs out
4. Identify the critical path and the 3 biggest technical risks, with mitigations.
5. Add a "Minimum Viable Demo" cut line: the earliest phase after which we could demo.
6. Output as a markdown table summary first, then detail per phase.
Do not write code yet. Ask me at most 3 clarifying questions only if truly blocking;
otherwise state your assumptions explicitly and proceed.
```

### 15.2 PROMPT — Master Context (paste at the start of every session)

```
PROJECT: Pulse — real-time ride-hailing web app (Passenger, Driver, Admin).
STACK: React + Vite + TypeScript + Tailwind + Zustand; Leaflet + OpenStreetMap;
Node.js + Express + Socket.IO; PostgreSQL via Prisma (SQLite acceptable for dev);
Redis or in-memory geo index; OSRM for routing with haversine fallback; Nominatim for geocoding.
REPO LAYOUT: /apps/web, /apps/server, /packages/shared (types, constants, zod schemas).
RULES:
- Follow PRD.md exactly; do not invent scope. Ask before deviating.
- TypeScript strict. Validate all inputs with zod. Server is source of truth for ride state.
- All ride state changes go through one state-machine module; emit socket events + audit rows.
- Small, composable modules; every module has tests for its core logic.
- After each task: run lint, typecheck, tests, and tell me how to verify manually.
- Never hard-code secrets; use .env and provide .env.example.
- If something is ambiguous, state your assumption in one line and continue.
CURRENT PHASE: <paste phase name here>
```

### 15.3 PROMPT — Phase 0: Foundation

```
Using the Master Context, implement PHASE 0 (Foundation).
1. Scaffold a monorepo (pnpm workspaces): apps/web (Vite React TS Tailwind), apps/server
   (Express TS), packages/shared.
2. Prisma schema for: User, Driver, Ride, RideOffer, Zone, Payment, Rating, AuditLog (per PRD §8).
   Add migrations and a seed script (1 admin, 5 riders, 20 drivers around a real city center).
3. Auth: phone/email + mock OTP (log OTP to console), JWT access tokens, role guards
   (passenger|driver|admin), rate limiting.
4. Frontend shell: React Router with /passenger, /driver, /admin, login screen, role-based redirect,
   design tokens, dark mode, reusable Button/Card/Sheet/Toast components, mobile-first layout.
5. Socket.IO server + authenticated client connection with auto-reconnect.
6. Docker-compose for Postgres (+Redis), scripts: dev, build, test, seed, lint.
Deliver: working login for all 3 roles, a README with run steps. Then list exit-criteria
checks and confirm each passes.
```

### 15.4 PROMPT — Phase 1: Maps & Location

```
Implement PHASE 1 (Maps & Location).
1. Passenger map screen with Leaflet + OSM: current location (Geolocation API with graceful
   fallback), recenter button, smooth pan/zoom.
2. Pickup/drop search with debounced Nominatim autocomplete (cached, rate-limited),
   draggable pins, saved places (Home/Work).
3. Route preview: OSRM route polyline + distance + duration; haversine fallback when OSRM fails.
4. Driver app: online/offline toggle; when online, stream location via socket 'driver:location'
   every 2s (throttled, includes heading + speed). Add a "simulate movement along route" dev tool.
5. Server Location Service: ingest, validate, store in geo index (Redis GEO or in-memory R-tree),
   expose nearbyDrivers(lat,lng,radius,vehicleType).
6. Passenger map shows nearby available drivers as car/bike icons with smooth interpolated
   movement (no teleporting).
Exit criteria: two browser windows — driver moves, rider sees it move smoothly in <1.5s.
Include unit tests for geo utils.
```

### 15.5 PROMPT — Phase 2: Fare & Booking

```
Implement PHASE 2 (Fare estimation & booking).
1. Pricing Service per PRD §10: base + per_km + per_min, min fare, booking fee, taxes, promo codes,
   surge multiplier read from zones table (stub = 1.0 for now). Config per vehicle type
   (Bike, Auto, Mini, Sedan, XL). Fully unit-tested with edge cases.
2. GET /fare/estimate returns, for every vehicle type: fare, fare range, distance, duration,
   pickup ETA (from nearby drivers), and an 'explain' breakdown array.
3. Passenger booking UI: bottom sheet with vehicle cards (price, ETA, capacity), payment-method
   selector, promo field, "Explain my fare" modal, Request button.
4. POST /rides creates a ride in REQUESTED→SEARCHING with idempotency key; rider sees a
   "Finding your driver" radar screen; cancel works.
5. Scheduled rides: store scheduledAt, job triggers search 10 min earlier.
Exit criteria: estimate is accurate vs manual calc; ride is created and visible in DB and admin list.
```

### 15.6 PROMPT — Phase 3: Basic Dispatch & Trip Lifecycle

```
Implement PHASE 3 (Basic dispatch + full trip lifecycle).
1. Ride state machine module with strict, tested transitions (PRD §7) and audit logging.
2. Basic dispatch v1: nearest-available compatible driver; send 'ride:offer' with 15s timeout;
   next driver on decline/timeout; atomic accept using a lock/transaction to prevent double
   assignment.
3. Driver UI: offer card with countdown ring, accept/decline, pickup navigation with route line,
   'Arrived' button, start trip via rider OTP, live trip route, 'End trip' with fare summary.
4. Passenger UI: matched card (driver, vehicle, plate, rating, OTP, ETA countdown), live tracking
   of driver to pickup then to drop, status banners per state.
5. Handle: cancellation by either party (fee rules), driver offline mid-trip, socket reconnect
   with full state resync, no-drivers-available timeout.
Exit criteria: scripted E2E test (Playwright) completes a full ride between two browser contexts.
```

### 15.7 PROMPT — Phase 4: Intelligent Dispatch (CORE CHALLENGE)

```
Implement PHASE 4 (Intelligent dispatch). This is the heart of the project; be rigorous.
1. Create /apps/server/src/dispatch with pure, well-tested modules:
   - candidates.ts: expanding-radius candidate generation (1→2→4 km), filter by status,
     vehicle type, not-recently-declined.
   - eta.ts: batched OSRM table ETA with LRU cache and haversine*1.35 fallback.
   - scoring.ts: weighted score from PRD §5.2 (ETA, rating, acceptance prob, heading alignment,
     fairness/idle boost, reposition bonus, cancel-risk penalty). Weights come from config.
     Return the factor breakdown for explainability.
   - batch.ts: collect requests in a 2s window and solve assignment with the Hungarian algorithm
     minimizing total cost; fall back to greedy if >N requests.
   - offers.ts: offer cascade with timeouts, widening radius, bonus escalation after 45s, and
     idempotent accept/decline handling.
2. Persist every offer with score + factors_json in ride_offers.
3. Passenger UI "Why this driver?" popover showing the top 2 factors in plain language.
4. Write a benchmark script comparing nearest-driver vs intelligent dispatch on 1,000 simulated
   requests (avg pickup ETA, p95 ETA, unmatched %, driver idle time variance). Print a table.
5. Unit tests: scoring monotonicity, Hungarian correctness vs brute force on small inputs,
   race conditions, timeout cascade (fake timers).
Exit criteria: benchmark shows improvement over v1; all tests green.
```

### 15.8 PROMPT — Phase 5: Payments, Ratings, History & Safety

```
Implement PHASE 5.
1. Payments: cash, wallet (mock top-up), simulated UPI/card; ledger table; final fare computed from
   actual distance/time; driver earnings credited minus platform fee; receipts (HTML + PDF download).
2. Ratings & tips: 1–5 stars both directions, tags, comments; update rolling averages.
3. Trip history for rider and driver with filters and detail view with route replay.
4. Safety: SOS button (creates sos_event, notifies admin console in real time), 'Share trip' public
   read-only live link with expiry, trusted contacts, in-ride masked chat via socket.
5. Notifications: in-app toasts + browser Notification API for offer, matched, arrived, completed.
Exit criteria: complete post-trip loop works, SOS appears on admin screen within 1s.
```

### 15.9 PROMPT — Phase 6: Simulation Engine & Admin Console

```
Implement PHASE 6.
1. Simulation Engine (server module, toggled by admin): spawns N virtual drivers that follow real
   OSRM routes with realistic speeds, accept/decline/cancel with configurable probabilities, and
   M virtual riders generating requests from a configurable demand profile (hotspots by
   time-of-day: office, station, mall, nightlife). Seedable RNG for deterministic demos. Speed
   multiplier (1x/5x/20x).
2. Admin console: live fleet map (clustered markers, status colors), KPI cards (avg wait, match
   rate, cancellations, utilisation, active trips), driver approval queue, surge/fare config,
   SOS & dispute list, simulation controls (start/stop/reset/seed/speed).
3. Performance: 500 drivers at 1 location tick/2s with batched socket broadcasts to admin
   (viewport-filtered). Provide a perf report.
Exit criteria: 500 simulated drivers + 200 riders run 10 min without lag or memory growth.
```

### 15.10 PROMPT — Phase 7: ⭐ Innovation — Pulse Predictive Engine

```
Implement PHASE 7: Predictive Pre-Positioning + Wait-Time Guarantee (PRD §5.3).
1. Zone grid: hex or 500m grid over the city; table zones + zone_demand_log; log requests and idle
   supply per zone every minute.
2. Forecast Service: seasonal baseline (hour-of-week average) + EWMA of recent velocity +
   neighbour-cell flow; output predicted demand and confidence for the next 5/10/15 min.
   Seed history using the simulation engine's demand profile. Pure functions + tests.
   Expose GET /forecast/zones and a heatmap overlay in the admin map (forecast vs actual chart).
3. Pre-position engine: compute gap = forecast − idle supply; assign idle drivers to under-supplied
   zones with min-cost flow minimizing total movement and avoiding over-crowding. Emit
   'reposition:suggest' with zone, distance, expected rides, bonus. Driver UI card (accept/ignore);
   track compliance and award the bonus on arrival. Feed reposition_bonus into the dispatch score.
4. Wait-Time Guarantee: at estimate time compute promised ETA with a confidence interval; show the
   'Guaranteed pickup' badge only when confidence ≥ threshold. On breach (>2 min over), auto-credit
   rider wallet and emit 'guarantee:breach'; log guarantee_met.
5. Driver Pulse Score and fairness boost visible to the driver.
6. A/B Impact Dashboard in admin: run baseline (reactive) vs Pulse (predictive) on the SAME seeded
   demand, side by side or sequentially, with live charts for avg pickup ETA, driver dead mileage,
   cancellation rate, guarantee kept rate. One-click "Run comparison" producing a summary card.
Exit criteria: dashboard shows ≥25% ETA improvement and ≥20% less dead mileage on the seeded
scenario; if not, tune weights and document the tuning.
```

### 15.11 PROMPT — Phase 7b: Stretch innovations (optional)

```
Implement the following stretch features only if Phase 7 passed and time remains.
(B) Explain-My-Fare: expand the fare 'explain' array into a clear modal with per-component amounts,
    surge reason ("high demand near Station, 6 min ago") and comparison to the 7-day average.
(D) Natural-language booking: text/voice (Web Speech API) input such as "Book a bike to Indiranagar
    metro in 10 minutes"; send to an LLM endpoint that returns strict JSON {pickup, drop,
    vehicleType, scheduledAt}; validate with zod; show a confirmation card before booking.
(A) Safety Shield: detect route deviation >300m, unexpected stop >3 min, or speed anomaly; show a
    rider check-in prompt; if unanswered in 30s alert trusted contacts and admin.
Each feature must be behind a feature flag with tests.
```

### 15.12 PROMPT — Phase 8: Polish, Testing & Demo

```
Implement PHASE 8.
1. UX polish: animations (radar search, marker easing, bottom-sheet snap points), skeletons, empty and
   error states, offline banner, dark mode QA, responsive QA at 360/768/1280, accessibility audit.
2. Testing: unit coverage for pricing, state machine, scoring, forecast; integration tests for dispatch
   cascade; Playwright E2E for (a) full ride, (b) driver decline cascade, (c) rider cancel,
   (d) guarantee breach credit, (e) reconnect resync. Fix every failure.
3. Hardening: rate limits, input validation sweep, error boundary, structured logging, health checks.
4. Demo assets: one-command 'pnpm demo' that seeds data, starts the simulation with a deterministic
   scenario, and opens 3 windows (rider, driver, admin). Provide a 5-minute demo script with exact
   click paths and the timing of the 'wow' moments, a fallback plan if the network fails, and a
   README with architecture diagram, screenshots and setup.
```

### 15.13 PROMPT — Debugging / Code Review (reusable)

```
Act as a senior reviewer. Here is the failing behavior: <describe>. Expected: <describe>.
Logs/errors: <paste>. Relevant files: <list>.
1) State 3 ranked hypotheses with evidence for each. 2) Write a minimal failing test that reproduces
it. 3) Fix the root cause (not the symptom). 4) Run all tests and report. 5) Note any related
race conditions or edge cases you noticed.
```

### 15.14 PROMPT — Pitch & Presentation

```
You are a hackathon pitch coach. Using PRD.md and the final benchmark numbers, write:
1. A 90-second pitch (problem → insight → solution → proof numbers → ask).
2. A 6-slide outline (Problem, Insight, Product, Intelligent Dispatch, Predictive Innovation with the
   A/B result, Roadmap/Impact).
3. A 5-minute live-demo script with timing, what to say at each click, and the 3 moments that wow.
4. 10 tough judge questions (scalability, privacy, fairness, ML validity, monetization, cold start)
   with crisp answers.
Keep the language plain, confident, and number-driven.
```

---

## 16. Demo Script Outline (5 minutes)

1. **0:00** Problem in one line: "Every app reacts. Pulse predicts."
2. **0:30** Passenger books a ride; show fare breakdown + **Guaranteed 4-min pickup**.
3. **1:15** Driver accepts; live tracking; "Why this driver?" popover.
4. **2:00** Admin: 500 simulated drivers; demand heatmap forecast ahead of reality.
5. **2:45** Drivers receive pre-position nudges and move before the spike.
6. **3:30** **A/B dashboard**: Baseline vs Pulse — show the −25% wait and −20% dead mileage.
7. **4:15** Trigger a guarantee breach → instant wallet credit.
8. **4:45** Close: roadmap (pooling, EV fleets) and impact.

## 17. Open Questions

- Target demo city (affects seeded hotspots)?
- Mock vs real LLM key for NL booking?
- Public OSRM vs self-hosted for demo reliability?
