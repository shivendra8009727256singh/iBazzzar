// Flash deals and IBazzzar sale events (rules: services/deals.js; money: services/pricing.js and services/orders.js).
//
// Sellers: /api/seller/deals (and IBazzzar's own store at /api/admin/store/deals) — run deals on their own products and
// ask to join IBazzzar's sale events. Staff: /api/admin/promotions — organise events, approve products, stop a deal,
// pin deals to the Deals page banner, see what each event cost. Shoppers: /api/deals and "Notify me".
import { z } from 'zod';
import { DomainError, dealSplit, money } from '../../../../packages/shared/src/index.js';
import { uuid } from '../../../../packages/validation/src/index.js';
import { requireAuth, requireStaff } from '../http/middleware.js';
import { transaction, toPaise, Prisma } from '../lib/db.js';
import { audit, changed, notify, notifyStoreOwners } from '../lib/audit.js';
import { getSetting, putSetting } from '../services/settings.js';
import { loadListings, publicListing } from '../services/catalog.js';
import { staffWith } from '../services/permissions.js';
import { checkDealTerms, checkDealProducts, dealState, openDealWhere, supportFromOrders } from '../services/deals.js';

const m = toPaise;
const iso = z.iso.datetime({ offset: true });
const reason = z.string().trim().min(5, 'Please give a short reason (at least 5 characters)').max(300);
const bps = z.number().int();

const productOf = (l) => ({
  listingId: l.id, name: l.variant.product.name, variantLabel: l.variant.label, image: l.variant.product.media?.[0]?.url ?? null,
  pricePaise: m(l.pricePaise), stock: (l.inventory ?? []).reduce((s, b) => s + b.onHand - b.reserved, 0),
});
const itemInclude = { listing: { include: { inventory: true, store: { select: { id: true, name: true } }, variant: { select: { label: true, product: { select: { name: true, media: { take: 1, orderBy: { sortOrder: 'asc' }, select: { url: true } } } } } } } } };

/** Sales a deal brought in, from the orders themselves (cancelled parcels left out); for one store only if given. */
async function dealSales(db, promotionIds, storeId = null) {
  if (!promotionIds.length) return new Map();
  const store = storeId ? Prisma.sql`AND so."storeId" = ${storeId}::uuid` : Prisma.empty;
  const rows = await db.$queryRaw`
    SELECT oi."promotionId" AS id, COUNT(DISTINCT oi."orderId")::int AS orders, COALESCE(SUM(oi.quantity), 0)::int AS units,
           COALESCE(SUM(oi."lineTotalPaise"), 0)::bigint AS sales, COALESCE(SUM(oi."dealDiscountPaise"), 0)::bigint AS discount,
           COALESCE(SUM(oi."dealSupportPaise"), 0)::bigint AS support
      FROM order_items oi JOIN seller_orders so ON so.id = oi."sellerOrderId" JOIN orders o ON o.id = oi."orderId"
     WHERE oi."promotionId" = ANY(${promotionIds}::uuid[]) AND so.status <> 'CANCELLED' AND o.status NOT IN ('CANCELLED', 'AWAITING_PAYMENT') ${store}
     GROUP BY oi."promotionId"`;
  return new Map(rows.map((r) => [r.id, { orders: r.orders, units: r.units, salesPaise: Number(r.sales), discountPaise: Number(r.discount), supportPaise: Number(r.support) }]));
}

const notifyDealStaff = async (db, message) => { for (const id of await staffWith(db, 'promotions.manage')) await notify(db, id, message); };
const when = (d) => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const split = (shareBps) => `you fund ${(10000 - shareBps) / 100}% of the discount, IBazzzar funds ${shareBps / 100}%`;

// ───────────── Sellers (and IBazzzar's own store) ─────────────

const sellerDealSchema = z.object({
  name: z.string().trim().min(3, 'Give the deal a name (at least 3 characters)').max(80),
  description: z.string().trim().max(200).optional().default(''),
  discountBps: bps.min(100).max(9000),
  startsAt: iso, endsAt: iso,
  listingIds: z.array(uuid).min(1, 'Choose at least one product').max(100),
});

