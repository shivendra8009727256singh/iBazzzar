// Prisma client factory. TLS follows the sslmode in DATABASE_URL, with the same meaning as psql and other PostgreSQL tools.
import { PrismaClient, Prisma } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

export { Prisma };

/**
 * sslmode in the URL:
 *   (none) or disable          → no TLS (a database on the same machine or private network)
 *   require / prefer / allow   → encrypted; the server certificate isn't checked (what Aiven, Render, Railway hand out)
 *   verify-ca / verify-full    → encrypted and the certificate must be trusted by this machine
 */
export function sslFromUrl(sslmode) {
  if (!sslmode || sslmode === 'disable') return undefined;
  if (sslmode === 'verify-ca' || sslmode === 'verify-full') return { rejectUnauthorized: true };
  return { rejectUnauthorized: false };
}

/**
 * True when the database couldn't give us a connection at all: its connection slots are full (hosted plans allow only a
 * few, shared by every app on the server), it is starting up or restarting, or it can't be reached. Nothing ran, so
 * the statement can safely be tried again, and the visitor should be told "busy, try again" rather than "broken".
 */
export function isConnectionUnavailable(error) {
  if (!error) return false;
  if (['P1001', 'P1002', 'P1017', 'P2024'].includes(error.code)) return true;
  const cause = error.meta?.driverAdapterError?.cause ?? error.cause;
  if (['TooManyConnections', 'DatabaseNotReachable', 'ConnectionClosed'].includes(cause?.kind)) return true;
  // 53300 too many connections, 57P03 starting up / shutting down, 53400 configuration limit exceeded.
  const code = cause?.originalCode ?? error.code;
  return ['53300', '57P03', '53400', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT'].includes(code);
}

const RETRY_DELAYS_MS = [150, 400, 1000];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export function createPrisma({ databaseUrl, poolSize = 10, retryDelays = RETRY_DELAYS_MS }) {
  const url = new URL(databaseUrl);
  // node-postgres would read sslmode itself with different meanings, so it is translated into an explicit ssl object.
  const ssl = sslFromUrl(url.searchParams.get('sslmode'));
  url.searchParams.delete('sslmode');
  // Every connection works in UTC, whatever the server's own setting. The driver sends dates without an offset, so on
  // a server set to e.g. Asia/Kolkata they would be stored 5½ hours off and disagree with the database's now().
  const adapter = new PrismaPg({
    connectionString: url.toString(), ssl, max: poolSize, options: '-c TimeZone=UTC',
    // Give idle connections back after 30 s, so a quiet API doesn't hold slots other apps on the server need, and
    // never wait more than 10 s for a new one.
    idleTimeoutMillis: 30_000, connectionTimeoutMillis: 10_000,
  });
  const client = new PrismaClient({ adapter });
  // A statement that couldn't get a connection never ran, so it is tried again a few times with a growing pause
  // (a brief spike, or the database restarting) before the request fails with "busy" (see errorHandler).
  return client.$extends({
    query: {
      async $allOperations({ args, query }) {
        for (let attempt = 0; ; attempt++) {
          try { return await query(args); } catch (error) {
            if (attempt >= retryDelays.length || !isConnectionUnavailable(error)) throw error;
            await wait(retryDelays[attempt]);
          }
        }
      },
    },
  });
}

/**
 * Runs fn inside a transaction. Callers lock the specific rows they change with SELECT … FOR UPDATE,
 * so unrelated checkouts run in parallel instead of queueing behind one global lock.
 */
export function transaction(prisma, fn, { timeout = 15000 } = {}) {
  return prisma.$transaction(fn, { timeout, maxWait: 10000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

/** Converts Prisma Decimal values to plain integer paise. */
export function toPaise(value) {
  if (value == null) return value;
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error(`Money value out of range: ${value}`);
  return n;
}
