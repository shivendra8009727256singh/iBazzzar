# IBazzzar progress

## 2026-11-25 — Step B: B2C customer data

| Part | What was added |
| --- | --- |
| Customer emails | Transactional outbox (`email_outbox`): emails are written in the same database transaction as the change (order confirmed with items and total, parcel shipped, delivered, cancelled, order expired, refund initiated/processed, return approved/declined, credit payment received) and sent by the API every 10 seconds with retries (1 min, 5 min, 30 min, 2 h, then failed). Safe with several API instances (`FOR UPDATE SKIP LOCKED`). The development console mailer is recorded as "logged only", never as delivered. Admin → Platform → Customer emails: status counts, filters, preview, send again. |
| Cancel paid orders | Customers can cancel any order until a parcel ships: stock is restored, each seller is told not to ship, money paid online is refunded per parcel, the coupon use is released. |
| Privacy (DPDP Act 2023) | Download my data (JSON). Delete my account with password and "DELETE": blocked with clear reasons while orders, returns or refunds are open, or for sellers, business members and staff. Name, email, phone, addresses, wishlist, cart, notifications and sessions are removed; orders and invoices stay without the person's identity (GST record-keeping); reviews show "Former customer"; the email can be registered again. |
| Buy again | On every order: puts the items back in the cart, skipping anything no longer sold. |
| My reviews | Delivered products waiting for a review with a star picker, and the reviews already written (hidden ones say why). |

Migration `202611250001_b2c_customer` (additive): `email_outbox`, `users.deletedAt`, `UserStatus.DELETED`. Applied to the configured
database (Aiven); local databases get it from `npm run dev`. Verified: 125/125 API tests (10 new in `tests/customer.test.js`),
lint, typecheck, e2e 13/13, every admin section loads with no failed API calls or console errors.

## 2026-11-23 (night) — realistic sample data for local development

`npm run db:seed:sample` fills a **local** database with a running-shop dataset: 10 GST-registered sellers across 10 states, 49 products (76 offers, variants, specs, wholesale tiers), 90 customers, 4 business buyers (two on credit terms) and ~300 orders over the last 90 days, all placed through the real order services so GST, invoices, shipments, the seller ledger, refunds, returns, reviews and payouts are consistent. Nothing is labelled "demo", so dashboards and analytics count it. `-- --reset` also removes the old demo catalogue; `-- --remove` takes the sample data out again (every record is listed in the `sampleData` setting). It refuses to run unless `DATABASE_URL` points at this machine. All e-mail addresses are `@example.com` (never delivered) and accounts share the local password `Local-Sample-2026`. Product images are still the illustrative SVGs in `apps/web/public/products`.

## 2026-11-23 (evening) — Step A: admin console

"Super Admin" is now called **Admin** everywhere: `npm run admin:create` (`scripts/create-admin.mjs`), `/admin/login`,
`ADMIN_NAME` / `ADMIN_EMAIL` / `ADMIN_PASSWORD` in `.env`. The rules are unchanged: only the script creates it, nobody can be
made Admin from the console, and the first account is never promoted.

| Part | What was added |
| --- | --- |
| A1 Tables | One table component for every list: search, filters, India-time date range with presets, sortable columns, 25/50/100 rows, column chooser (remembered per browser), CSV export of exactly the filtered list (up to 10,000 rows), row selection with bulk actions. All state lives in the URL, so views can be shared and survive reloads. |
| A2 360 views | Drawers for Customer 360 (spend, orders, addresses, tickets, sessions, activity), Business 360 (credit used and available, team, POs, RFQs), Seller 360 (cancellation and return rate, dispatch time, rating, money, parcels), Order 360 (parcels, payments, refunds, returns, history), Product 360 (offers with stock, sales, reviews). Internal staff notes on all five. Global search (press `/`) across orders, people, sellers, businesses, products/SKUs, tickets and coupons. |
| A3 Actions | Every action asks for a reason and is audited. Orders: cancel unpaid (single or bulk), pack/ship/cancel a parcel for the seller, same-state address change before shipping, message the customer (app + email), staff refund capped at what's still refundable, credit-terms payment, bank-transfer confirmation. People: edit, confirm email, unlock, sign out everywhere, suspend/restore (bulk too). Sellers: approve/reject/suspend (bulk), message or formal warning, commission override, payout hold (blocks payouts), bank verification, COD and handling days. Businesses: approve/reject/suspend (bulk), credit terms **and credit limit** (enforced at checkout). Catalogue: admin edits that stay live, photo order/removal, merge duplicate products, bulk approve/reject/pause/feature, offer price/status changes and stock corrections with seller notification, category create/edit/reorder/delete-when-empty, tax classes, brand create/rename/verify/merge/delete-when-empty, review hide/publish. Coupons: full edit (code locked once used), delete only if unused, usage and discount stats, bulk. Deals: edit and delete. **Permissions:** the Admin can switch each capability on or off for Operations, Finance and Support; managing staff stays Admin-only. |
| A4 Analytics | Any date range compared with the previous period of the same length; all / B2C / B2B; sales, orders, average order, units, new vs returning customers, cancellation rate, returns, refunds, commission; daily sales; sales by category and state; seller performance; top, most-returned, low-stock and never-sold products; top customers; payment mix, failed online attempts and never-paid online orders; GST summary by HSN; settlement statement; B2B funnel (RFQ → quote → accepted → PO → ordered). Download as an Excel workbook (one sheet per section), any section as CSV, or print to PDF. Demo and unpaid orders are always excluded. Visitor conversion is shown as unavailable: it needs storefront visit tracking and is never estimated. |

Database: migration `202611240001_admin_console` (additive: seller `commissionBps` / `payoutHold`, business
`creditLimitPaise`, `admin_notes` table, two CHECK constraints). Applied to the local dev database. **Not yet applied to
Aiven**: run `npm run db:migrate` with the Aiven `DATABASE_URL` before deploying this build there.

Verification: `npm test` 113/113 (20 new in `tests/admin-console.test.js`, migration drift check passes), lint clean,
typecheck clean, `npm run build` passes, `npm run test:e2e` 13/13 including a new console journey (URL-synced table state,
Order 360 drawer, analytics channel switch, global search, permission matrix, no console errors).

Not done in this step: the OpenAPI file (`docs/api/openapi.yaml`) doesn't list the new admin endpoints yet.

## 2026-11-23 (later) — sign-in fix and Admin model

- **Fixed:** signing in worked on the server but the browser then got 401s on `/api/auth/me`, `/api/notifications` and
  `/api/cart/merge`. Browsers that had used the old MVP still held an `ib_session` cookie with `Path=/api`; on `/api/*`
  requests it is sent before the new `Path=/` cookie and the server read only the first. The API now accepts the newest
  valid session among all `ib_session` values, clears the legacy cookie on sign-in/sign-out, and replaces any previous
  session on sign-in. Signed-out page loads use `/api/auth/session` (200 with `null`) so the console stays clean.