export function mountStoreDealRoutes(app, { prisma }, { base, can }) {
  /** My deals, and IBazzzar's sale events I can join. */
  app.get(`${base}/deals`, can('deals.manage'), async (req, res) => {
    const now = new Date();
    const [rules, mine, events] = await Promise.all([
      getSetting(prisma, 'deals'),
      prisma.promotion.findMany({ where: { kind: 'SELLER', storeId: req.storeId }, orderBy: { startsAt: 'desc' }, take: 100, include: { items: { include: itemInclude } } }),
      prisma.promotion.findMany({ where: { kind: 'EVENT', stoppedAt: null, endsAt: { gt: now } }, orderBy: { startsAt: 'asc' }, include: { items: { where: { listing: { storeId: req.storeId } }, include: itemInclude } } }),
    ]);
    // A seller sees only their own sales, also in an IBazzzar sale shared with other sellers.
    const sales = await dealSales(prisma, [...mine, ...events].map((p) => p.id), req.storeId);
    const view = (p) => ({
      id: p.id, kind: p.kind, name: p.name, description: p.description, discountBps: p.discountBps, startsAt: p.startsAt, endsAt: p.endsAt,
      state: dealState(p, now), stopReason: p.stopReason, allowCoupons: p.allowCoupons, bannerUrl: p.bannerUrl,
      sellerShareBps: 10000 - p.platformShareBps, platformShareBps: p.platformShareBps,
      products: p.items.map((i) => ({ ...productOf(i.listing), status: i.status, note: i.note, dealPricePaise: dealSplit(m(i.listing.pricePaise), p.discountBps).dealPricePaise })),
      sales: sales.get(p.id) ?? { orders: 0, units: 0, salesPaise: 0, discountPaise: 0, supportPaise: 0 },
    });
    res.json({
      rules: { minDiscountBps: rules.sellerMinDiscountBps, maxDiscountBps: rules.maxDiscountBps, maxDays: rules.sellerMaxDays, maxStartAheadDays: rules.maxStartAheadDays, lookbackDays: rules.priceLookbackDays },
      deals: mine.map(view),
      events: events.map(view),
    });
  });

  /** A new deal on my products. Live from its start time; I fund the whole discount. */
  app.post(`${base}/deals`, can('deals.manage'), async (req, res) => {
    const input = sellerDealSchema.parse(req.body);
    const deal = await transaction(prisma, async (tx) => {
      await checkDealTerms(tx, { kind: 'SELLER', ...input });
      // One deal change per store at a time, so two quick requests can't put the same product in two deals.
      await tx.$queryRaw`SELECT id FROM seller_stores WHERE id = ${req.storeId}::uuid FOR NO KEY UPDATE`;
      await checkDealProducts(tx, { ...input, storeId: req.storeId });
      const p = await tx.promotion.create({
        data: {
          kind: 'SELLER', storeId: req.storeId, name: input.name, description: input.description, discountBps: input.discountBps,
          startsAt: new Date(input.startsAt), endsAt: new Date(input.endsAt), allowCoupons: true, createdBy: req.user.id,
          items: { create: [...new Set(input.listingIds)].map((listingId) => ({ listingId, status: 'APPROVED', requestedBy: req.user.id })) },
        },
      });
      await audit(tx, { actorId: req.user.id, action: 'deal.created', entityType: 'promotion', entityId: p.id, metadata: { storeId: req.storeId, discountBps: input.discountBps, products: input.listingIds.length } });
      return p;
    });
    res.status(201).json({ deal: { id: deal.id, state: dealState(deal) } });
  });

  /** Changes a deal that hasn't started yet. */
  app.patch(`${base}/deals/:id`, can('deals.manage'), async (req, res) => {
    const id = uuid.parse(req.params.id);
    const input = sellerDealSchema.parse(req.body);
    await transaction(prisma, async (tx) => {
      await tx.$queryRaw`SELECT id FROM seller_stores WHERE id = ${req.storeId}::uuid FOR NO KEY UPDATE`;
      const p = await tx.promotion.findUnique({ where: { id }, include: { items: { select: { listingId: true } } } });
      if (!p || p.kind !== 'SELLER' || p.storeId !== req.storeId) throw new DomainError('Deal not found', 404);
      if (dealState(p) !== 'SCHEDULED') throw new DomainError('Only a deal that hasn’t started can be changed. End it and create a new one instead.', 409);
      await checkDealTerms(tx, { kind: 'SELLER', ...input });
      await checkDealProducts(tx, { ...input, storeId: req.storeId, excludePromotionId: id });
      await tx.promotionItem.deleteMany({ where: { promotionId: id } });
      await tx.promotion.update({
        where: { id },
        data: {
          name: input.name, description: input.description, discountBps: input.discountBps, startsAt: new Date(input.startsAt), endsAt: new Date(input.endsAt),
          items: { create: [...new Set(input.listingIds)].map((listingId) => ({ listingId, status: 'APPROVED', requestedBy: req.user.id })) },
        },
      });
      await audit(tx, { actorId: req.user.id, action: 'deal.updated', entityType: 'promotion', entityId: id, metadata: { changes: changed(
        { name: p.name, description: p.description, discountBps: p.discountBps, startsAt: p.startsAt, endsAt: p.endsAt, products: p.items.map((i) => i.listingId).sort() },
        { name: input.name, description: input.description, discountBps: input.discountBps, startsAt: new Date(input.startsAt), endsAt: new Date(input.endsAt), products: [...new Set(input.listingIds)].sort() },
      ).map((c) => (c.field === 'products' ? { ...c, from: c.from.length, to: c.to.length } : c)) } });
    });
    res.json({ ok: true });
  });

  /** Ends a live deal now, or cancels one that hasn't started. Orders already placed keep their price. */
  app.post(`${base}/deals/:id/end`, can('deals.manage'), async (req, res) => {
    const id = uuid.parse(req.params.id);
    const p = await prisma.promotion.findUnique({ where: { id } });
    if (!p || p.kind !== 'SELLER' || p.storeId !== req.storeId) throw new DomainError('Deal not found', 404);
    const state = dealState(p);
    if (state === 'SCHEDULED') await prisma.promotion.delete({ where: { id } });
    else if (state === 'LIVE') await prisma.promotion.update({ where: { id }, data: { endsAt: new Date() } });
    else throw new DomainError('This deal has already ended', 409);
    await audit(prisma, { actorId: req.user.id, action: state === 'SCHEDULED' ? 'deal.cancelled' : 'deal.ended-early', entityType: 'promotion', entityId: id, metadata: { subject: p.name } });
    res.json({ ok: true, removed: state === 'SCHEDULED' });
  });

  /** Asks to put products in an IBazzzar sale event, on the event's terms (shown to the seller first). */
  app.post(`${base}/events/:id/join`, can('deals.manage'), async (req, res) => {
    const id = uuid.parse(req.params.id);
    const { listingIds } = z.object({ listingIds: z.array(uuid).min(1, 'Choose at least one product').max(100) }).parse(req.body);
    const event = await transaction(prisma, async (tx) => {
      await tx.$queryRaw`SELECT id FROM seller_stores WHERE id = ${req.storeId}::uuid FOR NO KEY UPDATE`;
      const p = await tx.promotion.findUnique({ where: { id } });
      if (!p || p.kind !== 'EVENT') throw new DomainError('Sale not found', 404);
      if (!['SCHEDULED', 'LIVE'].includes(dealState(p))) throw new DomainError('This sale isn’t taking part requests', 409);
      await checkDealProducts(tx, { listingIds, storeId: req.storeId, startsAt: p.startsAt > new Date() ? p.startsAt : new Date(), endsAt: p.endsAt, discountBps: p.discountBps, excludePromotionId: id });
      for (const listingId of new Set(listingIds)) {
        await tx.promotionItem.upsert({
          where: { promotionId_listingId: { promotionId: id, listingId } },
          create: { promotionId: id, listingId, status: 'PENDING', requestedBy: req.user.id },
          update: { status: 'PENDING', requestedBy: req.user.id, decidedBy: null, decidedAt: null, note: null },
        });
      }
      await audit(tx, { actorId: req.user.id, action: 'deal.join-requested', entityType: 'promotion', entityId: id, metadata: { storeId: req.storeId, products: listingIds.length } });
      await notifyDealStaff(tx, { title: 'Products waiting for a sale', body: `${req.store.name} asked to add ${listingIds.length} product${listingIds.length === 1 ? '' : 's'} to “${p.name}”.`, link: '/admin/promotions' });
      return p;
    });
    res.status(201).json({ ok: true, event: event.id });
  });

  /** Takes a product back out of an event: any time while waiting, or before the sale starts. */
  app.post(`${base}/events/:id/withdraw`, can('deals.manage'), async (req, res) => {
    const id = uuid.parse(req.params.id);
    const { listingId } = z.object({ listingId: uuid }).parse(req.body);
    const item = await prisma.promotionItem.findUnique({ where: { promotionId_listingId: { promotionId: id, listingId } }, include: { promotion: true, listing: { select: { storeId: true } } } });
    if (!item || item.listing.storeId !== req.storeId || item.promotion.kind !== 'EVENT') throw new DomainError('Product not found in this sale', 404);
    const state = dealState(item.promotion);
    if (item.status === 'APPROVED' && state !== 'SCHEDULED') throw new DomainError('The sale has started with this product. Please contact seller support to take it out.', 409);
    if (!['PENDING', 'APPROVED'].includes(item.status)) throw new DomainError('This product isn’t in the sale', 409);
    await prisma.promotionItem.update({ where: { promotionId_listingId: { promotionId: id, listingId } }, data: { status: 'WITHDRAWN', decidedAt: new Date() } });
    await audit(prisma, { actorId: req.user.id, action: 'deal.withdrawn', entityType: 'promotion', entityId: id, metadata: { listingId } });
    res.json({ ok: true });
  });
}

