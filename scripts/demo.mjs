// One command demo: npm run demo
// Seeds the database, starts server + web, starts a deterministic simulation, opens rider / driver / admin windows.
import { spawn, spawnSync } from "node:child_process";
const sh = (cmd, args, opts = {}) => spawn(cmd, args, { stdio: "inherit", ...opts });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(url, tries = 60) { for (let i = 0; i < tries; i++) { try { if ((await fetch(url)).ok) return; } catch { /* not up yet */ } await wait(1000); } throw new Error(`${url} did not start`); }

console.log("RAAHA demo: seeding…");
spawnSync("npm", ["run", "seed"], { stdio: "inherit" });
const server = sh("npm", ["run", "start", "-w", "@raaha/server"]);
const web = sh("npm", ["run", "dev", "-w", "@raaha/web"]);
const stop = () => { server.kill(); web.kill(); process.exit(0); };
process.on("SIGINT", stop); process.on("SIGTERM", stop);

await until("http://localhost:4000/health"); await until("http://localhost:5173");
const post = async (path, body, token) => (await fetch(`http://localhost:4000${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body ?? {}) })).json();
const { devOtp } = await post("/auth/otp", { identifier: "+919000000000" });
const { token } = await post("/auth/verify", { identifier: "+919000000000", otp: devOtp });
await post("/admin/sim/start", { drivers: 120, riders: 60, speed: 5, seed: 42, requestsPerMin: 10, startHour: 8 }, token);
console.log("Simulation running (seed 42). Opening rider, driver and admin windows. Ctrl+C to stop.\n  Rider +919000000101 · Driver +919000000201 · Admin +919000000000 (use Demo accounts on the login page)");
const open = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
for (const p of ["/login", "/login", "/login"]) { spawnSync(open, [`http://localhost:5173${p}`]); await wait(600); }
