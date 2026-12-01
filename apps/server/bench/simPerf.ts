/**
 * Headless performance run: N simulated drivers + M riders through the REAL services for several minutes,
 * with an admin socket watching the whole city (so batched fleet broadcasts are part of the load).
 *
 *   npm run perf -w @raaha/server -- --minutes 10 --drivers 500 --riders 200 --speed 5
 *
 * Uses an isolated database (prisma/perf.db). Exits non-zero if the report fails.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { writeFileSync, mkdirSync } from "node:fs";
import { io as ioc } from "socket.io-client";
import { signToken } from "../src/auth";
import { prisma, tuneSqlite } from "../src/db";
import { DispatchService } from "../src/dispatch";
import { FleetHub } from "../src/fleet";
import { LocationService } from "../src/location";
import { PaymentService } from "../src/payments";
import { PerfMonitor } from "../src/perf";
import { RideService } from "../src/rides";
import { SimEngine } from "../src/sim/engine";
import { createSocketServer, attachSockets } from "../src/socket";
import { SafetyService } from "../src/safety";

const arg = (k: string, d: number) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? Number(process.argv[i + 1]) : d; };
const MINUTES = arg("minutes", 10), DRIVERS = arg("drivers", 500), RIDERS = arg("riders", 200), SPEED = arg("speed", 5), RPM = arg("rpm", 15);

async function main() {
  await tuneSqlite();
  const http = createServer();
  const io = createSocketServer(http);
  const loc = new LocationService(io); loc.startSweeper();
  const rides = new RideService(io, loc); const payments = new PaymentService(); rides.payments = payments;
  const dispatch = new DispatchService(rides, loc, io); dispatch.start();
  const hub = new FleetHub(io, loc, (id) => dispatch.driverState(id)); hub.start();
  const perf = new PerfMonitor(() => ({ drivers: loc.index.size, activeRides: dispatch.searchingCount() }));
  const sim = new SimEngine({ loc, rides, dispatch, perf });
  attachSockets(io, loc, new SafetyService(io, loc), hub);
  await new Promise<void>((r) => http.listen(0, r));
  const url = `http://localhost:${(http.address() as AddressInfo).port}`;

  // An admin watching the whole city: one batched snapshot per second, clustered.
  const admin = await prisma.user.create({ data: { role: "admin", name: "Perf Admin", phone: "+919999999999" } });
  const sock = ioc(url, { auth: { token: signToken(admin) }, transports: ["websocket"] });
  let msgs = 0, bytes = 0;
  sock.on("fleet:batch", (b) => { msgs++; bytes += JSON.stringify(b).length; });
  await new Promise<void>((r) => sock.on("connect", () => r()));
  sock.emit("viewport:set", { minLat: 12.7, maxLat: 13.3, minLng: 77.3, maxLng: 77.9, zoom: 11 });

  console.log(`Perf run: ${DRIVERS} drivers, ${RIDERS} riders, ${SPEED}× speed, ${RPM} req/min (virtual), ${MINUTES} min real time`);
  const t0 = Date.now();
  await sim.start({ drivers: DRIVERS, riders: RIDERS, speed: SPEED, requestsPerMin: RPM, seed: 42, routing: "fast", startHour: 8 });
  console.log(`started in ${((Date.now() - t0) / 1000).toFixed(1)} s (entities created, drivers online)\n`);
  console.log("  min | tick ms last/p95 | heapMB  rssMB | loop p99 | online busy | active req done canc nodrv err | fleet msg/s KB/s");

  let lastMsgs = 0, lastBytes = 0;
  const line = () => {
    const s = sim.status(), p = perf.samples[perf.samples.length - 1];
    const el = ((Date.now() - t0) / 60_000).toFixed(1).padStart(4);
    const busy = s.drivers.pickup + s.drivers.trip + s.drivers.offered;
    const dm = msgs - lastMsgs, db = bytes - lastBytes; lastMsgs = msgs; lastBytes = bytes;
    console.log(`${el} | ${String(s.tick.lastMs).padStart(4)} / ${String(s.tick.p95).padStart(4)}     | ${String(p?.heapMb ?? 0).padStart(6)} ${String(p?.rssMb ?? 0).padStart(6)} | ${String(p?.loopP99Ms ?? 0).padStart(6)}ms | ${String(loc.index.size).padStart(6)} ${String(busy).padStart(4)} | ${String(s.riders.active).padStart(5)} ${String(s.counters.requested).padStart(3)} ${String(s.counters.completed).padStart(4)} ${String(s.counters.cancelled).padStart(4)} ${String(s.counters.noDrivers).padStart(5)} ${String(s.counters.errors).padStart(3)} | ${(dm / 30).toFixed(1).padStart(6)} ${(db / 30 / 1024).toFixed(1).padStart(6)}`);
  };
  const ticker = setInterval(line, 30_000);
  await new Promise((r) => setTimeout(r, MINUTES * 60_000));
  clearInterval(ticker); line();

  const report = perf.report(sim.tickMs, 60);
  const s = sim.status();
  const db = await Promise.all([prisma.ride.count(), prisma.auditLog.count(), prisma.ledgerEntry.count()]);
  console.log("\n=== Report ===");
  console.log(`duration            ${report.seconds} s  (virtual ${s.virtualElapsedMin} min)`);
  console.log(`tick time           p50 ${report.tickP50.toFixed(1)} ms · p95 ${report.tickP95.toFixed(1)} ms · max ${report.tickMax.toFixed(1)} ms   (budget ${sim.tickMs} ms)`);
  console.log(`event-loop lag p99  worst ${report.loopP99Max} ms`);
  console.log(`heap                ${report.heapStartMb} → ${report.heapEndMb} MB · slope ${report.heapSlopeMbPerMin} MB/min (after 60 s warm-up)`);
  console.log(`rides               requested ${s.counters.requested} · completed ${s.counters.completed} · cancelled ${s.counters.cancelled} · no drivers ${s.counters.noDrivers} · errors ${s.counters.errors}`);
  console.log(`database            ${db[0]} rides · ${db[1]} audit rows · ${db[2]} ledger rows`);
  console.log(`admin fleet feed    ${(msgs / (report.seconds || 1)).toFixed(2)} msg/s · ${(bytes / (report.seconds || 1) / 1024).toFixed(1)} KB/s (clustered, whole city)`);
  console.log(`VERDICT             ${report.pass && s.counters.errors === 0 ? "PASS" : "FAIL"}${report.notes.length ? " — " + report.notes.join("; ") : ""}`);
  mkdirSync("bench/results", { recursive: true });
  writeFileSync("bench/results/last-perf.json", JSON.stringify({ args: { MINUTES, DRIVERS, RIDERS, SPEED, RPM }, report: { ...report, samples: report.samples.length }, counters: s.counters, db, fleetFeed: { msgs, bytes } }, null, 2));

  sock.close(); await sim.stop(); hub.stop(); dispatch.stop();
  process.exit(report.pass && s.counters.errors === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(2); });