// ───────────── Staff, shoppers and the Deals page ─────────────

const eventSchema = z.object({
  name: z.string().trim().min(3).max(80),
  description: z.string().trim().min(5).max(300),
  discountBps: bps.min(100).max(9000),
  startsAt: iso, endsAt: iso,
  platformShareBps: bps.min(0).max(10000),
  budgetPaise: z.number().int().min(100).max(10_000_000_000).nullable().optional(),
  allowCoupons: z.boolean().default(false),
  bannerUrl: z.string().trim().max(300).regex(/^(\/api\/media\/[0-9a-f-]{36}\.webp|https:\/\/[^\s]+)$/, 'Upload the banner picture here').nullable().optional(),
  pinned: z.boolean().optional(),
  /** IBazzzar's own store can put its products straight in. Other sellers join themselves. */
  listingIds: z.array(uuid).max(200).optional(),
}).refine((e) => !e.platformShareBps || (e.budgetPaise ?? 0) > 0, { message: 'Set a budget for IBazzzar’s share', path: ['budgetPaise'] });

const rulesSchema = z.object({
  sellerMinDiscountBps: bps.min(100).max(9000), maxDiscountBps: bps.min(100).max(9000), sellerMaxDays: z.number().int().min(1).max(31),
  maxStartAheadDays: z.number().int().min(1).max(90), priceLookbackDays: z.number().int().min(7).max(90), minStock: z.number().int().min(1).max(1000),
  heroSlots: z.number().int().min(1).max(8), heroMinRating: z.number().min(0).max(5), heroMinStock: z.number().int().min(1).max(1000),
}).partial();

