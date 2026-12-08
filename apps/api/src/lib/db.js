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
 * True when the database couldn't serve the request because of its connections: slots full (hosted plans allow only a
 * few, shared by every app on the server), starting up or restarting, unreachable, or a connection that broke. The
 * visitor should be told "busy, try again" rather than "broken".
 */
export function isConnectionUnavailable(error) {
  return neverConnected(error) || connectionLost(error);
}

const causeOf = (error) => error?.meta?.driverAdapterError?.cause ?? error?.cause;

/** No connection was obtained, so the statement certainly never ran: safe to try again, even for writes. */
function neverConnected(error) {
  if (!error) return false;
  if (['P1001', 'P2024'].includes(error.code)) return true;
  const cause = causeOf(error);
  if (['TooManyConnections', 'DatabaseNotReachable'].includes(cause?.kind)) return true;
  // 53300 too many connections, 57P03 starting up / shutting down, 53400 configuration limit exceeded.
  return ['53300', '57P03', '53400', 'ECONNREFUSED'].includes(cause?.originalCode ?? error.code);
}

/** The connection broke while the statement was in flight: it may or may not have run. */
function connectionLost(error) {
  if (!error) return false;
  if (['P1002', 'P1017'].includes(error.code)) return true;
  const cause = causeOf(error);
  if (cause?.kind === 'ConnectionClosed') return true;
  return ['ECONNRESET', 'ETIMEDOUT'].includes(cause?.originalCode ?? error.code);
}

// Statements that only read: running one twice changes nothing, so they may be retried after a broken connection too.
const READS = new Set(['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate', 'groupBy']);

/** Whether a failed statement may be run again: never-connected errors always; broken connections only for reads. */
export function retryable(error, operation) {
  return neverConnected(error) || (READS.has(operation) && connectionLost(error));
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
  // (a brief spike, or the database restarting) before the request fails with "busy" (see errorHandler). A write whose
  // connection broke mid-way is not repeated: it may already have happened, and doing it twice could duplicate it.
  return client.$extends({
    query: {
      async $allOperations({ operation, args, query }) {
        for (let attempt = 0; ; attempt++) {
          try { return await query(args); } catch (error) {
            if (attempt >= retryDelays.length || !retryable(error, operation)) throw error;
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