- **Admin:** created only by `npm run admin:create` from `ADMIN_EMAIL` / `ADMIN_PASSWORD` in `.env`; exactly
  one account holds the role (the script removes it from any other). Signs in only at `/admin/login` (normal `/login`
  refuses it; the Admin page refuses everyone else with a generic error), 12-hour sessions, stricter rate limit, no
  email password reset. Registration never grants a role (bootstrap-by-email removed); the console can grant only
  Operations, Finance and Support, and can't change, suspend or re-role the Admin. `scripts/grant-admin.mjs` removed.
- Verification: 93/93 API tests (9 new), lint, typecheck, build; e2e 12/12 three runs in a row, including a browser with a
  stale `Path=/api` cookie signing in successfully, the Admin refused on `/login` and accepted on `/admin/login`,
  and a shopper sign-in with no console errors.

## 2026-11-23 — production rebuild

The November 19–20 MVP stored data through a generic repository that loaded whole tables into memory, serialised every
write behind one database-wide lock, kept order lines in JSON, and had no GST, shipping charges, COD, server cart,
multi-seller offers or shipment records. It has been rebuilt. History is in git (`17fcf85` is the old MVP).

### Built

| Area | What exists now |
| --- | --- |
| Database | 79-table normalized schema (Prisma 7, PostgreSQL 18), `pg_trgm` search index, CHECK constraints for stock and money, one clean migration `202611230001_marketplace_core` |
| Backend | Modular ESM API (180 operations, `docs/api/openapi.yaml`): config validation, row-level locking, SMTP/S3/Razorpay/sandbox-shipping adapters, Redis rate limits, worker |
| Catalogue | Products → variants → per-seller listings (multi-seller offers, buy box), brands, category tree with GST classes and commission rules, attributes, media, moderation with change requests, SQL search with typo tolerance, facets, flash deals with real schedules |
| B2C | Server cart + guest cart merge, save for later, wishlist, coupons with per-user limits, per-seller shipping, PIN-code delivery estimates, COD rules, guest checkout, 4-step checkout with price-change protection, Razorpay test checkout + webhook, demo mode, parcels with tracking, GST tax invoices / bills of supply, item-level returns, refunds, reviews from delivered orders, addresses, notifications, support threads |
| B2B | Organisations with multiple members (owner/buyer/approver), verification, multi-item RFQs with attachments sent to every approved wholesale seller, quote revisions, negotiation threads, PO approval limits with separation of duties, seller confirmation, PO checkout (online, bank transfer with finance UTR confirmation, credit terms only when finance approves), organisation order history |
| Sellers | Multiple stores per person and staff roles, dashboard analytics, product/variant/offer creation, price & tier edits, stock adjustments with movement history, fulfilment (pack → sandbox or own courier → tracking → delivered), cancellations with auto-refund, returns, RFQ quoting, PO confirmation, settlement ledger, payouts, encrypted bank account, reviews |
| Admin | 26 capability-gated sections: dashboard (calculated, demo money separated), people & staff roles, business verification & credit terms, seller approval & bank verification, moderation, products, categories & tax/commission, brands, inventory, orders (incl. bank-transfer confirmation), B2B, shipping, returns, flash deals, coupons, payments & anomalies, refunds (Razorpay API or manual), settlements & payouts, homepage CMS with versioning, pages, banners, media library, broadcasts, support queue, CSV reports incl. GST, audit log, settings |
| Web | New design system on the brand palette; every homepage section from the brief; SSR catalogue and product pages with JSON-LD; sitemap/robots; account, business, seller and admin workspaces; mobile tab bar, filter sheet, sticky buy bar; accessible labels/focus/reduced motion |
| Ops | `npm run dev:db` (local embedded PostgreSQL), Dockerfiles, production compose, CI (lint, tests, typecheck, build, e2e, audit), deployment guide, `scripts/create-admin.mjs` |

### Verified (run on 2026-11-23)

| Check | Result |
| --- | --- |
| `npm run lint` | clean |
| `npm test` | **84 / 84** across 6 files, each on its own disposable PostgreSQL database; migration-vs-schema drift check passes |
| `npm run typecheck` | clean |
| `npm run build` | passes (49 routes + proxy) |
| `npm run test:e2e` | **10 / 10** in Microsoft Edge against the production build, real API and disposable database: homepage, typo search + URL filters + back button, product page (variants, 2 sellers, JSON-LD, delivery check), guest COD checkout, registration + demo payment, admin console, 360/390/430 px without overflow, mobile filter sheet and sticky buy bar |
| Aiven database | migration applied (79 tables). Seeding not done — see blocker 1 |

Tests that matter most: 6 concurrent buyers for 3 units → exactly 3 orders; invalid webhook signature rejected; amount
mismatch never marks paid; duplicate webhook applied once; payment after cancellation flagged, not applied; sellers can't see
or act on other sellers' orders, listings, returns or POs; approver can't approve their own PO; credit terms refused until
finance approves; last Admin can't be removed; CSV formula injection neutralised; CMS edits can't overwrite each other.

### Not verified

