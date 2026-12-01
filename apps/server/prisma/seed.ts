import { PrismaClient } from "@prisma/client";
import { VEHICLE_TYPES } from "@raaha/shared";

const prisma = new PrismaClient();
// City centre: Bengaluru (MG Road). Change to your demo city.
const CENTER = { lat: 12.9759, lng: 77.6055 };

// Deterministic PRNG so the seed is reproducible.
let s = 42;
const rnd = () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
const jitter = (km: number) => (rnd() - 0.5) * 2 * (km / 111);

async function main() {
  await prisma.auditLog.deleteMany(); await prisma.rating.deleteMany(); await prisma.payment.deleteMany();
  await prisma.rideOffer.deleteMany(); await prisma.ride.deleteMany(); await prisma.zone.deleteMany();
  await prisma.driver.deleteMany(); await prisma.user.deleteMany();

  await prisma.user.create({ data: { role: "admin", name: "Ops Admin", phone: "+919000000000", email: "admin@raaha.test" } });
  for (let i = 1; i <= 5; i++) {
    await prisma.user.create({ data: { role: "passenger", name: `Rider ${i}`, phone: `+9190000001${String(i).padStart(2, "0")}`, walletBalance: 500 } });
  }
  for (let i = 1; i <= 20; i++) {
    const vt = VEHICLE_TYPES[i % VEHICLE_TYPES.length]!;
    await prisma.user.create({
      data: {
        role: "driver", name: `Driver ${i}`, phone: `+9190000002${String(i).padStart(2, "0")}`,
        rating: Math.round((4.2 + rnd() * 0.8) * 10) / 10,
        driver: { create: {
          vehicleType: vt, plate: `KA01AB${String(1000 + i)}`, approved: true, approvalStatus: "approved",
          lat: CENTER.lat + jitter(4), lng: CENTER.lng + jitter(4),
          acceptanceRate: Math.round((0.7 + rnd() * 0.3) * 100) / 100,
          cancelRate: Math.round(rnd() * 0.08 * 100) / 100,
        } },
      },
    });
  }
  console.log("Seeded: admin +919000000000, riders +919000000101..105, drivers +919000000201..220 (OTP shown in login screen / server console)");
}
main().finally(() => prisma.$disconnect());