/** IBazzzar's own store: its products can be added to an event directly. */
async function ownStoreId(db) { return (await db.sellerStore.findUnique({ where: { platformStore: true }, select: { id: true } }))?.id ?? null; }

export function registerDeals(app, ctx) {
  const { prisma } = ctx;
  const promos = requireStaff('promotions.manage');

  // ── Staff ──
  app.get('/api/admin/promotions', promos, async (req, res) => {
    const now = new Date();
    const kind = z.enum(['SELLER', 'EVENT']).optional().parse(req.query.kind || undefined);
    const rows = await prisma.promotion.findMany({
      where: kind ? { kind } : {}, orderBy: { startsAt: 'desc' }, take: 300,
      include: { store: { select: { name: true } }, items: { select: { status: true } } },
    });
    const sales = await dealSales(prisma, rows.map((p) => p.id));
    res.json({
      rules: await getSetting(prisma, 'deals'),
      promotions: rows.map((p) => ({
        id: p.id, kind: p.kind, name: p.name, description: p.description, discountBps: p.discountBps, startsAt: p.startsAt, endsAt: p.endsAt,
        state: dealState(p, now), active: p.active, pinned: p.pinned, seller: p.store?.name ?? null, stopReason: p.stopReason,
        platformShareBps: p.platformShareBps, allowCoupons: p.allowCoupons, bannerUrl: p.bannerUrl,
        budgetPaise: p.budgetPaise == null ? null : m(p.budgetPaise), committedPaise: m(p.committedPaise),
        items: p.items.filter((i) => i.status === 'APPROVED').length, pending: p.items.filter((i) => i.status === 'PENDING').length,
        sales: sales.get(p.id) ?? { orders: 0, units: 0, salesPaise: 0, discountPaise: 0, supportPaise: 0 },
      })),
    });
  });

  /** One deal: its products and requests, and what it cost — the running total checked against the orders. */
  app.get('/api/admin/promotions/:id', promos, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const p = await prisma.promotion.findUnique({ where: { id }, include: { store: { select: { name: true } }, items: { include: itemInclude, orderBy: { createdAt: 'asc' } } } });
    if (!p) throw new DomainError('Deal not found', 404);
    const [orders, sales] = await Promise.all([supportFromOrders(prisma, id), dealSales(prisma, [id])]);
    const committed = m(p.committedPaise);
    res.json({
      promotion: {
        id: p.id, kind: p.kind, name: p.name, description: p.description, discountBps: p.discountBps, startsAt: p.startsAt, endsAt: p.endsAt,
        state: dealState(p), active: p.active, pinned: p.pinned, seller: p.store?.name ?? null, stopReason: p.stopReason,
        platformShareBps: p.platformShareBps, allowCoupons: p.allowCoupons, bannerUrl: p.bannerUrl, budgetPaise: p.budgetPaise == null ? null : m(p.budgetPaise),
      },
      products: p.items.map((i) => ({ ...productOf(i.listing), seller: i.listing.store.name, status: i.status, note: i.note, requestedAt: i.createdAt, dealPricePaise: dealSplit(m(i.listing.pricePaise), p.discountBps).dealPricePaise })),
      money: {
        sales: sales.get(id) ?? { orders: 0, units: 0, salesPaise: 0, discountPaise: 0, supportPaise: 0 },
        committedPaise: committed, fromOrdersPaise: orders.spentPaise, matches: committed === orders.spentPaise,
        budgetLeftPaise: p.budgetPaise == null ? null : m(p.budgetPaise) - committed,
      },
    });
  });

  /** A new IBazzzar sale event. */
  app.post('/api/admin/promotions', promos, async (req, res) => {
    const input = eventSchema.parse(req.body);
    const p = await transaction(prisma, async (tx) => {
      await checkDealTerms(tx, { kind: 'EVENT', ...input });
      const own = input.listingIds?.length ? await ownStoreId(tx) : null;
      if (input.listingIds?.length) await checkDealProducts(tx, { ...input, storeId: own ?? '00000000-0000-0000-0000-000000000000' });
      const created = await tx.promotion.create({
        data: {
          kind: 'EVENT', name: input.name, description: input.description, discountBps: input.discountBps, startsAt: new Date(input.startsAt), endsAt: new Date(input.endsAt),
          platformShareBps: input.platformShareBps, budgetPaise: input.platformShareBps ? input.budgetPaise : (input.budgetPaise ?? null), allowCoupons: input.allowCoupons,
          bannerUrl: input.bannerUrl ?? null, pinned: input.pinned ?? false, createdBy: req.user.id,
          items: { create: (input.listingIds ?? []).map((listingId) => ({ listingId, status: 'APPROVED', requestedBy: req.user.id, decidedBy: req.user.id, decidedAt: new Date() })) },
        },
      });
      await audit(tx, { actorId: req.user.id, action: 'promotion.created', entityType: 'promotion', entityId: created.id, metadata: { discountBps: input.discountBps, platformShareBps: input.platformShareBps, budgetPaise: input.budgetPaise ?? null } });
      return created;
    });
    res.status(201).json({ promotion: { id: p.id, state: dealState(p) } });
  });

  /**
   * Changes a deal. Seller deals: pin or unpin only (stop one with /stop). Events: everything until a seller has asked
   * to join; after that the discount, split and times sellers agreed to are fixed, except ending earlier and a bigger
   * budget. Pause/resume, pin, description and banner can change at any time.
   */
  app.patch('/api/admin/promotions/:id', promos, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const input = z.object({
      active: z.boolean(), pinned: z.boolean(), name: z.string().trim().min(3).max(80), description: z.string().trim().min(5).max(300),
      discountBps: bps.min(100).max(9000), startsAt: iso, endsAt: iso, platformShareBps: bps.min(0).max(10000),
      budgetPaise: z.number().int().min(100).max(10_000_000_000).nullable(), allowCoupons: z.boolean(),
      bannerUrl: z.string().trim().max(300).regex(/^(\/api\/media\/[0-9a-f-]{36}\.webp|https:\/\/[^\s]+)$/, 'Upload the banner picture here').nullable(),
    }).partial().parse(req.body);
    await transaction(prisma, async (tx) => {
      await tx.$queryRaw`SELECT id FROM promotions WHERE id = ${id}::uuid FOR UPDATE`;
      const p = await tx.promotion.findUnique({ where: { id }, include: { items: { select: { status: true, listing: { select: { storeId: true } } } } } });
      if (!p) throw new DomainError('Deal not found', 404);
      const state = dealState(p);
      if (['ENDED', 'STOPPED'].includes(state)) throw new DomainError('This deal is over and can’t be changed', 409);
      const keys = Object.keys(input);
      if (p.kind === 'SELLER' && keys.some((k) => k !== 'pinned')) throw new DomainError('A seller’s deal is theirs to change. You can pin it, or stop it with a reason.', 409);
      const joined = p.items.some((i) => ['PENDING', 'APPROVED'].includes(i.status));
      const locked = ['discountBps', 'platformShareBps', 'startsAt', 'allowCoupons'].filter((k) => k in input);
      if (joined && locked.length) throw new DomainError('Sellers have joined on these terms, so the discount, IBazzzar’s share, start time and coupon rule can’t change now.', 409);
      if (joined && input.endsAt && new Date(input.endsAt) > p.endsAt) throw new DomainError('Sellers have joined until the current end time. The sale can end earlier, not later.', 409);
      const next = { discountBps: input.discountBps ?? p.discountBps, startsAt: input.startsAt ?? p.startsAt.toISOString(), endsAt: input.endsAt ?? p.endsAt.toISOString() };
      if (['discountBps', 'startsAt', 'endsAt'].some((k) => k in input)) await checkDealTerms(tx, { kind: 'EVENT', ...next, editing: state !== 'SCHEDULED' || !('startsAt' in input) });
      const share = input.platformShareBps ?? p.platformShareBps;
      const budget = 'budgetPaise' in input ? input.budgetPaise : (p.budgetPaise == null ? null : m(p.budgetPaise));
      if (share && !budget) throw new DomainError('Set a budget for IBazzzar’s share', 400, { budgetPaise: 'Required when IBazzzar pays a share' });
      if (budget != null && budget < m(p.committedPaise)) throw new DomainError(`${money(m(p.committedPaise))} is already committed to orders, so the budget can’t be lower than that`, 409, { budgetPaise: 'Below what is already committed' });
      const data = { ...input };
      for (const k of ['startsAt', 'endsAt']) if (data[k]) data[k] = new Date(data[k]);
      await tx.promotion.update({ where: { id }, data });
      await audit(tx, { actorId: req.user.id, action: 'promotion.updated', entityType: 'promotion', entityId: id, metadata: input });
      if (joined && (input.endsAt || input.active === false)) {
        for (const storeId of new Set(p.items.map((i) => i.listing.storeId))) {
          await notifyStoreOwners(tx, storeId, { title: `“${p.name}” changed`, body: input.active === false ? 'IBazzzar paused this sale for now. Your products are back to their normal price.' : `The sale now ends ${when(input.endsAt)}.`, link: '/seller/deals' }, { permission: 'deals.manage' });
        }
      }
    });
    res.json({ ok: true });
  });

  /** Stops a deal now (an event, or a seller's deal that breaks the rules). Orders already placed keep their price. */
  app.post('/api/admin/promotions/:id/stop', promos, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const { reason: why } = z.object({ reason }).parse(req.body);
    await transaction(prisma, async (tx) => {
      const p = await tx.promotion.findUnique({ where: { id }, include: { items: { select: { listing: { select: { storeId: true } } } } } });
      if (!p) throw new DomainError('Deal not found', 404);
      if (['ENDED', 'STOPPED'].includes(dealState(p))) throw new DomainError('This deal is already over', 409);
      await tx.promotion.update({ where: { id }, data: { stoppedAt: new Date(), stoppedBy: req.user.id, stopReason: why, pinned: false } });
      const stores = p.kind === 'SELLER' ? [p.storeId] : [...new Set(p.items.map((i) => i.listing.storeId))];
      for (const storeId of stores) await notifyStoreOwners(tx, storeId, { title: `IBazzzar stopped “${p.name}”`, body: why, link: '/seller/deals' }, { permission: 'deals.manage' });
      await audit(tx, { actorId: req.user.id, action: 'promotion.stopped', entityType: 'promotion', entityId: id, metadata: { reason: why } });
    });
    res.json({ ok: true });
  });

  /** Approves or declines a seller's request to put a product in an event. */
  app.post('/api/admin/promotions/:id/items/:listingId', promos, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const listingId = uuid.parse(req.params.listingId);
    const input = z.object({ decision: z.enum(['APPROVED', 'REJECTED']), note: z.string().trim().max(300).optional() })
      .refine((d) => d.decision === 'APPROVED' || (d.note?.length ?? 0) >= 5, { message: 'Tell the seller why (at least 5 characters)', path: ['note'] }).parse(req.body);
    await transaction(prisma, async (tx) => {
      await tx.$queryRaw`SELECT id FROM promotions WHERE id = ${id}::uuid FOR UPDATE`;
      const item = await tx.promotionItem.findUnique({ where: { promotionId_listingId: { promotionId: id, listingId } }, include: { promotion: true, listing: { select: { storeId: true, variant: { select: { product: { select: { name: true } } } } } } } });
      if (!item || item.promotion.kind !== 'EVENT') throw new DomainError('Request not found', 404);
      if (item.status !== 'PENDING') throw new DomainError('This request has already been decided', 409);
      const p = item.promotion;
      if (!['SCHEDULED', 'LIVE', 'PAUSED'].includes(dealState(p))) throw new DomainError('This sale is over', 409);
      // Checked again: the price, stock or other deals may have changed since the seller asked.
      if (input.decision === 'APPROVED') await checkDealProducts(tx, { listingIds: [listingId], storeId: item.listing.storeId, startsAt: p.startsAt > new Date() ? p.startsAt : new Date(), endsAt: p.endsAt, discountBps: p.discountBps, excludePromotionId: id });
      await tx.promotionItem.update({ where: { promotionId_listingId: { promotionId: id, listingId } }, data: { status: input.decision, decidedBy: req.user.id, decidedAt: new Date(), note: input.note ?? null } });
      const name = item.listing.variant.product.name;
      await notifyStoreOwners(tx, item.listing.storeId, input.decision === 'APPROVED'
        ? { title: `${name} is in “${p.name}”`, body: `${p.discountBps / 100}% off from ${when(p.startsAt)} to ${when(p.endsAt)}: ${split(p.platformShareBps)}.`, link: '/seller/deals' }
        : { title: `${name} wasn’t added to “${p.name}”`, body: input.note, link: '/seller/deals' }, { permission: 'deals.manage' });
      await audit(tx, { actorId: req.user.id, action: `promotion.item-${input.decision.toLowerCase()}`, entityType: 'promotion', entityId: id, metadata: { listingId, note: input.note ?? null } });
    });
    res.json({ ok: true });
  });

  /** Deletes a deal that no order has used and that isn't live. Otherwise stop it (records stay for the accounts). */
  app.delete('/api/admin/promotions/:id', promos, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const p = await prisma.promotion.findUnique({ where: { id } });
    if (!p) throw new DomainError('Deal not found', 404);
    if (dealState(p) === 'LIVE') throw new DomainError('Stop or pause this deal before deleting it', 409);
    if (await prisma.orderItem.count({ where: { promotionId: id } })) throw new DomainError('Orders were placed in this deal, so it’s kept for the records. Stop it instead.', 409);
    await prisma.promotion.delete({ where: { id } });
    await audit(prisma, { actorId: req.user.id, action: 'promotion.deleted', entityType: 'promotion', entityId: id, metadata: { name: p.name } });
    res.json({ ok: true });
  });

  app.put('/api/admin/deal-rules', promos, async (req, res) => {
    const patch = rulesSchema.parse(req.body);
    const merged = { ...(await getSetting(prisma, 'deals')), ...patch };
    if (merged.sellerMinDiscountBps > merged.maxDiscountBps) throw new DomainError('The minimum discount can’t be above the maximum', 400, { sellerMinDiscountBps: 'Above the maximum' });
    const value = await putSetting(prisma, 'deals', patch, req.user.id);
    await audit(prisma, { actorId: req.user.id, action: 'settings.deal-rules-updated', entityType: 'setting', entityId: 'deals', metadata: patch });
    res.json({ rules: value });
  });

  // ── Shoppers ──
  app.get('/api/deals', async (_req, res) => res.json(await dealsPage(prisma)));

  /** The upcoming deals I asked to be told about. */
  app.get('/api/deals/reminders', requireAuth, async (req, res) => {
    const rows = await prisma.dealReminder.findMany({ where: { userId: req.user.id, notifiedAt: null }, select: { promotionId: true } });
    res.json({ promotionIds: rows.map((r) => r.promotionId) });
  });
  app.post('/api/deals/:id/remind', requireAuth, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const { on } = z.object({ on: z.boolean() }).parse(req.body);
    const p = await prisma.promotion.findUnique({ where: { id } });
    if (!p || dealState(p) !== 'SCHEDULED') throw new DomainError('Reminders are for deals that haven’t started yet', 409);
    if (on) await prisma.dealReminder.upsert({ where: { userId_promotionId: { userId: req.user.id, promotionId: id } }, create: { userId: req.user.id, promotionId: id }, update: {} });
    else await prisma.dealReminder.deleteMany({ where: { userId: req.user.id, promotionId: id } });
    res.json({ on });
  });
}

