# Deploying IBazzzar

Nothing has been deployed. Production deployment, DNS changes and live payments need the owner's explicit approval.

## What runs

| Component | Needs | Notes |
| --- | --- | --- |
| Web (`apps/web`) | Node.js 22.12+ (24 recommended) | `next start`. Reads `API_ORIGIN` at request time. |
| API (`apps/api`) | Node.js, PostgreSQL, optional Redis | Stateless; run 2+ instances behind the web for availability. Also runs the scheduled jobs (see below). |
| PostgreSQL | 16+, UTF-8, `pg_trgm` | Managed (Aiven, RDS, Neon, Supabase). Daily backups + point-in-time recovery. |
| Redis | 7, optional | Shares rate limits between API instances. Without it each instance limits on its own. |
| Object storage | S3-compatible | Product photos and documents (`STORAGE_DRIVER=s3`). Put a CDN in front via `S3_PUBLIC_URL`. |
| Email | SMTP | Sign-in codes for every account, verification, password reset. `MAIL_PROVIDER=smtp`, `SMTP_URL`. **Required**: without it nobody can sign in. |

Needs two Node.js apps (web and API). Suitable: a VPS/VM with Docker (`infra/compose.production.yaml`), a platform such as
Render/Railway/Fly.io/AWS, or a cPanel host with "Setup Node.js App" (Node 22.12+), terminal access and PostgreSQL.

## Scheduled jobs

There is no separate worker. The API runs these itself (checked every minute, each only when due):

| Job | When | What |
| --- | --- | --- |
| `expire-unpaid-orders` | every 5 min | Cancels online/bank-transfer orders whose payment window passed and releases the reserved stock |
| `b2b-reminders` | every 15 min | Business credit due-soon/due/overdue and quotation-expiry reminders |
| `cleanup` | nightly 03:30 IST | Deletes expired sessions, used links and old idempotency keys |

Pending customer emails are also sent every 10 seconds. Each job is a lease in `job_runs`, so it runs once per slot however
many API instances, timers or crons ask.

**Hosting that sleeps idle apps (cPanel/Passenger):** add a cron so jobs and emails keep running while nobody visits. Either

```
*/5 * * * *  curl -fsS -X POST -H "x-internal-key: <INTERNAL_API_KEY>" https://api.example.com/api/internal/jobs/run
*/5 * * * *  cd /home/<user>/ibazzzar && node scripts/run-jobs.mjs >> logs/jobs.log 2>&1
```

`GET /api/internal/jobs` (same header) shows when each job last ran and how it went. `npm run jobs:run -- --force cleanup`
runs a job by hand.

## Environment

Copy `.env.example` to `.env` and fill every value. Production refuses to start if: `NODE_ENV=production` with
`DEMO_PAYMENTS=true`, a missing `APP_ENCRYPTION_KEY`, `MAIL_PROVIDER` other than `smtp` (or no `SMTP_URL`), a non-https `WEB_ORIGIN`, or any Razorpay key
that is not `rzp_test_…` (live keys stay blocked until live payments are approved — remove that check deliberately then).

`REGISTRATIONS_PER_HOUR` (default 20) caps new accounts per visitor address per hour. The sign-up form must say when an
email is already registered, so this cap is what stops it being used to check addresses in bulk; raise it only for a
sign-up event where many people share one network.

Site address: `WEB_ORIGIN` is the address people use (https in production). Sign-ins and forms are accepted only from that
address, plus any listed in `ALLOWED_ORIGINS` (comma-separated), e.g. `https://www.ibazzzar.com,https://ibazzzar.vercel.app`.
During development `localhost` and `127.0.0.1` on the same port both work.

Web ↔ API: set the same `INTERNAL_API_KEY` (e.g. `openssl rand -hex 24`) for the API and the web app. The web server sends it
when it renders pages, so every visitor's page loads are not counted as one address against the 300-requests-a-minute
limit. Production refuses to start without it. With Docker, run compose with `--env-file ../.env` so the web container gets it.

Database pool: `DATABASE_POOL_SIZE` (default 4 for a hosted database, 10 for a local one). Keep it below the plan's
connection limit minus anything else on the same server (Aiven Startup allows 15, 3 reserved). Give IBazzzar its own
database server in production: another app on the same server can take every free slot (seen in development, where a
second project held 9 of the 12). Idle connections are returned after 30 seconds. A query that finds no free connection
is retried three times over about 1.5 seconds; if there is still none the API answers 503 "busy, try again" (logged as
"Database connection unavailable") rather than failing with a 500. Many of those warnings mean the pool or the plan is
too small.

Database: only `DATABASE_URL` is needed. Its `sslmode` decides TLS with the usual PostgreSQL meaning: `require` encrypts
the connection (what managed providers such as Aiven give you), `verify-full` also checks the server certificate against
the machine's trusted certificates, and no sslmode means a plain connection for a database on the same host or private
network. Moving databases is a URL change followed by `npm run db:migrate`.

Secrets live in the hosting platform's secret store, never in git. Rotate `APP_ENCRYPTION_KEY` only with a re-encryption
script (it protects seller bank account numbers).