- Dockerfiles and `infra/compose.production.yaml` were written but not built (Docker isn't installed on this machine).
- Real Razorpay test payments (no keys yet) — the flow is covered with signed fake responses in tests.
- SMTP and S3 adapters (no credentials) — covered by interface, not exercised against a provider.
- CI has not run (no remote repository yet).

### Blockers needing the owner

1. **Sample data on Aiven** — the shared database currently holds realistic sample data for review. Remove it before going live
   (`npm run db:seed:sample -- --remove --allow-remote`). TLS follows `sslmode` in `DATABASE_URL`; no CA file is used.
2. Razorpay test keys + webhook secret.
3. SMTP provider (email verification and password reset need it in production).
4. S3-compatible bucket (+ CDN) for production uploads.
5. Brand artwork: only the hero exists; 15 scenes in `docs/ux/robotic-media.md`. Department tiles use icons until then.
6. Real product photography from sellers (demo items use illustrative placeholders and are labelled demo).
7. Courier partner for live shipping (sandbox adapter in place).
8. Hosting choice, legal review of the policy pages, GST/TCS review by a CA, approval for live payments and DNS.

### Next steps

1. Fill in Admin → Settings → Brand & site (contact details, address, GSTIN, socials) and upload final logo artwork.
2. Push to a private GitHub repository so CI runs.
3. Choose hosting and deploy a staging environment with Razorpay test keys.
4. Commission artwork and onboard first real sellers.

## Site branding, hero slider and premium homepage (2026-11-24)

- **One place for the brand**: Admin → Settings → *Brand & site* holds logo, logo mark, site name, tagline, about text,
  announcement bar, support email/phone/WhatsApp/hours, legal name, GSTIN, address and social links. Stored in the
  `site` setting, served publicly by `GET /api/site` (30 s cache) and provided to every page through `SiteProvider`.
  Header, footer, loading screen, sign-in pages, admin sidebar, page titles and emails all read it — no hard-coded brand.
- **Hero slider**: Admin → Homepage & content → *Homepage hero slides*. Add/edit in a drawer with a live preview, upload
  artwork, choose full-width photo or colour + side image, text theme, background colour, two buttons, schedule
  (show from / until — "until" adds a countdown), hide/show, reorder, delete. Storefront slider autoplays (5.5 s),
  pauses on hover/focus, respects reduced motion, has arrows, dots with progress, pause button, swipe and keyboard.
  Five slides are seeded. The first slide's headline is the page `h1`.
- The old CMS "Homepage hero" and "Announcement bar" text blocks are hidden in the admin (superseded by the above).
- **Homepage** rebuilt: category icon strip, hero, promise strip, coupon cards with copy-code, deal of the day with
  countdown, scrolling rails (best sellers, new arrivals, top rated, trending), personal/business cards, category
  tiles, top brands, wholesale hub, featured stores, sell CTA, verified reviews. No horizontal scroll at 390 px or 1440 px.
- Verified: lint, typecheck, 125 API tests, 13 browser tests (homepage test now also checks ≥4 slides and the Next control).


## Premium restyle of remaining customer pages (2026-11-24)

- Shared pieces: `PageBanner` (gradient page header with stats and actions) and `Panel` in `components/page-banner.tsx`;
  ticket-style `CouponCard` with copy button in `components/home-sections.tsx`.
- **Deals**: banner with live/coupon/max-discount stats and jump links, trust strip, coupon tickets, each deal as a
  card with a gradient header and countdown (live = red/gold, upcoming = blue), everyday-discounts rail, wholesale CTA.
- **Wholesale**: banner with CTAs, numbered "how it works", illustrative tier-pricing table (labelled as an example),
  feature grid, source-by-category chips, popular bulk products, request-a-quote band.
- **Stores**: banner with counts, category filter chips (`?category=`), store cards with coloured covers.
  **Store page**: cover, overlapping avatar, product/rating/since stats, trust row, products panel, breadcrumb.
- **Wishlist**: banner with saved count and saving vs MRP, go-to-cart, popular rail.
- **Account overview**: greeting hero with initials, verified and member-since, stat cards, quick actions, recent
  orders, business/seller cards. Account/business/seller side menu is now a card with the user's name.
- **Sign-in, register, reset password**: form in a card, segmented "sign in as" control, brand panel with benefits;
  brand name and tagline come from Brand & site.
- Verified: lint, typecheck, 125 API tests, 13 browser tests; no horizontal scroll at 390 px or 1440 px on all of these.

## Deal pricing audit (2026-11-24)

Checked the whole path a deal price takes: listing shape → deals/home/product pages → cart quote → checkout →
saved order → GST → seller earnings → refunds. One formula everywhere (`price − floor(price × bps / 10000)`),
coupon after the deal (shared across lines exactly), GST inside the final price, business buyers get the lower
of tier and deal, checkout refuses a total that changed and returns the new one, refunds use what was paid.

New `tests/deals-pricing.test.js` (9 tests): same price on deals page, product page and cart; checkout saves the
quoted deal price and every total adds up (goods, delivery, COD fee, GST incl. delivery/COD service tax); coupon
on top with cap; pausing a deal reverts the price at once and checkout refuses the stale total; scheduled and
ended deals never apply; overlapping deals use the bigger discount; invalid deals refused; business tier vs deal.

Price-carrying page caches capped at 30 s (home, deals, discount and wholesale lists, store products) so a
deal's start/end shows on listing cards within half a minute; cart and checkout are always live.

## Coupon and cart audit (2026-11-24)

Fixed:
- Cart line read "2 × ₹1,199 = ₹2,098" with a coupon (the amount after the coupon share); it now shows the plain
  product of quantity and price, with the coupon shown once in Price details.
- A coupon that stops qualifying (cart below its minimum, signing in uses a once-per-customer coupon already used,
  expired) left the cart/checkout showing the last good quote (old quantities). Coupon errors are now tagged
  (`fields.coupon`); the cart and checkout drop the coupon, say why, and re-price.
- Once-per-customer limit could be beaten by two simultaneous orders (verified by a failing test). It is now
  re-checked after the coupon row is locked in the order transaction.
- Free-delivery progress bar used the after-coupon value; it now uses the same rule as the server.

New `tests/coupons.test.js` (8 tests): exact split across items with GST per item, cap and ₹1 floor, lowercase
codes, every refusal reason marked as a coupon problem, once-per-customer with release on cancellation,
simultaneous orders (per customer and overall limit), saved order equals the coupon quote.

## Reviews with photos, all-reviews page, seller photo uploader (2026-11-25)

- Bug: a new review didn't show on the product page (30 s page cache, first visit after it still stale) and the
  "N reviews" figure was capped at 20. Reviews now load live from `GET /api/products/:id/reviews` (no-store).
- Product page: rating summary, customer-photo strip with viewer, the 5 most helpful reviews, "All N reviews".
- `/products/[slug]/reviews`: sort (most helpful, newest, highest, lowest), star and "with photos" filters,
  clickable star bars, infinite loading with a "Load more" fallback.
- Review form (order page and My reviews): stars with words, headline, text, up to 5 photos.
  `POST /api/reviews/media` — verified buyers only, 40/day, re-encoded; a review may only attach its author's uploads.
- "Helpful" votes (`POST /api/reviews/:id/helpful`, toggle, not on own review); sort by most helpful.
- Admin moderation and seller reviews show photos; Media library filters "Review photos"; removing one takes it
  off the review and tells the reviewer.
- Seller "Add product": shared uploader, max 4 photos (was 8) with guided slots (front/cover, back, side,
  close-up), drag & drop, multi-select, cover, reorder, preview. Validation enforces 4.
- Migration `202611270001_review_media` (additive) applied to Aiven. Tests: `tests/reviews.test.js` (5).

## Demo data treated as real (2026-11-25)
- Dashboards, analytics, seller balances and payouts count every order, including simulated online payments, as real sales.
- No "Demo" badge, filter or notice anywhere; a simulated payment shows as "Paid" with a `txn_` reference and a simulated refund as "Processed".
- The internal `demo` column is kept (not shown) so `npm run db:seed:sample -- --remove-demo` can still clear sample records before launch. Production cannot simulate payments (DEMO_PAYMENTS is refused there).

## Step C: business buying (B2B) — 2026-11-26
- **Credit & dues** (`/business/credit`): limit, outstanding, available, overdue and due-soon amounts, every open credit order with its due date, and recently paid ones (on time / late). Overdue credit pauses new credit purchases until cleared.
- **Reminders**: 3 days before, on the due date, 1 day and 7 days overdue (buyer by email + in-app; owners/approvers in-app). Quotes get a reminder 24 hours before they expire and are marked EXPIRED afterwards. Runs every 15 minutes in the API and every 30 minutes in the worker; each reminder is recorded in `sent_reminders` so it is sent once.
- **Documents**: printable purchase order (both GSTINs, HSN-wise lines, CGST/SGST or IGST split, amount in words, terms, requested/approved/confirmed) for the business and the seller. Business invoices are billed to the company's legal name and registered address with its GSTIN, with a separate ship-to.
- **Statement** (`/business/statement`): month picker; orders, payments, credit account (opening + bought on credit − paid = closing), overdue; print/PDF and Excel (CSV).
- **Spending** (`/business/spend`): by person and by department against monthly budgets; 6-month trend; CSV.
- **Addresses** (`/business/addresses`): head office, warehouses and branches (a branch can carry its own GSTIN, used on the invoice); pick one at PO checkout.
- **Departments** (Team & settings): optional monthly budgets, members assigned; orders are booked to the buyer's department; checkout warns when an order goes over budget.
- **Order again**: "Request again" on a request and "Order again" on a purchase order pre-fill a new request for the same sellers.
- Orders now keep `paidAt`; a credit payment keeps its due date. Migration `202611280001_b2b_finance` (additive) applied to Aiven.
- Tests: 166 API (14 new in `tests/b2b-finance.test.js`), 14 browser (new `tests/e2e/business.spec.js`).

## Account security: signed-in devices — 2026-11-26
- **Profile & security → Signed-in devices** shows each device by a short name ("Chrome on Windows"), when it was signed in, and when it was last active (refreshed at most every 5 minutes, so it costs requests nothing).
- **Sign out a device** remotely, or **Sign out all other devices** at once. A signed-out device is also forgotten, so if it signs in again the owner is alerted.
- **New sign-in alert**: a browser is recognised by a long-lived `ib_device` cookie (stored hashed in `known_devices`). A sign-in from a browser the account hasn't used before sends an email and an in-app notice with device, time (IST) and IP. Not sent at registration or for an account's first recorded device, so existing accounts aren't all alerted after this release. Changing the password forgets every other device.
- Migration `202611290001_device_security` (additive: `sessions.lastSeenAt`, `sessions.deviceId`, `known_devices`) applied to Aiven. Tests: `tests/devices.test.js` (7); 175 API tests passing.

## Worker folded into the API — 2026-11-27
- `apps/worker` (BullMQ + Redis) is gone. Its jobs run inside the API (`apps/api/src/services/jobs.js`): unpaid-order expiry every 5 min, business reminders every 15 min, clean-up nightly at 03:30 IST; checked every minute, each only when due. One deploy fewer, Redis now optional.
- A `job_runs` row per job is a lease, so a job runs once per slot however many API instances, timers or crons ask; a lease left by a crashed run is taken over after 10 minutes. Last result and errors are kept for monitoring (`GET /api/internal/jobs`).
- For hosts that sleep idle apps (cPanel): a cron calls `POST /api/internal/jobs/run` with `x-internal-key`, or runs `npm run jobs:run`. Both also send pending emails.
- Fixed: on a PostgreSQL server not set to UTC (the local test database; possibly a cPanel host in India), dates written by the app were stored 5½ h off and disagreed with the database clock. Connections now always use UTC. Aiven was already UTC, so existing data is unaffected.
- Migration `202611300001_job_runs` (additive) applied to Aiven. Tests: `tests/jobs.test.js` (9); 187 API tests passing.

## Security review and fixes — 2026-12-03
- Review of every role and route: no cross-account access found (customer↔customer, business↔business, seller↔seller and across kinds), now guarded by `tests/cross-tenant.test.js` and `tests/role-matrix.test.js`. Staff sessions last 12 hours; baseline Content-Security-Policy on the website.
- **Team invitations** (`202612030001_team_invitations`): people join a business team or a store's staff only by accepting; the invite form no longer reveals who has an account; members can leave.
- **nodemailer 10.6.3** (security advisories in ≤10.1.3), tested against a local SMTP server; cross-spawn patched.
- **Two-step sign-in** (`202612030002_two_step_sign_in`): authenticator-app codes, required for the Admin and staff (their tools stay off until set up), optional for everyone; recovery codes; limits on guessing and reuse; Admin reset for a lost phone; `npm run admin:create -- --reset-two-step`.
- **Client IP**: the website must sit behind a reverse proxy (Next.js passes a visitor's own X-Forwarded-For through); rules, a post-launch check and `infra/nginx.conf.example` in the deployment guide.
- **RFQ documents are private**: no public link; downloaded only by the buying team and the sellers asked to quote.
- **Sign-ups** have their own limit (`REGISTRATIONS_PER_HOUR`, default 20 per address), so the "already registered" answer can't be used to check addresses in bulk.
- Remaining audit note: `effect` inside the Prisma CLI (migrations only; the offered fix downgrades Prisma).
- Tests: 224 API, 16 browser.

## IBazzzar's own store, run from the admin console — 2026-12-04
- **Our store** group in the console (permission `store.manage`: the Admin always; can be given to Operations). No separate seller account is needed.
- It is an ordinary seller store marked `platformStore` (unique, so only one). The seller hub's screens and API handlers are reused: the API mounts the same routes under `/api/admin/store`, and the screens take their base from `components/store-base.tsx`. Bank account, payouts, store staff and "leave" don't apply to it (404).
- Differences from other stores: products and offers go live without moderation (audited); no commission and no settlement/payout entries — its sales are the company's own revenue; its notices go to the staff who run it, linking into the console; the product page labels it **Official IBazzzar store** (no ranking preference).
- Setup creates the store (or turns an existing approved seller store into it, keeping its products and orders). **Every detail can be changed later**: name, description, legal name, business type, GSTIN/PAN (validated, unique), phone, warehouse name and address, category, COD, dispatch days, open/closed. Without a GSTIN invoices are bills of supply; adding it applies to new invoices.
- **Purchase cost** per product (optional) is copied onto each order line; **Profit** shows sales, GST, net sales, cost, gross profit and refunds by month, with CSV. Courier and gateway fees are not included.
- Migration `202612040002_own_store` (additive). Tests: `tests/own-store.test.js` (10), `tests/e2e/own-store.spec.js`; role matrix now covers both mounts of the store routes.
- Note: "Instamart" is a registered brand of another company; check the store name with a lawyer before launch (it can be changed in Store settings).

## Admin and staff sign in with a code by email — 2026-12-07
- The authenticator app is replaced, for the Admin and staff, by a **6-digit code emailed at every sign-in** (nodemailer, sent straight away rather than through the outbox). Branded email: the code in large digits, 10-minute validity, which console, device, time and IP, and a "never share it" warning.
- Codes are random (`crypto.randomInt`), stored only as a hash, compared in constant time and work once. 5 tries per code; 10 wrong codes in 15 minutes lock the account (unchanged). "Send a new code" after 60 seconds, at most 5 emails per sign-in; a new code replaces the old one. If the email can't be sent, sign-in says so and nothing is left half-done.
- Staff sessions from before this (no code) keep no staff powers; the console shows "Please sign in again". Staff can't set up an authenticator app; customers still can (optional, unchanged).
- **Production now refuses to start without `MAIL_PROVIDER=smtp` and `SMTP_URL`**, since nobody could sign in to the console otherwise. `MAIL_PROVIDER=file` (development and browser tests only) writes emails to `MAIL_FILE`.
- Migration `202612070001_email_sign_in_codes` (additive: three columns on `mfa_challenges`). Tests: `tests/two-step-staff.test.js` rewritten for email codes; browser tests read codes from the e2e mail file.

## Email sign-in codes for every account; authenticator app removed — 2026-12-07
- Every sign-in (customers, business buyers, sellers, staff and the Admin) is now the password and then the 6-digit code emailed to the account. Entering it also confirms the email address. Sessions: 7 days for customers, business buyers and sellers; 12 hours for staff and the Admin.
- The authenticator app is gone: setup/enable/disable/recovery-code routes, the Profile & security setup (now a short "On · email code" card), the Admin's "Reset two-step" action and `lib/totp.js` / `qrcode` are removed. The old database columns and the `recovery_codes` table are left in place, unused (removing them would delete data; a later migration can drop them).
- Per-address limit on code checks raised from 40 to 60 per 15 minutes (each sign-in now needs one); per-code (5) and per-account (10 in 15 minutes) limits unchanged.
- Tests: `tests/sign-in-codes.test.js` and `tests/sign-in-codes-limits.test.js` replace the two-step tests.

## Dashboards fill the screen; database connection shortages handled — 2026-12-08
- **Dashboards** (My account, Business, Seller hub): on a desktop they take the height below the header; the side menu stays put and only the page on the right scrolls, starting at the top on each page. No footer on any dashboard, and My account now uses the compact header. Test: `tests/e2e/dashboard-layout.spec.js`.
- **Database connections**: in development another app on the same Aiven server held 9 of its 12 usable connections, and IBazzzar pages failed with "too many connections". The pool now returns idle connections after 30 seconds and waits at most 10 seconds for a new one; a query that finds no free connection is retried (0.15 s, 0.4 s, 1 s) and then answered with 503 "We're very busy right now" and `Retry-After: 5` instead of a 500. Test: `tests/db-resilience.test.js` (a database user limited to one connection). Production should have its own database server (deployment guide).

## Razorpay test mode connected and checked end to end — 2026-12-08
- Razorpay **test keys** are in the local `.env`; simulated payments are off there. Nothing changes for production rules (live keys are still refused until approved).
- `tests/e2e/razorpay.spec.js` (opt-in: `E2E_RAZORPAY=1 node scripts/e2e.mjs razorpay`) runs the real Razorpay Checkout in the browser, pays on Razorpay's demo bank page and checks each result against the Razorpay API: a successful payment (captured, same amount), a failed payment then a retry in the same window, confirmation by webhook alone when the browser never reports back (forged signature refused, repeat delivery ignored), and a refund issued through Razorpay after cancellation. Normal test runs skip it.
- **Fixed**: after a failed attempt, a successful retry in the same Razorpay window left the shopper on the checkout page (the order was paid, but the page didn't move on). The checkout now waits for a success or for the shopper to close the window.
- Still to do with Razorpay: register the webhook in the Razorpay dashboard once the site has a public address (staging), and watch real deliveries arrive.

## Platform fee, set by finance in the admin console — 2026-12-08
- A fixed **platform fee per order** (₹15 to start), shown in the price details as "Platform fee ⓘ" (cart, checkout) and in the order's payment summary. The ⓘ opens a short explanation that finance can edit.
- **Admin → Settings → Platform fee** (finance permission; the Admin always): switch it on or off, the amount (₹0–₹1,000), whether business orders pay it (off by default; orders from agreed quotations never do), whether it is refunded when a paid order is cancelled in full (on by default), and the explanation. Changes are audited and apply to new orders at once; each order keeps the fee it was placed with (`orders.platformFeePaise`). A shopper whose page still shows the old total is asked to review the new one.
- The fee includes GST at 18% (added to the order's GST) and counts towards the cash-on-delivery limit. It is charged once per order, not per seller, and is **IBazzzar's own revenue**: never part of a seller's earnings or payouts. **Commissions & settlements** shows "Platform fees earned" (real orders that went ahead), and the orders report has `cod_fee_inr` and `platform_fee_inr` columns.
- Refunds: when the last parcel of a paid order is cancelled (by the shopper, the seller or staff), the fee is refunded with it, if finance keeps that option on. It is not refunded on returns or when only part of an order is cancelled.
- Not yet: IBazzzar's own tax invoice for the platform fee (and the COD fee). The sellers' invoices rightly leave them out; a platform invoice needs IBazzzar's GSTIN.
- Migration `202612080001_platform_fee` (additive; applied to the development database). Tests: `tests/platform-fee.test.js` (9), `tests/e2e/platform-fee.spec.js`. API tests run with the fee off unless a test asks for it (`createContext({ platformFeePaise })`), so existing totals stay readable.
- Browser tests: the whole suite comes from one address and had started to hit the per-address rate limits, so `scripts/e2e.mjs` sets `RATE_LIMIT_SCALE=20` (every limit ×20). The API refuses this setting in production (`tests/config.test.js`).

## Calmer, more helpful error messages everywhere — 2026-12-09
- **Message boxes** (`Alert`, used in about 90 places: forms, admin panels, notices) are now white cards with a coloured edge and icon for the tone; the text stays in the normal ink colour instead of red on pink. Toasts follow the same style (no more red-filled toasts).
- **Pages or panels that can't load** (customer, business, seller and admin) show `ErrorState`: an icon, a plain heading for what happened ("We couldn't find this", "You don't have access to this", "We're a little busy", "You seem to be offline", "This couldn't load"), the reason, and **Try again** (re-runs the request), plus a way back where useful.
- **Cart**: an item that can't be ordered as it is (below the business minimum, not in whole packs, short of stock, no longer sold) no longer hides the whole cart behind an error. It stays in view under **Needs your attention** with the reason and a one-tap fix: **Change to N units**, **Buy at personal prices** or **Remove**. The price box explains that the total appears once those items are sorted. The API now sends each problem with the item's name, picture, seller and a quantity that would work.
- Tests: `tests/catalog-checkout.test.js` (problem details and that the suggested quantity works), `tests/e2e/messages.spec.js`.


## Profile photos for every account — 2026-12-10
- **Sign-up** (shopper, business buyer, seller): an optional **Profile photo** at the top of "Your details". The photo is kept in the browser and uploaded right after the account is created; if that upload fails, the account is still created and the person is told to add the photo from Profile & security.
- **Cropping**: choosing a photo opens **Adjust your photo**. The photo is dragged up, down or sideways inside a circle guide and zoomed with the slider, the −/+ buttons, the mouse wheel, a pinch, or the keyboard (arrow keys to move, +/− to zoom). **Reset** starts again. The browser saves the square as a 512 × 512 JPEG; the server checks the bytes and re-encodes it to a 512 × 512 WebP (no metadata).
- **Change or remove later**: My account → **Profile & security** has a Profile photo card (upload, change, remove). Business buyers and sellers use the same page. The photo shows in the site header menu, the dashboard side menu (account, business, seller) and on the account overview; without one, the person's initials are shown.
- **Admin console**: account menu → **My profile** (`/admin/profile`, every staff member): photo, name, password and sign-in protection. The admin top bar shows the photo.
- Rules: JPEG, PNG or WebP, at least 96 × 96 px, at most 20 MB before cropping. One photo per person (a new one replaces and deletes the old file; two quick uploads still keep only one), at most 20 changes a day. The photo is deleted with the account and included in "Download my data". Staff with the media permission can take down an unsuitable photo in **Media library**; the person goes back to initials and is told why.
- API: `POST /api/auth/avatar` (raw image body), `DELETE /api/auth/avatar`; `avatarUrl` is part of the signed-in user. Migration `202612100001_profile_photo` (additive: `users.avatarUrl`, media kind `AVATAR`).
- Tests: `tests/profile-photo.test.js` (7), `tests/e2e/profile-photo.spec.js` (3: seller sign-up with crop, shopper add/change/remove, Admin's My profile).

## Seller flash deals and IBazzzar sales with a shared discount — 2026-12-11
Flash deals moved from the admin to the sellers, as on large marketplaces, with IBazzzar running its own sale events on top.

- **Seller deals** (Seller hub → **Deals**, and Our store → Store deals in the console): the store owner picks products, a discount (10%–90%) and a time (up to 7 days, starting within 30 days). The seller funds the whole discount: they are paid the deal price, and commission is on the deal price. Live at its start time; the seller can end it early (orders already placed keep their price). Staff can only pin it to the banner or stop it with a reason the seller sees.
- **IBazzzar sales** (Admin → Flash deals → IBazzzar sales): staff set the discount, **IBazzzar’s share of the discount** (e.g. 40%) and a **budget**, whether coupons stack, a banner picture and whether it is featured. Sellers see the terms and a worked example (₹1,000 → shopper pays ₹600, seller paid ₹760 before commission) and choose products to join; each product joins only after staff approve it. Once a seller has asked to join, the discount, split, start and coupon rule are fixed; the sale can only end earlier and the budget only grow (never below what is committed).
- **Money, to the paisa**: per unit, discount = ⌊price × % ⌋, IBazzzar’s share = ⌊discount × share⌋, the seller funds the rest, so the two always add up to the discount. Each order line keeps the deal, its whole discount and IBazzzar’s share (`order_items.promotionId`, `dealDiscountPaise`, `dealSupportPaise`). On delivery the seller’s ledger gets the sale at the deal price plus a separate **“IBazzzar sale support”** entry; commission is on both (the seller’s real sale value). GST is on what the shopper pays, the same as IBazzzar-funded coupons — **to confirm with the CA** (IBazzzar’s payment to the seller may count towards the seller’s taxable value).
- **Budget never overspent**: checkout adds IBazzzar’s share to the sale’s running total with one conditional update (live, and within budget), so two shoppers can’t spend the same rupee; the database also refuses a total above the budget or below zero. When what’s left can’t cover a line, the cart shows the normal price for it. Cancellations (unpaid expiry, customer, COD, seller) and returns give the share back; the **nightly check** (`deal-funding-check`, 04:00 IST) recomputes every sale’s share from the orders and notifies finance of any difference. Each sale’s page in the console shows the same check.
- **Returns now reverse exactly what was booked** for the returned units (sale at the pre-coupon price, IBazzzar’s support, and the commission on them; the last units back reverse whatever commission is left). This also fixes a gap with IBazzzar-funded coupons: before, a full return left the coupon’s value with the seller.
- **Honest discounts**: a product can be in one deal at a time; the discount is measured from the lowest selling price of the last 30 days (every price change is recorded by a database trigger, `listing_price_history`), so a price raised just before a deal is refused; while a product is in a live or scheduled deal its price and MRP can’t go up (lowering is fine); only live, in-stock products of an approved store take part.
- **Deals page**: while an IBazzzar sale is live it takes the banner (its picture, discount, countdown). Otherwise a slider of the best deals: ones staff pinned first, then the best-ranked, **one per seller**, only products with enough stock and no poor rating. Ranking: 35% discount (capped at 50%), 25% rating (weighted by number of reviews), 20% sales in 30 days, 10% stock, 10% seller reliability (parcels not cancelled in 90 days). Below: the live sale, **Live deals** with 10/30/50%+ and category filters, **Ending soon** (within 6 hours), coupons, and **Coming soon** with **Notify me** (an in-app notification when it starts; job `deal-reminders`). Cart lines say when coupons don’t apply to a sale item.
- **Rules** are editable in Admin → Flash deals → Rules (smallest/largest discount, longest deal, scheduling window, price look-back, stock needed, banner slides and its minimum rating/stock).
- Existing deals became IBazzzar sales funded fully by sellers with coupons allowed (as before). Migration `202612110001_seller_deals` (additive; applied to the development database).
- Tests: `tests/seller-deals.test.js` (15: the seller-funded and shared money to the paisa, partial returns, cancellation, two shoppers against one budget, coupons, the nightly check, every rule, banner and reminders), `tests/deals-pricing.test.js` updated, `tests/e2e/seller-deals.spec.js` (seller deal → IBazzzar sale → join → approve → Deals page banner).
- Review fixes (same day): a seller sees only their own sales in a shared IBazzzar sale; a product page, the Deals page and search show a sale price only while the sale's remaining budget covers IBazzzar's share of one unit (so no page shows a price the cart won't give); a line returned in parts refunds exactly its total (worked out on the running total); a return never refunds more than is still owed for the parcel after a staff refund, and the seller is never debited more than they were credited for it; the "last units back" commission rule counts units, not refund amounts. Only store owners see the deal actions (staff can look). Tests: `tests/seller-deals.test.js` now 17.

## "Buy now" checks out just that product — 2026-12-11
- **Buy now** on a product page opens `/checkout?buy=<listing>&qty=<n>` with only that product. The cart isn't touched: the product isn't added to it, the cart's coupon isn't applied, and after the order the cart keeps every item (the API takes `buyNow: true` and leaves the saved cart alone). The checkout says “Buying just this item. The N items in your cart stay there for later”, with a link to check out the whole cart instead. Sign-in from a Buy now checkout comes back to the same item.
- **Add to cart → Proceed to checkout** works as before: everything in the cart is ordered, and the ordered items leave the cart.
- Tests: `tests/buy-now.test.js`, `tests/e2e/buy-now.spec.js`.

## Store team roles and permissions (team feature, phase 1) — 2026-12-18
Store staff used to be one kind of "staff" who could do almost everything. Now every team member has a **role**, and what they can see and do follows it, on every request.

- **Built-in roles** in every store (created with the store by a database trigger; existing stores got them in the migration): **Manager** (everything except the bank account, payouts and the team), **Catalogue** (products, photos, prices, stock, deals), **Orders & packing** (orders, cancellations, returns), **Accounts** (sales, earnings, settlements, purchase orders; changes nothing), **Support** (answers business buyers, reads orders and reviews).
- **Permissions** (13, in `storePermissions`, `packages/shared`): see/edit products, change stock, run deals, see orders, pack and ship, cancel orders, handle returns, see/answer business buyers, see reviews, see money, edit store settings. Some bring another with them (editing products needs seeing them; answering buyers needs seeing their requests and the products to quote). The **bank account, payouts, the team and the store itself always stay with the owner** and are not in any role.
- **Owner controls** (Seller hub → **Team & roles**, `/seller/team`): invite with a role; change anyone's role from the team list; tick or untick what a built-in role may do (and **Reset** it); create **custom roles** (up to 20, unique names) and delete unused ones. Changes apply on the member's next click; they get a notification. Every change is in the audit log (`store.role-created/updated/deleted`, `seller.staff-role-changed`).
- **Members see only their part**: the Seller hub menu shows only allowed pages; a page outside the role says so; buttons they can't use aren't shown; the overview hides sales and earnings from roles without money access. The API refuses anything else with a plain message ("Your role in this store doesn't allow you to change products…").
- **Changed rules**: staff with a role allowing it can now run deals, see settlements, edit the store profile (Manager), which used to be owner-only. Existing staff became **Managers** (what they could do before, plus the store profile and money, which the owner can untick).
- API: `GET/POST /api/seller/roles`, `PATCH/DELETE /api/seller/roles/:id` (`{ reset: true }` restores a built-in role), `PATCH /api/seller/staff/:userId` `{ roleId }`, `POST /api/seller/staff` takes `roleId`. The signed-in user's stores carry `roleName` and `permissions`. Migration `202612180001_store_roles` (new `store_roles`, `seller_members.storeRoleId`; a staff member must have a role of the same store, enforced by the database).
- **Deploying**: the migration is safe to apply before the new code: staff added by older code without a role get the Manager role (a database trigger). Applied to the development database (shared with the live site) on 2026-12-18.
- **Notices reach the people who do the work**: store notices go to the owner and to members whose role handles them (a new order or cancellation → orders; a return → returns; quotation requests and purchase orders → business buyers; product reviews by IBazzzar → products; stock corrections → stock; deal changes → deals; payouts → money).
- Review fixes (same day): adding or editing a product needs the "edit products" permission (not just seeing them); the admin console's seller page shows each member's role name; a custom role can't be called "Owner"; on a phone the team list shows one card per person.
- Tests: `tests/store-roles.test.js` (14), `tests/e2e/store-role-pages.spec.js` (each of the five roles opens all 12 Seller hub pages: the menu lists exactly its pages, they work, and none asks for something the role may not do), the role matrix now checks every store route against a role holding only some permissions, `tests/e2e/store-team.spec.js` (invite with a role → limited menu → widen a role → custom role → move the member).

## Join a team from the emailed link (team feature, phase 2) — 2026-12-18
Joining a store team or a business account used to take five steps (sign up as a shopper, confirm the email, find the invitation, accept). Now the invitation email has a **join link** and it takes one.

- **The link** (`/join/<token>`): a secret 64-character token; only its sha256 is stored. It works for **7 days** (was 14), **once**, and **only for the invited email**. Sending it again ("Send again" on the team page, or inviting the same address again) makes a new link and the old one stops working; at most once a minute and 10 times in all. Withdrawing, declining or joining ends it. Join pages are never indexed and never pass the link on as a referrer.
- **The join page** shows the store or company, who invited, the role and what it allows (from the role's permissions), the email it's for and until when it works. Then, depending on who opens it:
  - **someone new**: name, mobile and password (the email is fixed) → **Create account and join** → signed in and in the Seller hub (or business area) with their role. The email counts as confirmed, because the link reached it;
  - **an account exists for that email**: **Sign in to join** (password + emailed code) → back on the page → **Join**;
  - **signed in to a different account**: told whose invitation it is and asked to sign out; nothing joins (a forwarded link doesn't let a stranger in);
  - **already on the team / used / expired / withdrawn**: a plain explanation;
  - **Not for me** declines it; the owner is told.
- The invitation still also waits in the person's account (My account → invitations), as before.
- API: `GET /api/invitations/:token`, `POST /api/invitations/:token/join` (new account), `POST /api/invitations/:token/accept` (signed in), `POST /api/invitations/:token/decline`, `POST /api/seller/invitations/:id/resend`, `POST /api/business/invitations/:id/resend`. Migration `202612180002_invite_links` (additive: `tokenHash`, `sentAt`, `sends`; applied to the development database).
- Tests: `tests/invitation-links.test.js` (13: new person, existing account, forwarded link, form checks, resend replaces the link, expiry, withdrawal, decline, business teams), `tests/e2e/join-link.spec.js` (new person joins from the link; existing account signs in and joins; a different account is asked to sign out; Send again replaces the link).

## Team page: last active, details, pause (team feature, phase 3) — 2026-12-19
- **Last active**: the team list shows when each member last worked in that store or business account (recorded at most every 5 minutes; visits elsewhere on IBazzzar don't count, and the owner isn't tracked).
- **Pause / Resume** (owner only, store and business teams): a paused member keeps their role and their own account but can't open the team, from their next request, until resumed. They see "Your team access is paused" in the hub and on My account, and get no notices about the team's work meanwhile. The owner can't be paused (also a database rule).
- **Details** (store teams): contact, role and what it allows, joined, invited by, last active, who paused them.
- People are now **told** when they are paused, resumed or removed, and when a business role changes. Removing someone also moves their open sessions off the team.
- Phase 2 review fix: inviting the same address again now obeys the 10-send limit, like "Send again".
- API: `GET /api/seller/staff/:userId`, `POST /api/seller/staff/:userId/pause|resume`, `POST /api/business/members/:userId/pause|resume`; the signed-in user carries `pausedTeams`. Migration `202612180003_team_member_status` (additive: `pausedAt`, `pausedBy`, `lastActiveAt` on both member tables). Applied on 2026-12-19 to the database shared with the live site; any other database needs it before the new code runs. Older code ignores a pause.
- Tests: `tests/team-members.test.js` (7), `tests/e2e/store-team.spec.js` (details, pause, resume).

## Activity log (team feature, phase 4) — 2026-12-19
The owner of a store (**Team & roles → Activity log**) or business account (**Team & settings → Activity log**) sees who did what and when, in plain words, with the value **before and after** ("Price: ₹500 → ₹450").

- **What is listed**: products and prices, stock, deals, orders, returns, quotations and purchase orders, team and roles, store or company settings. Filters: person (also people who have left), kind of activity, dates; 25 per page; **Download (CSV)** gives the same filtered entries (up to 10,000). A member's Details has "See what they did".
- **Owner only**, own team only. IBazzzar staff actions on a store are not listed and their names never appear. Bank changes show the last four digits only. Message texts and IP addresses are not shown.
- **How entries get there**: `requireSeller`/`requireBusiness` run the request "in the team" (`inTeam`, `lib/audit.js`), so every `audit()` call made there is tagged with that store or company. A new action needs a sentence in `services/activity.js`; a test fails if a seller or business action has none.
- Entries from before this have no before/after values; the migration tagged those made by people still on the team who aren't IBazzzar staff.
- **Open tabs** (found while testing phase 3): the web app now sends which store or company a page shows (`X-Store-Id`, `X-Organization-Id`). Someone in two stores who is paused or removed from one gets "You no longer have access to this store" in an open tab; before, the change could land in their other store. Switching teams also reloads the page's data (`components/team-scope.tsx`).
- Purchase-order approve/reject routes are now written out one by one, so the role matrix test covers them too.
- API: `GET /api/seller/activity`, `GET /api/business/activity` (`person`, `group`, `from`, `to`, `page`, `format=csv`). Migration `202612190001_team_activity` (`audit_logs.storeId`, `organizationId`, two indexes, tagging of earlier entries).
- Tests: `tests/team-activity.test.js` (14), `tests/e2e/store-team.spec.js`.

## Business roles and spending limits (team feature, phase 5) — 2026-12-19
- **Roles** (`orgRoles`, `orgPermissions` in `packages/shared`): **Owner**; **Admin** (buys, approves, runs the team, departments and addresses); **Approver**; **Buyer**; **Finance** (sees orders, dues, statements and spending, gets payment reminders, can't buy). An Admin can't add, change, pause or remove the owner or another Admin, change their own role or limits, set the company's approval limit or read the activity log; those stay with the owner.
- **Spending limits** per member (`services/org-limits.js`), both optional, none by default: **per order** and **per month** (India time).
  - A quotation accepted above a limit becomes a purchase order that waits for approval, even under the company's automatic limit. Once approved, it can be ordered.
  - A wholesale **cart** order above a limit is refused: it has no approval step. Personal orders don't count.
  - The month counts orders that aren't cancelled plus approved purchase orders not ordered yet. The member's row is locked while checking, so two purchases at once can't both fit.
  - The per-order limit is also the most an Approver or Admin can approve. Only people who can approve the amount are notified.
  - Limits can be set when inviting (shown on the join page). Only the member and those who manage the team see them; sellers never see why a purchase needed approval.
- Company approval limit ₹0 still means every purchase order needs approval. It doesn't apply to wholesale cart orders, as before; use member limits for those.
- Fixed: the business overview sent the delivery address of teammates' orders to every member; a role without ordering rights could still place a wholesale cart order.
- API: `POST /api/business/members` and `PATCH /api/business/members/:userId` take `role`, `orderLimitPaise`, `monthlyLimitPaise` (null removes). Migration `202612190002_business_roles` (additive).
- **Deploying**: code from before this doesn't know the new roles and fails for anyone who has one. On a database shared with the live site, don't give anyone Admin or Finance until the new code is live there.
- Tests: `tests/business-roles.test.js` (11), role matrix (now with Admin and Finance), `tests/e2e/team-invitations.spec.js`, `tests/e2e/role-pages.spec.js`.

## Inviting IBazzzar's staff by email (team feature, phase 6) — 2026-12-19
The Admin invites people to Operations, Finance or Support from **Staff and permissions** (`/admin/staff`), instead of asking them to sign up as a shopper and then granting roles from their customer page (which still works).

- **Stricter than store invitations**, because staff see customers' details and move money (`services/staff-invitations.js`, its own table and link `/join/staff/<token>`):
  - only the Admin sends, resends or withdraws; the **Admin role can't be offered** (the API and the database refuse it);
  - the link works for **3 days**, once, for the invited email only; at most once a minute and 10 times in all; it ends if its sender is no longer the Admin;
  - **the link never opens the console.** Accepting gives the roles and ends every session of the account; the person then signs in with their password and the emailed code. A leaked link is useless without the inbox.
- Someone new creates their account on the page; someone with an account signs in and accepts; a different account is asked to sign out; "Not for me" declines and the Admin is told.
- **Staff list**: on the staff since, last active, Change roles, Remove. People are now told by email and notification when their staff roles change or end; saving the same roles no longer signs them out.
- The "create account" form is shared with the store/business join page (`components/join-account-form.tsx`), which now also says what to do if the account came from a guest order (use Forgot password).
- API: `POST /api/admin/staff/invitations`, `POST /api/admin/staff/invitations/:id/resend`, `DELETE /api/admin/staff/invitations/:id`, `GET /api/staff-invitations/:token` and `POST …/join|accept|decline`. Migration `202612200001_staff_invitations` (a new table only).
- Tests: `tests/staff-invitations.test.js`, `tests/e2e/staff-invite.spec.js`.

## Handing over ownership, co-owners, and bank account protection (team feature, phase 7) — 2026-12-19
- **Hand over ownership** of a store (Team & roles) or business account (Team & settings), `services/ownership.js`: the owner chooses a team member and enters their password; enters the 6-digit code emailed to them (10 minutes, 5 tries); the other person accepts within 3 days with their own password (My account). Only then does it change hands. The previous owner becomes Manager (store) or Admin (business) and can leave. The owner can cancel until it is accepted; changing or resetting their password cancels it too, and an offer from a suspended owner or of a suspended store can't be accepted. Both are emailed; staff who approve sellers are told. Not again within 48 hours.
- It changes who runs the account, not the registered business (legal name, GSTIN, PAN).
- After a store changes hands, **no payout for 48 hours** (`seller_stores.payoutHoldUntil`) and the **bank account must be verified again**. Verifying it, or releasing a finance hold, doesn't shorten the wait.
- **Co-owners** (store, at most 3; the owner adds them from a member's Details, with their password): everything in the store including the team, roles and activity log, but not the bank account, handing the store over, or acting on the owner or another co-owner. Ending it puts them back in their earlier role. Business accounts use the Admin role.
- **Bank account**: adding or changing it now needs the owner's password; the owner and co-owners are emailed; replacing an existing account stops payouts for 48 hours.
- New-device sign-in alerts by email already existed for every account (`tests/devices.test.js`).
- If an owner loses their account or can't be reached, there is no self-service way to move ownership; it needs a support process.
- API: `GET/POST /api/seller/ownership`, `POST …/:id/confirm`, `DELETE …/:id` (the same under `/api/business`); `GET /api/account/ownership`, `POST …/:id/accept|decline`; `POST/DELETE /api/seller/staff/:userId/co-owner`; `PUT /api/seller/payout-account` takes `password`. Migration `202612200002_ownership` (additive).
- Tests: `tests/ownership.test.js` (14), the role matrix (now with a co-owner), `tests/e2e/ownership.spec.js`.

## Review across all seven team phases — 2026-12-19
Each phase had passed its own tests; these gaps were between them (`tests/team-offboarding.test.js` failed on all of them before the fixes):
- **A company's orders belong to the company** (`services/org-access.js`): someone who left, was removed or is paused can no longer open, cancel, return or list its orders. The owner and Admins take over the orders of people who are gone; orders of people still on the team stay with them.
- **News about the company's buying** (quotations, purchase orders, parcels, refunds, due dates) goes to the owner and Admins once the buyer is gone, not to the former buyer.
- **Invitations end with their sender**: when a business Admin or store co-owner is removed, leaves or loses that place, the invitations they sent stop working. Pausing someone doesn't end them.
- **Opening invitation links** no longer counts towards the sign-in limit of everyone at the same address (its own limit: 100 in 15 minutes).
- The business activity log now lists cancelling an unpaid order and asking for a return.
- The password box on both sign-in pages is tied to its label (screen readers, clicking the label).