// ───────────── The Deals page ─────────────

/**
 * Ranks products on deal for the Deals page and its banner. A big discount alone doesn't win: the product's rating,
 * recent sales, stock and the seller's record of fulfilling orders count too.
 * score = 35% discount (capped at 50%) + 25% rating (weighted by how many reviews) + 20% sales in 30 days
 *       + 10% stock + 10% seller reliability (parcels not cancelled in 90 days).
 */
async function scoreProducts(db, products, rules) {
  if (!products.length) return [];
  const productIds = [...new Set(products.map((p) => p.catalogProductId))];
  const storeIds = [...new Set(products.map((p) => p.sellerId))];
  const since30 = new Date(Date.now() - 30 * 86_400_000);
  const since90 = new Date(Date.now() - 90 * 86_400_000);
  const [ratings, sold, parcels] = await Promise.all([
    db.review.groupBy({ by: ['catalogProductId'], where: { catalogProductId: { in: productIds }, status: 'PUBLISHED' }, _avg: { rating: true }, _count: { _all: true } }),
    db.orderItem.groupBy({ by: ['catalogProductId'], where: { catalogProductId: { in: productIds }, order: { createdAt: { gte: since30 }, status: { notIn: ['CANCELLED', 'AWAITING_PAYMENT'] } } }, _sum: { quantity: true } }),
    db.sellerOrder.groupBy({ by: ['storeId', 'status'], where: { storeId: { in: storeIds }, createdAt: { gte: since90 }, order: { status: { not: 'AWAITING_PAYMENT' } } }, _count: { _all: true } }),
  ]);
  const ratingOf = new Map(ratings.map((r) => [r.catalogProductId, { avg: r._avg.rating ?? 0, count: r._count._all }]));
  const soldOf = new Map(sold.map((r) => [r.catalogProductId, r._sum.quantity ?? 0]));
  const reliability = new Map(storeIds.map((id) => {
    const own = parcels.filter((p) => p.storeId === id);
    const total = own.reduce((s, p) => s + p._count._all, 0);
    const cancelled = own.filter((p) => p.status === 'CANCELLED').reduce((s, p) => s + p._count._all, 0);
    return [id, total < 5 ? 0.8 : 1 - cancelled / total];
  }));
  return products.map((p) => {
    const r = ratingOf.get(p.catalogProductId) ?? { avg: 0, count: 0 };
    const ratingScore = r.count ? ((r.avg - 1) / 4) * Math.min(1, r.count / 10) + 0.3 * (1 - Math.min(1, r.count / 10)) : 0.3;
    const discount = Math.min(1, (p.promotion?.discountBps ?? 0) / 5000);
    const sales = Math.min(1, Math.log1p(soldOf.get(p.catalogProductId) ?? 0) / Math.log1p(100));
    const stock = Math.min(1, p.stock / Math.max(1, rules.heroMinStock));
    const score = 0.35 * discount + 0.25 * ratingScore + 0.2 * sales + 0.1 * stock + 0.1 * (reliability.get(p.sellerId) ?? 0.8);
    // Banner-worthy: enough stock, and no poor rating (products with fewer than 3 reviews aren't judged on rating yet).
    const heroOk = p.stock >= rules.heroMinStock && (r.count < 3 || r.avg >= rules.heroMinRating);
    // Same shape as every product card's rating ({ average, count }), which the cards read.
    return { ...p, score: Math.round(score * 1000) / 1000, rating: r.count ? { average: Math.round(r.avg * 10) / 10, count: r.count } : null, heroOk };
  });
}