## Release steps

1. `npm ci && npm run check` (lint, unit/integration tests, typecheck, production build) and `npm run test:e2e`.
2. Back up the database.
3. `npm run db:migrate` (or `docker run … npx prisma migrate deploy --config apps/api/prisma.config.js`).
4. First release only: `npm run db:seed` (reference data — tax classes, categories, policy pages). Do **not** pass `--demo` in production.
5. Deploy API, then web. Check `GET /api/health` returns `database: ok`.
6. Admin: set `ADMIN_EMAIL` / `ADMIN_PASSWORD` (16+ random characters) in the server's secret store and run
   `npm run admin:create` once (re-run it to rotate the password). Sign in at `/admin/login` (12-hour sessions). Only one
   account ever holds the role; the script removes it from any other account.
   **Two-step sign-in by email, for everyone:** after the password, every account (customers, business buyers,
   sellers, staff and the Admin) gets a 6-digit code at its email address (valid 10 minutes, "send a new code" after
   a minute, at most 5 per sign-in). There is no authenticator app. Send a test sign-in before launch and check the
   code arrives quickly (and not in spam): set up SPF/DKIM for `MAIL_FROM`'s domain, and use a provider that can send
   your daily sign-ins (Gmail allows about 500 emails a day; use Zoho, SES or similar for a live shop).

Rollback: redeploy the previous image. Migrations are additive; if one must be undone, restore the backup taken in step 2.

## Staging

Use a separate database, bucket (and Redis, if used) with Razorpay test keys and `NEXT_PUBLIC_ALLOW_INDEXING` unset (pages send
`noindex`). Point Razorpay test webhooks at `https://staging…/api/payments/webhook` with the webhook secret.

## Razorpay

1. Create test keys; set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`.
2. Add a webhook for `payment.captured`, `order.paid`, `payment.failed` → `/api/payments/webhook`; set `RAZORPAY_WEBHOOK_SECRET`.
3. Set `DEMO_PAYMENTS=false`. Run a test payment; confirm the order turns Paid and the webhook appears under Admin → Payments.
4. Check against the real Razorpay test API from a developer machine: `E2E_RAZORPAY=1 node scripts/e2e.mjs razorpay` (uses the
   keys in `.env`; pays on Razorpay's demo bank page and checks success, failure then retry, webhook-only confirmation and refund).
5. IP whitelist: optional for test keys. For live keys, add the production server's fixed outbound IP(s) in the Razorpay dashboard.

## Client IP addresses (rate limits, sign-in alerts, audit log)

**Never expose `next start` (port 3000) or the API (port 4000) directly to the internet.** Next.js passes a
visitor's own `X-Forwarded-For` header on unchanged, so without a proxy in front a visitor could make up their address
and slip past the per-address limits on sign-in and registration. (Per-account limits — 5 wrong passwords, 10 wrong
sign-in codes — still apply.)

- **VPS:** put nginx in front and let the apps listen on 127.0.0.1 only — see `infra/nginx.conf.example`, which overwrites
  the header with the real address. Leave `TRUST_PROXY=0`.
- **cPanel (Passenger behind Apache/LiteSpeed)** and **Vercel/Render:** the platform's proxy adds the real address as the
  last entry, which is the one the API uses. Leave `TRUST_PROXY=0`, or set it to the number of extra proxies (load
  balancers) in front of the website.

Check after going live: sign in from a phone on mobile data. The "new sign-in" email shows the IP address — it must be
the phone's public address, not `127.0.0.1` or the server's. Then run
`curl -s -X POST https://www.ibazzzar.com/api/auth/login -H 'Origin: https://www.ibazzzar.com' -H 'Content-Type: application/json' -H 'X-Forwarded-For: 1.2.3.4' -d '{"email":"x@example.com","password":"wrong-password"}'`
31 times: the last calls must answer 429 (the limit followed your real address, not 1.2.3.4). `tests/client-ip.test.js`
covers the API side.

## Monitoring

- `GET /api/health` for uptime checks (returns 503 if the database is unreachable).
- API logs are JSON (pino) with request ids; ship them to your log service. Errors 5xx are logged with stack traces.
- Watch Admin → Payments for anomalies (amount mismatch, payment after cancellation) and Admin → Refunds for pending refunds.

## Go-live checklist

- [ ] Legal review of Terms, Privacy, Returns, Shipping, Seller Agreement (CMS pages are marked as drafts)
- [ ] GST registration of the marketplace operator and TCS obligations reviewed by a CA
- [ ] Razorpay live activation and explicit approval to accept live keys
- [ ] SMTP provider with SPF/DKIM on ibazzzar.com
- [ ] S3 bucket + CDN, `STORAGE_DRIVER=s3`
- [ ] Courier partner chosen (sandbox adapter replaced)
- [ ] Real product photography from sellers; demo catalogue not seeded
- [ ] Robotic brand artwork produced (`docs/ux/robotic-media.md`)
- [ ] Backups and restore tested; alerting on health check
- [ ] `NEXT_PUBLIC_ALLOW_INDEXING=true` only on launch day
