# RAAHA pitch: 4 minutes + 3 minutes Q&A

Format: the website is the presentation (no deck). Cover: **Topic, Solution, Execution, Outcome.**
Judging: Frontend 5, UI/UX 5, Understanding 5, Authentication & Security 5.

## Before you go on stage (checklist)
- [ ] `npm run demo` running; three windows open (Rider, Driver, Admin) on the login page, each ready to sign in via **Demo accounts**.
- [ ] Loom (2-3 min) open in another tab, ready to play.
- [ ] Browser zoom so text is readable from a distance; dark mode OFF (light is the default look).
- [ ] Admin window already on **Live** with the simulation running.
- [ ] Know your fallback: map tiles blank or address search slow → drag the pins or use **Book again**; anything stuck → play the Loom.
- [ ] Be ready for the login demo: the OTP is mocked, so a "Dev OTP auto-filled" toast appears. Say so before a judge asks (see Security below).

## 4-minute pitch (spoken script, ~600 words)

**0:00 Topic (30 s)**
"Every ride app today is reactive: you tap Request, *then* the system hunts for a driver. In Indian cities that means long waits, cancelled rides and drivers burning fuel driving empty. This is RAAHA, meaning *path*. Our tagline is: **Every path, sorted.** It's a full rider and driver app with live maps, and one idea that sets it apart: it positions drivers *before* riders ask."

**0:30 Solution (60 s). Show the Admin window, Live page.**
"This is RAAHA Ops, our admin view. 120 simulated drivers moving live. Three ideas:
1. **Smart matching**: not just 'nearest driver'. We score every driver on pickup time, rating, acceptance, heading and fairness, and match all waiting riders together with the Hungarian algorithm. Riders can tap *Why this driver?*
2. **RAAHA Predict**: a demand forecast moves idle drivers toward zones about to get busy. *(Switch on Predictive pre-positioning, show the heatmap.)* Drivers get a bonus for going, so it's voluntary and fair.
3. **Commute Pass**: a daily ride that books itself at a fixed fare, 10% off, with a guaranteed driver."

**1:30 Execution (90 s). Walk the rider flow live.**
- Rider window: sign in (OTP), pick pickup and drop, show the **Guaranteed pickup** badge and the four ride types with **Auto first**. Pay with Cash/UPI/Card/Wallet. **Book Auto.**
- Driver window: offer pops up with the countdown ring → **Accept** → **I've arrived** → rider's OTP → **Start** → **End.**
- Rider: rating and tip sheet, then **Trips → Book again.**
- Quickly: **Commute Pass → pick home and office on the map → Pay.** "Every ride is booked for you; if no driver is found 5 minutes before pickup we escalate and notify."
- "Built with AI: I used Claude Code to plan from a PRD, then build in 8 phases, each with tests."

**3:00 Outcome (60 s)**
"What we measured, honestly. In a seeded simulation of 500 drivers, RAAHA Predict cut **empty driving by 38%** and **cancellations by 11%** versus drivers chasing the surge map, and kept **97.6% of pickup promises**. Against drivers who just wait in place it cut pickup time **27%**, though it drives more empty kilometres. The trade-off is documented in the README. The app has **174 automated tests** (31 shared, 143 server), a 10-minute load test with 500 drivers and 200 riders that passed, and it works in English and Hindi, light and dark."

**3:50 Close (10 s)**
"RAAHA: every path, sorted. Thank you."

> Timing tip: if you run long, cut the Commute Pass click-through to one sentence. Keep matching, Predict and one complete ride.

## What to say for each judging criterion (use in the pitch or Q&A)

**Frontend (5)**: Everything shown is live, not mocked screens. Forms validate (phone number, OTP boxes, pass builder); the booking price comes from the server. Error boundary and offline banner exist, so it degrades gracefully.

**UI/UX (5)**: One design system (tokens, one icon set, one component kit), phone-sized rider and driver apps with bottom navigation, a top-tab admin, skeleton loaders, empty states, English/Hindi, light/dark. Checked for overflow at 360 px.

**Understanding (5)**: See the "how it works" answers below.