/**
 * Everything the Deals page shows. The banner: while an IBazzzar sale event is live, the event (pinned first, else the
 * one ending soonest). Otherwise a slider: deals staff pinned, then the best-ranked deals, at most one per seller.
 */
export async function dealsPage(db, now = new Date()) {
  const rules = await getSetting(db, 'deals');
  const hero = await getSetting(db, 'dealsHero');
  const promotions = await db.promotion.findMany({
    where: { ...openDealWhere(now), startsAt: { lte: new Date(now.getTime() + 7 * 86_400_000) } },
    orderBy: { endsAt: 'asc' }, take: 300,
    include: { store: { select: { name: true } }, items: { where: { status: 'APPROVED' }, select: { listingId: true } } },
  });
  const ids = promotions.flatMap((p) => p.items.map((i) => i.listingId));
  const listings = await loadListings(db, ids, now);
  const live = promotions.filter((p) => p.startsAt <= now && dealState(p, now) === 'LIVE');
  const upcoming = promotions.filter((p) => p.startsAt > now);
  // Live products: those whose current price really comes from a live deal; one card per product, the lowest price.
  const best = new Map();
  for (const p of live) for (const i of p.items) {
    const l = listings.get(i.listingId);
    if (!l?.sellable || l.stock < 1 || l.promotion?.id !== p.id) continue;
    const cur = best.get(l.catalogProductId);
    if (!cur || l.effectivePaise < cur.effectivePaise) best.set(l.catalogProductId, l);
  }
  const scored = (await scoreProducts(db, [...best.values()].map(publicListing), rules)).sort((a, b) => b.score - a.score);
  const card = ({ heroOk: _h, ...p }) => p;
  const productsOf = (p) => scored.filter((s) => s.promotion?.id === p.id).map(card);

  const liveEvents = live.filter((p) => p.kind === 'EVENT' && productsOf(p).length);
  const featuredEvent = liveEvents.find((p) => p.pinned) ?? liveEvents[0];
  let banner;
  if (featuredEvent) {
    banner = { kind: 'EVENT', event: { id: featuredEvent.id, name: featuredEvent.name, description: featuredEvent.description, discountBps: featuredEvent.discountBps, startsAt: featuredEvent.startsAt, endsAt: featuredEvent.endsAt, bannerUrl: featuredEvent.bannerUrl, products: productsOf(featuredEvent).slice(0, 3) } };
  } else {
    const slides = [];
    const sellers = new Set();
    const add = (p, product) => {
      if (!product || slides.length >= rules.heroSlots || sellers.has(product.sellerId) || slides.some((s) => s.promotionId === p.id)) return;
      sellers.add(product.sellerId);
      slides.push({ promotionId: p.id, name: p.name, description: p.description, discountBps: p.discountBps, endsAt: p.endsAt, seller: p.store?.name ?? product.sellerName, product: card(product) });
    };
    for (const p of live.filter((x) => x.pinned)) add(p, scored.find((s) => s.promotion?.id === p.id && s.heroOk));
    for (const s of scored) if (s.heroOk) add(live.find((p) => p.id === s.promotion?.id), s);
    banner = { kind: 'SLIDES', slides };
  }
  const soon = new Date(now.getTime() + 6 * 3_600_000);
  const view = (p, products) => ({ id: p.id, kind: p.kind, name: p.name, description: p.description, discountBps: p.discountBps, startsAt: p.startsAt, endsAt: p.endsAt, live: p.startsAt <= now, seller: p.store?.name ?? null, bannerUrl: p.bannerUrl, allowCoupons: p.allowCoupons, pinned: p.pinned, products });
  // Upcoming: a sneak peek of each deal's products. They show today's price (that's what they cost until the deal
  // starts), with the deal price alongside.
  const upcomingView = upcoming.map((p) => view(p, p.items.map((i) => listings.get(i.listingId)).filter((l) => l?.sellable).slice(0, 4)
    .map((l) => ({ ...publicListing(l), upcomingDealPricePaise: dealSplit(l.pricePaise, p.discountBps).dealPricePaise })))).filter((d) => d.products.length);
  // For the home page: deals in order (events first, then pinned, then best-ranked), each with its products.
  const rank = new Map();
  scored.forEach((s, i) => { if (!rank.has(s.promotion?.id)) rank.set(s.promotion?.id, i); });
  const liveViews = live.map((p) => view(p, productsOf(p).slice(0, 12))).filter((d) => d.products.length)
    .sort((a, b) => (b.kind === 'EVENT') - (a.kind === 'EVENT') || b.pinned - a.pinned || (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9));
  return {
    now, hero, banner,
    events: liveViews.filter((d) => d.kind === 'EVENT'),
    live: scored.map(card),
    endingSoon: scored.filter((s) => new Date(s.promotion.endsAt) <= soon).sort((a, b) => new Date(a.promotion.endsAt) - new Date(b.promotion.endsAt)).map(card),
    upcoming: upcomingView,
    deals: [...liveViews, ...upcomingView],
  };
}
