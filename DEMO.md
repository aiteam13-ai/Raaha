# RAAHA: 5-minute demo script

**Setup (once):** `npm install`, then `npm run demo`. It seeds the database, starts the server and web app, starts a deterministic simulation (seed 42, 120 drivers, 60 riders) and opens three browser windows on the login page. Put them side by side.
Sign in with **Demo accounts (dev only)** on each: window 1 **Rider**, window 2 **Driver**, window 3 **Admin**.

| Time | Click path | Say |
|---|---|---|
| 0:00 | Admin → **Live** | "This is RAAHA Ops: 120 drivers moving live, KPIs updating every second. Only the drivers in view are streamed, so it scales." |
| 0:45 | Admin → switch on **Predictive pre-positioning** and **Wait-time guarantee**; toggle **Demand heatmap** | **Wow 1:** "RAAHA Predict forecasts demand and moves idle drivers *before* riders ask. Red is forecast shortfall." |
| 1:30 | Driver window → open *Location source & score* → **Simulate** → toggle **online** | "Real driver app. A pre-position tip with a bonus appears when a zone is about to get busy." |
| 2:00 | Rider → type a drop, pick pickup → note the **Guaranteed pickup** badge → **Book Auto** | **Wow 2:** "We promise a pickup time, and credit the wallet if we're more than 2 minutes late." |
| 2:30 | Driver → **Accept** → **I've arrived** → enter the rider's OTP → **Start** → **End** | "OTP-protected trip, live tracking, chat, share-trip and SOS." Show *Why this driver?* on the rider side. |
| 3:30 | Rider → rating sheet (stars, tip) → **Trips** → **Book again** | "Receipts, rebooking, ratings." |
| 4:00 | Rider → **Commute Pass** → pick home and office on the map → **Pay** | **Wow 3:** "A pass books every ride for you at a fixed fare, 10% off. Drivers are paid the full fare; RAAHA absorbs the discount." |
| 4:30 | Admin → **Commute Pass** and **Predict impact** | "Pass revenue vs pay-per-ride, the guarantee log, and the A/B result for RAAHA Predict vs surge-chasing." |

## Fallback if the network fails
- **Map tiles blank:** rides still work; say "tiles load from OpenStreetMap" and continue.
- **Address search fails:** drag the pins on the map or use **Book again** from Trips.
- **No internet at all:** the app runs fully on localhost; the simulation and routing fall back to estimated roads ("Fast" routing).
- **Anything stuck:** Ctrl+C, then `npm run demo` again (it reseeds).