**Authentication & Security (5)**: be precise:
- **Sign up / log in / log out:** new number → OTP → create account (rider or driver); log out is in Settings (gear icon).
- **No passwords exist to leak:** login is one-time-code based. Codes are single-use and expire, with rate limits on login (30/min per IP).
- **Sessions:** signed JWT; the secret is an environment variable and the server refuses to start without it. `.env` is git-ignored.
- **API keys:** the app uses no paid APIs and no API keys; maps and geocoding are OpenStreetMap (free), and the server proxies geocoding with caching and a rate limit.
- **Other protections:** role checks on every route (rider, driver, admin), zod validation on every input, security headers (helmet), global rate limit, 100 KB body limit, drivers need admin approval, masked chat (no phone numbers shared), SOS and share links are unguessable tokens that expire.
- **Be honest:** "The OTP is simulated for the demo; in production we'd plug an SMS provider into the same step. That's why the code is auto-filled here."

## Q&A prep (3 minutes). Likely questions and crisp answers

1. **How did you build this with AI?** "I wrote a PRD with the problem, innovation and phased prompts, then built phase by phase with Claude Code: foundation, maps, fares, dispatch, payments, admin, prediction, polish. Each phase had tests and I reviewed the results and fixed failures before moving on."
2. **How does matching work?** "Candidates within an expanding radius, a weighted score (pickup time .40, rating .15, acceptance .15, heading .10, fairness .10, reposition .10, minus cancel risk), then riders collected for 2 seconds and matched globally with the Hungarian algorithm. Offers are claimed atomically so accept, decline and timeout can't race."
3. **How does RAAHA Predict work, and is it real ML?** "A demand-forecast model learns requests per zone and time, a planner finds zones where forecast demand exceeds idle drivers and suggests nearby idle drivers move, with a bonus. It's a statistical forecast, not deep learning; we validated it on held-out simulation seeds."
4. **Your own results show it drives more empty km than waiting. Why?** "Correct, and we report it. Against the realistic baseline (drivers chase the surge map) it cuts dead mileage 38%. Against 'wait in place' it trades some empty km for 27% faster pickups. Real fleets sit between the two."
5. **How does it scale?** "Only drivers in each map's viewport are streamed, batched once per second, with clusters when zoomed out. A 10-minute test with 500 drivers and 200 riders passed: tick time about 4 ms against a 2-second budget."
6. **Is it fair to drivers?** "There's a fairness boost for drivers who've waited longest; following tips is optional; Commute Pass drivers get the full normal fare and RAAHA absorbs the discount."
7. **How are payments handled?** "Cash, UPI, card and wallet. UPI and card are simulated (no real money). Settlement is recorded in a ledger that's idempotent, so a retry can't double-charge."
8. **Privacy?** "Phone numbers are masked in chat; share links expire; location is shared only while online; no third-party analytics."
9. **Monetization?** "20% platform fee per ride, Commute Pass subscriptions, and driver positioning bonuses funded by higher completion."
10. **Cold start?** "In a new city the forecast has little history, so confidence is low and the planner and guarantee stay quiet; they switch on as data arrives."
11. **What would you do next?** "Real SMS login, real payment gateway, deploy the backend with a hosted Postgres, driver document verification."
12. **What doesn't work yet?** "The OTP and payments are simulated, there's no browser-level end-to-end suite (integration tests cover the core flows), and it currently runs locally rather than deployed." Honesty scores well on *Understanding*.

## Loom video script (2 to 3 minutes)
1. (0:00) Login screen: "RAAHA, every path, sorted." Sign in as Rider.
2. (0:15) Book an Auto: show Guaranteed badge, payment methods, fare explainer.
3. (0:45) Driver window: accept, arrive, OTP, start, end.
4. (1:30) Rider rates; Trips; Wallet and trusted contacts.
5. (1:50) Commute Pass: build and buy.
6. (2:15) Admin: Live map, RAAHA Predict switch, heatmap, Predict impact results.
7. (2:45) Close: "174 tests, load tested, English and Hindi."
Record at 1080p, with the demo running from `npm run demo` so the data is the same as the live pitch.
