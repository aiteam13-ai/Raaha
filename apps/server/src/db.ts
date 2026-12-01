import "dotenv/config";
import { PrismaClient } from "@prisma/client";

/**
 * SQLite allows ONE writer. With a pool of connections, concurrent writers (dispatch, settlement,
 * simulated drivers) fight for the lock and time out under load. A single connection makes Prisma queue
 * queries instead, which is both faster and free of "database is locked" failures. Postgres is unaffected.
 */
function datasourceUrl(): string | undefined {
  const raw = process.env.DATABASE_URL;
  if (!raw || !raw.startsWith("file:") || raw.includes("connection_limit")) return raw;
  return `${raw}${raw.includes("?") ? "&" : "?"}connection_limit=1&socket_timeout=30`;
}
const url = datasourceUrl();
/** Interactive transactions hold the only connection, so they get room to queue under load (default is 2 s / 5 s). */
export const prisma = new PrismaClient({ ...(url ? { datasourceUrl: url } : {}), transactionOptions: { maxWait: 20_000, timeout: 20_000 } });

/** SQLite tuning for write-heavy workloads: WAL lets readers overlap the writer. */
export async function tuneSqlite() {
  try {
    await prisma.$queryRawUnsafe("PRAGMA journal_mode = WAL");
    await prisma.$executeRawUnsafe("PRAGMA synchronous = NORMAL");
    await prisma.$executeRawUnsafe("PRAGMA busy_timeout = 15000");
  } catch { /* not SQLite (e.g. Postgres) */ }
}
