import express from 'express';
import { z } from 'zod';
import { DomainError, assertStateCode, normalizeStorePermissions, storePermissions, storePermissionKeys, storeRoleDefaults } from '../../../../packages/shared/src/index.js';
import {
  productCreateSchema, variantCreateSchema, offerCreateSchema, listingUpdateSchema, productContentUpdateSchema, stockAdjustSchema,
  shipmentSchema, trackingUpdateSchema, payoutAccountSchema, quoteSchema, messageSchema, decisionSchema, postalAddressSchema, uuid,
} from '../../../../packages/validation/src/index.js';
import { requireSeller, storeCan, storeMemberPermissions, storeRoleName } from '../http/middleware.js';
import { transaction, toPaise } from '../lib/db.js';
import { addressLine, audit, changed, notify } from '../lib/audit.js';
import { sendTeamActivity } from '../services/activity.js';
import { assertPassword, encrypt } from '../lib/security.js';
import { notifyCustomer } from '../lib/email.js';
import { payoutHoldEnd, PAYOUT_HOLD_HOURS } from '../services/ownership.js';
import { pageParams, ilike } from '../lib/http.js';
import { processImage, sendPrivateFile, MAX_IMAGE_BYTES } from '../services/media.js';
import { loadListingsWhere } from '../services/catalog.js';
import * as products from '../services/products.js';
import * as orders from '../services/orders.js';
import * as inventory from '../services/inventory.js';
import * as b2b from '../services/b2b.js';
import * as invitations from '../services/invitations.js';
import * as storeRolesSvc from '../services/store-roles.js';
import * as teamMembers from '../services/team-members.js';
import { shipmentFlow } from '../integrations/shipping.js';
import { getSetting } from '../services/settings.js';
import { poView } from './business.js';
import { purchaseOrderDocument } from './business-finance.js';
import { invoiceData, orderDetailInclude } from './orders.js';
import { mountStoreDealRoutes } from './deals.js';

const m = toPaise;

const sellerListingView = (l) => ({
  id: l.id, sku: l.sku, status: l.status, catalogProductId: l.catalogProductId, productSlug: l.productSlug, slug: l.variantSlug,
  name: l.name, brand: l.brand, category: l.category, variantId: l.variantId, variantLabel: l.variantLabel, image: l.image, images: l.images,
  pricePaise: l.pricePaise, mrpPaise: l.mrpPaise, effectivePaise: l.effectivePaise, promotion: l.promotion, moq: l.moq,
  bulkPackUnits: l.bulkPackUnits, wholesaleEnabled: l.wholesaleEnabled, codAllowed: l.codAllowed, returnable: l.returnable,
  tiers: l.tiers, stock: l.stock, onHand: l.onHand, reserved: l.reserved, taxRateBps: l.taxRateBps, hsnCode: l.hsnCode, demo: l.demo,
});

/** A seller's view of their parcel: their own lines only; the delivery address only once the order is confirmed. */
function parcelView(so) {
  const confirmed = !['AWAITING_PAYMENT', 'CANCELLED'].includes(so.order.status) || so.status !== 'PENDING';
  return {
    id: so.id, orderId: so.orderId, orderNumber: so.order.number, status: so.status, orderStatus: so.order.status,
    paymentMethod: so.order.paymentMethod, paymentStatus: so.order.paymentStatus, mode: so.order.mode, createdAt: so.createdAt,
    subtotalPaise: m(so.subtotalPaise), shippingPaise: m(so.shippingPaise), taxPaise: m(so.taxPaise), totalPaise: m(so.totalPaise),
    collectOnDeliveryPaise: so.order.paymentMethod === 'COD' ? m(so.totalPaise) : 0,
    estimatedDeliveryAt: so.estimatedDeliveryAt, invoiceNumber: so.invoice?.number ?? null,
    address: confirmed ? so.order.shippingAddress : null, billingGstin: so.order.billingGstin,
    items: so.items.map((i) => ({ id: i.id, listingId: i.listingId, name: i.name, variantLabel: i.variantLabel, sku: i.sku, image: i.image, quantity: i.quantity, unitPaise: m(i.unitPaise), totalPaise: m(i.totalPaise), taxRateBps: i.taxRateBps })),
    shipments: (so.shipments ?? []).map((s) => ({ id: s.id, provider: s.provider, carrier: s.carrier, trackingRef: s.trackingRef, status: s.status, events: s.events?.map((e) => ({ status: e.status, location: e.location, note: e.note, at: e.occurredAt })) ?? [] })),
  };
}
const parcelInclude = { order: true, items: true, invoice: true, shipments: { include: { events: { orderBy: { occurredAt: 'asc' } } } } };

/** Seller hub: the routes under /api/seller, for the people who own or staff a store. */
export function registerSeller(app, ctx) {
  mountStoreRoutes(app, ctx, { base: '/api/seller', seller: requireSeller(), owner: requireSeller({ owner: true }), team: requireSeller({ team: true }), anyStatus: requireSeller({ approved: false }), isOwnStore: false });
}

/**
 * IBazzzar's own store, run from the console: the same routes under /api/admin/store. `ownStore` checks the staff
 * capability and loads the platform store, so every handler below works on it unchanged. Routes about bank accounts,
 * payouts, store staff and leaving a team don't apply to it.
 */
export function registerOwnStoreRoutes(app, ctx, ownStore) {
  mountStoreRoutes(app, ctx, { base: '/api/admin/store', seller: ownStore, owner: ownStore, team: ownStore, anyStatus: ownStore, isOwnStore: true });
}

function mountStoreRoutes(app, { prisma, storage, shipping, config, limits }, { base, seller, owner, team, anyStatus, isOwnStore }) {
  // Seller-only routes answer "not found" on the own store.
  const sellerOnly = (_req, _res, next) => next(isOwnStore ? new DomainError('Not available for IBazzzar’s own store', 404) : undefined);
  // A member of an approved store whose role allows `permission` (the owner always does).
  const can = (permission) => [seller, storeCan(permission)];

  mountStoreDealRoutes(app, { prisma }, { base, can });



  // ───────────── Dashboard ─────────────
  app.get(`${base}/overview`, anyStatus, async (req, res) => {
    const storeId = req.storeId;
    const store = await prisma.sellerStore.findUnique({ where: { id: storeId }, include: { primaryCategory: true, payoutAccount: true } });
    // A seller store that isn't approved shows its application state; the own store, when closed, still shows its numbers.
    if (store.status !== 'APPROVED' && !isOwnStore) return res.json({ store: storeView(store, req.sellerRole), pending: true });
    const since = new Date(Date.now() - 30 * 86_400_000);
    const platformSettings = await getSetting(prisma, 'platform');
    const [toPack, toShip, returns, rfqs, posToConfirm, lowStock, sales, daily, top, ratingRow, balance] = await Promise.all([
      prisma.sellerOrder.count({ where: { storeId, status: 'PENDING', order: { status: { notIn: ['AWAITING_PAYMENT', 'CANCELLED'] } } } }),
      prisma.sellerOrder.count({ where: { storeId, status: 'PACKED' } }),
      prisma.returnRequest.count({ where: { status: { in: ['REQUESTED', 'APPROVED'] }, sellerOrder: { storeId } } }),
      prisma.quotationRequest.count({ where: { storeId, rfq: { status: { in: ['OPEN', 'QUOTED'] } }, quotation: null } }),
      prisma.purchaseOrder.count({ where: { storeId, status: 'APPROVED' } }),
      prisma.$queryRaw`SELECT COUNT(*)::int AS n FROM seller_listings l JOIN inventory_balances b ON b."listingId" = l.id WHERE l."storeId" = ${storeId}::uuid AND l.status = 'APPROVED' AND b."onHand" - b.reserved <= ${platformSettings.lowStockThreshold}`,
      prisma.sellerOrder.aggregate({ where: { storeId, createdAt: { gte: since }, status: { not: 'CANCELLED' }, order: { status: { notIn: ['AWAITING_PAYMENT', 'CANCELLED'] } } }, _sum: { totalPaise: true }, _count: { _all: true } }),
      prisma.$queryRaw`SELECT to_char(date_trunc('day', so."createdAt" AT TIME ZONE 'Asia/Kolkata'), 'YYYY-MM-DD') AS day, COUNT(*)::int AS orders, COALESCE(SUM(so."totalPaise"), 0)::bigint AS revenue
        FROM seller_orders so JOIN orders o ON o.id = so."orderId"
        WHERE so."storeId" = ${storeId}::uuid AND so."createdAt" >= ${since} AND so.status <> 'CANCELLED' AND o.status NOT IN ('AWAITING_PAYMENT', 'CANCELLED')
        GROUP BY 1 ORDER BY 1`,
      prisma.$queryRaw`SELECT oi.name, SUM(oi.quantity)::int AS units, SUM(oi."totalPaise")::bigint AS revenue FROM order_items oi
        JOIN seller_orders so ON so.id = oi."sellerOrderId" JOIN orders o ON o.id = oi."orderId"
        WHERE so."storeId" = ${storeId}::uuid AND oi."orderId" IS NOT NULL AND o.status NOT IN ('AWAITING_PAYMENT', 'CANCELLED') AND so."createdAt" >= ${since}
        GROUP BY oi.name ORDER BY units DESC LIMIT 5`,
      prisma.$queryRaw`SELECT AVG(r.rating)::float AS average, COUNT(*)::int AS count FROM reviews r JOIN order_items oi ON oi.id = r."orderItemId" JOIN seller_orders so ON so.id = oi."sellerOrderId" WHERE so."storeId" = ${storeId}::uuid`,
      prisma.settlementEntry.aggregate({ where: { storeId }, _sum: { amountPaise: true } }),
    ]);
    const days = [...Array(30)].map((_, i) => {
      const day = new Date(Date.now() + 5.5 * 3600_000 - (29 - i) * 86_400_000).toISOString().slice(0, 10);
      const row = daily.find((d) => d.day === day);
      return { date: day, orders: row?.orders ?? 0, revenuePaise: Number(row?.revenue ?? 0) };
    });
    // Money (sales, earnings, the balance owed) only for roles that may see it; counts of work waiting are for everyone.
    const money = req.sellerPermissions.includes('finance.view');
    res.json({
      store: storeView(store, req.sellerRole),
      queues: { toPack, toShip, returns, rfqs, posToConfirm, lowStock: lowStock[0].n },
      metrics: { revenue30dPaise: money ? m(sales._sum.totalPaise ?? 0) : null, orders30d: sales._count._all, rating: ratingRow[0].count ? { average: Math.round(ratingRow[0].average * 10) / 10, count: ratingRow[0].count } : null, payablePaise: !isOwnStore && money ? m(balance._sum.amountPaise ?? 0) : null },
      series: days.map((d) => ({ ...d, revenuePaise: money ? d.revenuePaise : null })),
      topProducts: top.map((t) => ({ name: t.name, units: t.units, revenuePaise: money ? Number(t.revenue) : null })),
      canSeeMoney: money,
    });
  });

  function storeView(s, role) {
    return {
      id: s.id, slug: s.slug, name: s.name, description: s.description, status: s.status, legalName: s.legalName, businessType: s.businessType,
      gstRegistered: s.gstRegistered, gstin: s.gstin, pan: s.pan, contactPhone: s.contactPhone, pickupAddress: s.pickupAddress,
      primaryCategory: s.primaryCategory?.name ?? null, codEnabled: s.codEnabled, handlingDays: s.handlingDays, role,
      payoutHoldUntil: s.payoutHoldUntil > new Date() ? s.payoutHoldUntil : null,
      payoutAccount: s.payoutAccount && role === 'OWNER' ? { accountHolder: s.payoutAccount.accountHolder, accountLast4: s.payoutAccount.accountLast4, ifsc: s.payoutAccount.ifsc, bankName: s.payoutAccount.bankName, verified: s.payoutAccount.verified } : null,
    };
  }

  app.patch(`${base}/store`, sellerOnly, can('settings.manage'), async (req, res) => {
    const input = z.object({
      description: z.string().trim().min(20).max(1000), contactPhone: z.string().regex(/^[6-9]\d{9}$/), codEnabled: z.boolean(),
      handlingDays: z.number().int().min(0).max(10), pickupAddress: postalAddressSchema,
    }).partial().parse(req.body);
    const store = await transaction(prisma, async (tx) => {
      const data = { ...input };
      const before = await tx.sellerStore.findUnique({ where: { id: req.storeId } });
      if (input.pickupAddress) {
        data.stateCode = assertStateCode(input.pickupAddress.state);
        await tx.warehouse.updateMany({ where: { storeId: req.storeId, isDefault: true }, data: { address: input.pickupAddress, pincode: input.pickupAddress.pincode } });
      }
      const s = await tx.sellerStore.update({ where: { id: req.storeId }, data, include: { primaryCategory: true, payoutAccount: true } });
      await audit(tx, { actorId: req.user.id, action: 'store.updated', entityType: 'store', entityId: req.storeId, metadata: { fields: Object.keys(input), changes: changed(
        { ...before, pickupAddress: addressLine(before.pickupAddress) }, { ...input, ...(input.pickupAddress ? { pickupAddress: addressLine(input.pickupAddress) } : {}) },
      ) } });
      return s;
    });
    res.json({ store: storeView(store, req.sellerRole) });
  });

  // Where the money goes: the owner's password every time, every owner told by email, and no payout for 48 hours after a
  // change (finance also has to verify the new account).
  app.put(`${base}/payout-account`, sellerOnly, owner, limits.auth, async (req, res) => {
    const input = payoutAccountSchema.parse(req.body);
    await assertPassword(req.user, z.object({ password: z.string({ message: 'Enter your password' }).min(1, 'Enter your password').max(200) }).parse(req.body).password);
    const data = { accountHolder: input.accountHolder, accountNumberEnc: encrypt(input.accountNumber, config.encryptionKey), accountLast4: input.accountNumber.slice(-4), ifsc: input.ifsc, bankName: input.bankName ?? null, verified: false };
    // Only the last four digits ever reach the log.
    const account = (x) => (x ? `${x.accountHolder}, ending ${x.accountLast4}, ${x.ifsc}` : null);
    await transaction(prisma, async (tx) => {
      await tx.$queryRaw`SELECT id FROM seller_stores WHERE id = ${req.storeId}::uuid FOR UPDATE`;
      const before = await tx.sellerPayoutAccount.findUnique({ where: { storeId: req.storeId } });
      await tx.sellerPayoutAccount.upsert({ where: { storeId: req.storeId }, create: { storeId: req.storeId, ...data }, update: data });
      if (before) await tx.sellerStore.update({ where: { id: req.storeId }, data: { payoutHoldUntil: payoutHoldEnd() } });
      await audit(tx, { actorId: req.user.id, action: 'store.payout-account-updated', entityType: 'store', entityId: req.storeId, metadata: { last4: data.accountLast4, changes: changed({ account: account(before) }, { account: account(data) }) } });
      const owners = await tx.sellerMember.findMany({ where: { storeId: req.storeId, OR: [{ role: 'OWNER' }, { coOwner: true }] }, select: { userId: true } });
      for (const o of owners) {
        await notifyCustomer(tx, o.userId, {
          kind: 'store.bank-account-changed', title: `Bank account ${before ? 'changed' : 'added'} for ${req.store.name}`,
          body: `Payouts will go to the account ending ${data.accountLast4} once we have verified it${before ? `, and not before ${PAYOUT_HOLD_HOURS} hours from now` : ''}. If nobody at the store did this, contact IBazzzar support at once.`, link: '/seller/settings',
        });
      }
    });
    res.json({ payoutAccount: { accountHolder: data.accountHolder, accountLast4: data.accountLast4, ifsc: data.ifsc, bankName: data.bankName, verified: false } });
  });

  // ───────────── Media ─────────────
  app.post(`${base}/media`, can('products.manage'), express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: MAX_IMAGE_BYTES }), async (req, res) => {
    if (await prisma.mediaAsset.count({ where: { storeId: req.storeId } }) >= 1000) throw new DomainError('Your media library is full (1,000 images). Remove unused photos first.', 409);
    const image = await processImage(req.body);
    const stored = await storage.put(image.data, image.mime);
    const asset = await prisma.mediaAsset.create({ data: { ownerType: 'SELLER', storeId: req.storeId, uploadedBy: req.user.id, storageKey: stored.key, url: stored.url, mime: image.mime, width: image.width, height: image.height, bytes: image.data.length } });
    await audit(prisma, { actorId: req.user.id, action: 'media.uploaded', entityType: 'media', entityId: asset.id });
    res.status(201).json({ media: { id: asset.id, url: asset.url, width: asset.width, height: asset.height } });
  });
  app.get(`${base}/media`, can('products.manage'), async (req, res) => {
    const media = await prisma.mediaAsset.findMany({ where: { storeId: req.storeId }, orderBy: { createdAt: 'desc' }, take: 200 });
    res.json({ media: media.map((a) => ({ id: a.id, url: a.url, width: a.width, height: a.height, createdAt: a.createdAt })) });
  });

  // ───────────── Products ─────────────
  app.get(`${base}/products`, can('products.view'), async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 100);
    const where = {
      storeId: req.storeId,
      ...(req.query.status ? { status: String(req.query.status) } : {}),
      ...(q ? { OR: [{ sku: ilike(q) }, { variant: { product: { name: ilike(q) } } }] } : {}),
    };
    const listings = await loadListingsWhere(prisma, where);
    listings.sort((a, b) => a.name.localeCompare(b.name) || a.variantLabel.localeCompare(b.variantLabel));
    const moderation = await prisma.sellerListing.findMany({ where: { id: { in: listings.map((l) => l.id) } }, select: { id: true, moderationNote: true, costPaise: true, variant: { select: { product: { select: { status: true, createdByStoreId: true } } } } } });
    const notes = new Map(moderation.map((x) => [x.id, x]));
    res.json({
      listings: listings.map((l) => ({ ...sellerListingView(l), moderationNote: notes.get(l.id)?.moderationNote ?? null, costPaise: notes.get(l.id)?.costPaise == null ? null : m(notes.get(l.id).costPaise), productStatus: notes.get(l.id)?.variant.product.status, ownsProduct: notes.get(l.id)?.variant.product.createdByStoreId === req.storeId })),
      lowStockThreshold: (await getSetting(prisma, 'platform')).lowStockThreshold,
    });
  });

  app.post(`${base}/products`, can('products.manage'), async (req, res) => {
    const input = productCreateSchema.parse(req.body);
    const out = await transaction(prisma, (tx) => products.createProduct(tx, { storeId: req.storeId, actorId: req.user.id, input }));
    res.status(201).json({ productId: out.product.id, listingId: out.listing.id, status: 'PENDING' });
  });
  app.post(`${base}/variants`, can('products.manage'), async (req, res) => {
    const input = variantCreateSchema.parse(req.body);
    const out = await transaction(prisma, (tx) => products.createVariant(tx, { storeId: req.storeId, actorId: req.user.id, input }));
    res.status(201).json({ variantId: out.variant.id, listingId: out.listing.id, status: 'PENDING' });
  });
  app.post(`${base}/offers`, can('products.manage'), async (req, res) => {
    const input = offerCreateSchema.parse(req.body);
    const listing = await transaction(prisma, (tx) => products.createOffer(tx, { storeId: req.storeId, actorId: req.user.id, input }));
    res.status(201).json({ listingId: listing.id, status: listing.status });
  });
  app.patch(`${base}/listings/:id`, can('products.manage'), async (req, res) => {
    const input = listingUpdateSchema.parse(req.body);
    await transaction(prisma, (tx) => products.updateListing(tx, { storeId: req.storeId, actorId: req.user.id, listingId: uuid.parse(req.params.id), input }));
    const [listing] = await loadListingsWhere(prisma, { id: req.params.id });
    res.json({ listing: sellerListingView(listing) });
  });
  // The product page content a store created, for its edit form (with the reviewer's note, if any).
  app.get(`${base}/products/:id`, can('products.view'), async (req, res) => {
    const p = await prisma.catalogProduct.findUnique({
      where: { id: uuid.parse(req.params.id) },
      include: { brand: true, category: true, media: { orderBy: { sortOrder: 'asc' } }, attributes: { include: { attribute: true } }, variants: { include: { listings: { where: { storeId: req.storeId }, select: { moderationNote: true } } } } },
    });
    if (!p || p.createdByStoreId !== req.storeId) throw new DomainError('Product not found', 404);
    res.json({
      product: {
        id: p.id, slug: p.slug, name: p.name, brand: p.brand.name, category: p.category.name, status: p.status, description: p.description, highlights: p.highlights, hsnCode: p.hsnCode,
        images: p.media.map((x) => x.url), attributes: Object.fromEntries(p.attributes.map((a) => [a.attribute.name, a.value])),
        moderationNote: p.variants.flatMap((v) => v.listings).map((l) => l.moderationNote).find(Boolean) ?? null,
      },
    });
  });
  app.patch(`${base}/products/:id`, can('products.manage'), async (req, res) => {
    const input = productContentUpdateSchema.parse(req.body);
    const updated = await transaction(prisma, (tx) => products.updateContent(tx, { storeId: req.storeId, actorId: req.user.id, productId: uuid.parse(req.params.id), input }));
    res.json({ ok: true, status: updated.status });
  });
  app.post(`${base}/listings/:id/stock`, can('stock.manage'), async (req, res) => {
    const input = stockAdjustSchema.parse(req.body);
    const id = uuid.parse(req.params.id);
    const out = await transaction(prisma, async (tx) => {
      const l = await tx.sellerListing.findUnique({ where: { id }, select: { storeId: true } });
      if (!l || l.storeId !== req.storeId) throw new DomainError('Listing not found', 404);
      const after = await inventory.adjust(tx, id, input.delta, input.reason, req.user.id, input.note);
      await audit(tx, { actorId: req.user.id, action: 'stock.adjusted', entityType: 'listing', entityId: id, metadata: { note: input.note ?? null, changes: changed({ onHand: after.onHand - input.delta }, { onHand: after.onHand }) } });
      return after;
    });
    res.json({ stock: { onHand: out.onHand, reserved: out.reserved, available: out.onHand - out.reserved } });
  });
  app.get(`${base}/listings/:id/movements`, can('products.view'), async (req, res) => {
    const id = uuid.parse(req.params.id);
    const l = await prisma.sellerListing.findUnique({ where: { id }, select: { storeId: true } });
    if (!l || l.storeId !== req.storeId) throw new DomainError('Listing not found', 404);
    res.json({ movements: await prisma.stockMovement.findMany({ where: { listingId: id }, orderBy: { createdAt: 'desc' }, take: 100 }) });
  });
  // Catalogue lookup so a seller can offer an existing product instead of creating a duplicate page.
  app.get(`${base}/catalog-search`, can('products.manage'), async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 100);
    if (q.length < 2) return res.json({ variants: [] });
    const variants = await prisma.productVariant.findMany({
      where: { product: { status: 'APPROVED', OR: [{ name: ilike(q) }, { brand: { name: ilike(q) } }] } },
      include: { product: { include: { brand: true, media: { take: 1, orderBy: { sortOrder: 'asc' } } } }, listings: { where: { storeId: req.storeId }, select: { id: true } } },
      take: 20,
    });
    res.json({ variants: variants.map((v) => ({ id: v.id, label: v.label, productName: v.product.name, brand: v.product.brand.name, image: v.product.media[0]?.url ?? null, alreadyListed: v.listings.length > 0 })) });
  });

  // ───────────── Orders and fulfilment ─────────────
  app.get(`${base}/orders`, can('orders.view'), async (req, res) => {
    const paging = pageParams(req.query, { size: 20 });
    const status = req.query.status ? String(req.query.status) : null;
    const where = { storeId: req.storeId, order: { status: { notIn: ['AWAITING_PAYMENT'] } }, ...(status ? { status } : {}) };
    const [rows, total] = await Promise.all([
      prisma.sellerOrder.findMany({ where, orderBy: { createdAt: 'desc' }, skip: paging.skip, take: paging.take, include: parcelInclude }),
      prisma.sellerOrder.count({ where }),
    ]);
    res.json({ orders: rows.map(parcelView), total, page: paging.page, pages: Math.max(1, Math.ceil(total / paging.take)) });
  });
  app.get(`${base}/orders/:id`, can('orders.view'), async (req, res) => {
    const so = await prisma.sellerOrder.findUnique({ where: { id: uuid.parse(req.params.id) }, include: parcelInclude });
    if (!so || so.storeId !== req.storeId || so.order.status === 'AWAITING_PAYMENT') throw new DomainError('Order not found', 404);
    res.json({ order: parcelView(so) });
  });

  const fulfil = (fn) => async (req, res) => {
    const id = uuid.parse(req.params.id);
    await transaction(prisma, (tx) => fn(tx, id, req));
    const so = await prisma.sellerOrder.findUnique({ where: { id }, include: parcelInclude });
    res.json({ order: parcelView(so) });
  };
  app.post(`${base}/orders/:id/pack`, can('orders.fulfil'), fulfil((tx, id, req) => orders.markPacked(tx, id, { storeId: req.storeId, actorId: req.user.id })));
  app.post(`${base}/orders/:id/ship`, can('orders.fulfil'), fulfil(async (tx, id, req) => {
    const input = shipmentSchema.parse(req.body);
    const booking = await shipping.createShipment(input);
    return orders.ship(tx, id, { storeId: req.storeId, actorId: req.user.id, booking });
  }));
  app.post(`${base}/orders/:id/cancel`, can('orders.cancel'), fulfil((tx, id, req) => {
    const { reason } = z.object({ reason: z.string().trim().min(5, 'Please tell the customer why (at least 5 characters)').max(300) }).parse(req.body);
    return orders.sellerCancel(tx, id, { storeId: req.storeId, actorId: req.user.id, reason });
  }));
  app.post(`${base}/shipments/:id/events`, can('orders.fulfil'), async (req, res) => {
    const input = trackingUpdateSchema.parse(req.body);
    const shipment = await transaction(prisma, async (tx) => {
      const done = await orders.addTrackingEvent(tx, uuid.parse(req.params.id), { storeId: req.storeId, actorId: req.user.id, ...input, source: 'SELLER', flow: shipmentFlow });
      await audit(tx, { actorId: req.user.id, action: 'fulfilment.tracking', entityType: 'seller_order', entityId: done.sellerOrderId, metadata: { status: input.status, location: input.location ?? null } });
      return done;
    });
    res.json({ shipment });
  });
  app.get(`${base}/orders/:id/invoice`, can('orders.view'), async (req, res) => {
    const so = await prisma.sellerOrder.findUnique({ where: { id: uuid.parse(req.params.id) }, select: { storeId: true, orderId: true } });
    if (!so || so.storeId !== req.storeId) throw new DomainError('Order not found', 404);
    const order = await prisma.order.findUnique({ where: { id: so.orderId }, include: orderDetailInclude });
    res.json({ invoice: await invoiceData(prisma, order, req.params.id) });
  });

  // ───────────── Returns ─────────────
  app.get(`${base}/returns`, can('orders.view'), async (req, res) => {
    const rows = await prisma.returnRequest.findMany({
      where: { sellerOrder: { storeId: req.storeId }, ...(req.query.status ? { status: String(req.query.status) } : {}) },
      orderBy: { createdAt: 'desc' }, take: 100,
      include: { order: { select: { number: true, paymentMethod: true } }, items: { include: { orderItem: { select: { name: true, image: true, variantLabel: true } } } } },
    });
    res.json({ returns: rows.map((r) => ({ id: r.id, orderId: r.orderId, orderNumber: r.order.number, parcelId: r.sellerOrderId, status: r.status, reason: r.reason, note: r.note, refundPaise: m(r.refundPaise), createdAt: r.createdAt, items: r.items.map((i) => ({ name: i.orderItem.name, variantLabel: i.orderItem.variantLabel, image: i.orderItem.image, quantity: i.quantity })) })) });
  });
  app.post(`${base}/returns/:id/decision`, can('returns.manage'), async (req, res) => {
    const input = decisionSchema.parse(req.body);
    if (input.decision === 'REJECTED' && !input.note) throw new DomainError('Please tell the customer why the return was declined', 400, { note: 'Please give a reason' });
    await transaction(prisma, (tx) => orders.decideReturn(tx, uuid.parse(req.params.id), { storeId: req.storeId, actorId: req.user.id, ...input }));
    res.json({ ok: true });
  });
  app.post(`${base}/returns/:id/receive`, can('returns.manage'), async (req, res) => {
    const { restock } = z.object({ restock: z.boolean().default(true) }).parse(req.body ?? {});
    await transaction(prisma, (tx) => orders.receiveReturn(tx, uuid.parse(req.params.id), { storeId: req.storeId, actorId: req.user.id, restockItems: restock }));
    res.json({ ok: true });
  });

  // ───────────── B2B ─────────────
  app.get(`${base}/rfqs`, can('b2b.view'), async (req, res) => {
    const rows = await prisma.quotationRequest.findMany({
      where: { storeId: req.storeId }, orderBy: { createdAt: 'desc' }, take: 100,
      include: {
        rfq: { include: { items: true, organization: { select: { legalName: true, tradeName: true, gstin: true } }, messages: { where: { storeId: req.storeId }, orderBy: { createdAt: 'asc' } }, attachments: true } },
        quotation: { include: { revisions: { orderBy: { revision: 'desc' }, include: { items: true } } } },
      },
    });
    res.json({
      requests: rows.map((r) => ({
        rfqId: r.rfqId, number: r.rfq.number, title: r.rfq.title, status: r.rfq.status, notes: r.rfq.notes, deliveryPincode: r.rfq.deliveryPincode, neededBy: r.rfq.neededBy, createdAt: r.createdAt,
        buyer: r.rfq.organization.tradeName || r.rfq.organization.legalName, buyerGstin: r.rfq.organization.gstin,
        items: r.rfq.items, attachments: r.rfq.attachments.map((a) => ({ name: a.name, url: `${base}/rfqs/${r.rfqId}/attachments/${a.mediaAssetId}` })),
        quotation: r.quotation ? { id: r.quotation.id, status: r.quotation.status, revisions: r.quotation.revisions.map((v) => ({ revision: v.revision, totalPaise: m(v.totalPaise), validUntil: v.validUntil, paymentTerms: v.paymentTerms, deliveryDays: v.deliveryDays, terms: v.terms, createdAt: v.createdAt, items: v.items.map((i) => ({ rfqItemId: i.rfqItemId, listingId: i.listingId, quantity: i.quantity, unitPaise: m(i.unitPaise) })) })) } : null,
        messages: r.rfq.messages.map((msg) => ({ id: msg.id, side: msg.authorSide, body: msg.body, at: msg.createdAt })),
      })),
    });
  });
  /** An attachment of a request this store was asked to quote for. Other stores can't open it. */
  app.get(`${base}/rfqs/:id/attachments/:assetId`, can('b2b.view'), async (req, res) => {
    const rfqId = uuid.parse(req.params.id);
    const assetId = uuid.parse(req.params.assetId);
    const invited = await prisma.quotationRequest.findUnique({ where: { rfqId_storeId: { rfqId, storeId: req.storeId } }, select: { id: true } });
    if (!invited || !await prisma.rfqAttachment.findFirst({ where: { rfqId, mediaAssetId: assetId } })) throw new DomainError('File not found', 404);
    await sendPrivateFile(res, storage, await prisma.mediaAsset.findUnique({ where: { id: assetId } }));
  });
  app.post(`${base}/rfqs/:id/quotes`, can('b2b.manage'), async (req, res) => {
    const input = quoteSchema.parse(req.body);
    const out = await transaction(prisma, (tx) => b2b.submitQuote(tx, { storeId: req.storeId, user: req.user, rfqId: uuid.parse(req.params.id), input }));
    res.status(201).json({ quotationId: out.quotation.id, revision: out.revision.revision });
  });
  app.post(`${base}/rfqs/:id/messages`, can('b2b.manage'), async (req, res) => {
    const { body } = messageSchema.parse(req.body);
    const msg = await transaction(prisma, (tx) => b2b.postMessage(tx, { rfqId: uuid.parse(req.params.id), storeId: req.storeId, author: req.user, side: 'SELLER', body }));
    res.status(201).json({ message: { id: msg.id, side: msg.authorSide, body: msg.body, at: msg.createdAt } });
  });
  app.get(`${base}/purchase-orders`, can('b2b.view'), async (req, res) => {
    const rows = await prisma.purchaseOrder.findMany({ where: { storeId: req.storeId, status: { not: 'PENDING_APPROVAL' } }, orderBy: { createdAt: 'desc' }, take: 100, include: { history: { orderBy: { createdAt: 'asc' } }, order: true } });
    // Why a purchase order needed approval (someone's spending limit) is the buyer's own business.
    res.json({ purchaseOrders: rows.map((p) => ({ ...poView({ ...p, history: p.history.map((h) => (h.status === 'PENDING_APPROVAL' ? { ...h, note: null } : h)) }), order: p.order ? { number: p.order.number, status: p.order.status } : null })) });
  });
  app.get(`${base}/purchase-orders/:id`, can('b2b.view'), async (req, res) => {
    const po = await prisma.purchaseOrder.findUnique({ where: { id: uuid.parse(req.params.id) } });
    if (!po || po.storeId !== req.storeId || po.status === 'PENDING_APPROVAL') throw new DomainError('Purchase order not found', 404);
    res.json({ document: await purchaseOrderDocument(prisma, po) });
  });
  app.post(`${base}/purchase-orders/:id/confirm`, can('b2b.manage'), async (req, res) => {
    const po = await transaction(prisma, (tx) => b2b.sellerConfirmPo(tx, { storeId: req.storeId, user: req.user, poId: uuid.parse(req.params.id) }));
    res.json({ purchaseOrder: poView(po) });
  });

  // ───────────── Money ─────────────
  app.get(`${base}/settlements`, sellerOnly, can('finance.view'), async (req, res) => {
    const paging = pageParams(req.query, { size: 50, max: 200 });
    const [entries, total, sums, payouts, settings] = await Promise.all([
      prisma.settlementEntry.findMany({ where: { storeId: req.storeId }, orderBy: { createdAt: 'desc' }, skip: paging.skip, take: paging.take }),
      prisma.settlementEntry.count({ where: { storeId: req.storeId } }),
      prisma.settlementEntry.groupBy({ by: ['kind'], where: { storeId: req.storeId }, _sum: { amountPaise: true } }),
      prisma.payoutRecord.findMany({ where: { storeId: req.storeId }, orderBy: { createdAt: 'desc' }, take: 50 }),
      getSetting(prisma, 'commission'),
    ]);
    const real = (k) => m(sums.find((s) => s.kind === k)?._sum.amountPaise ?? 0);
    res.json({
      summary: {
        salesPaise: real('SALE'), shippingPaise: real('SHIPPING_FEE'), commissionPaise: -(real('COMMISSION') + real('COMMISSION_REVERSAL')),
        refundsPaise: -real('REFUND_ADJUSTMENT'), paidOutPaise: -real('PAYOUT'),
        payablePaise: sums.reduce((t, s) => t + m(s._sum.amountPaise ?? 0), 0),
        commissionRateBps: settings.rateBps,
      },
      entries: entries.map((e) => ({ id: e.id, kind: e.kind, amountPaise: m(e.amountPaise), status: e.status, note: e.note, demo: e.demo, orderId: e.orderId, createdAt: e.createdAt })),
      payouts: payouts.map((p) => ({ id: p.id, amountPaise: m(p.amountPaise), providerRef: p.providerRef, createdAt: p.createdAt })),
      total, page: paging.page, pages: Math.max(1, Math.ceil(total / paging.take)),
    });
  });

  app.get(`${base}/reviews`, can('reviews.view'), async (req, res) => {
    const rows = await prisma.$queryRaw`SELECT r.id, r.rating, r.title, r.body, r.images, r."helpfulCount", r."authorName", r."createdAt", cp.name AS product
      FROM reviews r JOIN order_items oi ON oi.id = r."orderItemId" JOIN seller_orders so ON so.id = oi."sellerOrderId" JOIN catalog_products cp ON cp.id = r."catalogProductId"
      WHERE so."storeId" = ${req.storeId}::uuid ORDER BY r."createdAt" DESC LIMIT 100`;
    res.json({ reviews: rows });
  });

  // ───────────── Team and roles (the owner only) ─────────────
  app.get(`${base}/staff`, sellerOnly, team, async (req, res) => {
    const [rows, pending, roles] = await Promise.all([
      prisma.sellerMember.findMany({ where: { storeId: req.storeId }, include: { user: { select: { id: true, name: true, email: true, avatarUrl: true } }, storeRole: { select: { id: true, name: true } } }, orderBy: { createdAt: 'asc' } }),
      invitations.pendingForTeam(prisma, { storeId: req.storeId }),
      storeRolesSvc.storeRoles(prisma, req.storeId),
    ]);
    res.json({
      staff: rows.map((r) => ({
        id: r.user.id, name: r.user.name, email: r.user.email, avatarUrl: r.user.avatarUrl, role: r.role, roleId: r.storeRole?.id ?? null,
        roleName: storeRoleName(r), coOwner: r.coOwner, since: r.createdAt, lastActiveAt: r.lastActiveAt, pausedAt: r.pausedAt,
      })),
      invitations: pending.map(invitations.invitationView),
      roles: roles.map(({ id, name, builtIn }) => ({ id, name, builtIn })),
    });
  });
  // Staff join by accepting an invitation (services/invitations.js); the reply doesn't reveal whether the address has an
  // account. Only approved stores reach this route. Without a role the invitation is for a Manager, as before roles.
  app.post(`${base}/staff`, sellerOnly, team, limits.write, async (req, res) => {
    const { email, roleId } = z.object({ email: z.email().toLowerCase(), roleId: uuid.optional() }).parse(req.body);
    const invitation = await transaction(prisma, async (tx) => {
      const role = roleId ? await storeRolesSvc.roleOfStore(tx, req.storeId, roleId) : await storeRolesSvc.builtInRole(tx, req.storeId, 'MANAGER');
      const inv = await invitations.invite(tx, { storeId: req.storeId, email, role: role.id, roleName: role.name, inviter: req.user });
      return { ...inv, roleName: role.name };
    });
    res.status(201).json({ invitation: invitations.invitationView(invitation) });
  });

  /** What the team did, newest first (or as a CSV file): services/activity.js. */
  app.get(`${base}/activity`, sellerOnly, team, async (req, res) => sendTeamActivity(req, res, prisma, { kind: 'store', teamId: req.storeId }));

  /** The store's roles, with what each may do, and every permission a role can hold (for the role editor). */
  app.get(`${base}/roles`, sellerOnly, team, async (req, res) => {
    res.json({ roles: await storeRolesSvc.storeRoles(prisma, req.storeId), permissions: storePermissions });
  });

  const roleInput = z.object({
    name: z.string().trim().min(2, 'Give the role a name (at least 2 characters)').max(40),
    permissions: z.array(z.enum(storePermissionKeys)).max(storePermissionKeys.length),
  });

  /** A custom role. */
  app.post(`${base}/roles`, sellerOnly, team, limits.write, async (req, res) => {
    const input = roleInput.parse(req.body);
    const permissions = normalizeStorePermissions(input.permissions);
    if (!permissions.length) throw new DomainError('Choose at least one thing this role can do', 400, { permissions: 'Choose at least one' });
    const role = await transaction(prisma, async (tx) => {
      await tx.$queryRaw`SELECT id FROM seller_stores WHERE id = ${req.storeId}::uuid FOR NO KEY UPDATE`;
      await storeRolesSvc.ensureStoreRoles(tx, req.storeId);
      if (await tx.storeRole.count({ where: { storeId: req.storeId, key: null } }) >= storeRolesSvc.MAX_CUSTOM_ROLES) {
        throw new DomainError(`A store can have up to ${storeRolesSvc.MAX_CUSTOM_ROLES} custom roles. Edit or delete one first.`, 409);
      }
      await storeRolesSvc.assertNameFree(tx, req.storeId, input.name);
      const created = await tx.storeRole.create({ data: { storeId: req.storeId, name: input.name, permissions, updatedBy: req.user.id } });
      await audit(tx, { actorId: req.user.id, action: 'store.role-created', entityType: 'store', entityId: req.storeId, metadata: { roleId: created.id, name: created.name, permissions } });
      return created;
    });
    res.status(201).json({ role: storeRolesSvc.roleView(role) });
  });

  /**
   * Changes what a role may do (and the name of a custom role), or puts a built-in role back to how it started. Takes
   * effect for everyone holding it on their next click; they are told.
   */
  app.patch(`${base}/roles/:id`, sellerOnly, team, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const input = roleInput.partial().extend({ reset: z.boolean().optional() }).parse(req.body);
    const role = await transaction(prisma, async (tx) => {
      await tx.$queryRaw`SELECT id FROM seller_stores WHERE id = ${req.storeId}::uuid FOR NO KEY UPDATE`;
      const current = await storeRolesSvc.roleOfStore(tx, req.storeId, id);
      const data = { updatedBy: req.user.id };
      if (input.reset) {
        if (!current.key) throw new DomainError('Only a built-in role can be reset', 400);
        data.permissions = storeRoleDefaults[current.key].permissions;
      } else if (input.permissions) {
        data.permissions = normalizeStorePermissions(input.permissions);
        if (!data.permissions.length) throw new DomainError('Choose at least one thing this role can do', 400, { permissions: 'Choose at least one' });
      }
      if (input.name !== undefined && input.name !== current.name) {
        if (current.key) throw new DomainError('Built-in roles keep their names. Create a custom role to use your own name.', 400, { name: 'Can’t be renamed' });
        await storeRolesSvc.assertNameFree(tx, req.storeId, input.name, id);
        data.name = input.name;
      }
      const updated = await tx.storeRole.update({ where: { id }, data });
      const before = normalizeStorePermissions(current.permissions);
      const after = normalizeStorePermissions(updated.permissions);
      await audit(tx, { actorId: req.user.id, action: 'store.role-updated', entityType: 'store', entityId: req.storeId, metadata: { roleId: id, name: updated.name, before, after, renamedFrom: data.name ? current.name : undefined } });
      if (before.join() !== after.join()) {
        const holders = await tx.sellerMember.findMany({ where: { storeId: req.storeId, storeRoleId: id }, select: { userId: true } });
        for (const h of holders) await notify(tx, h.userId, { title: 'Your access changed', body: `${req.store.name} changed what the ${updated.name} role can do.`, link: '/seller' });
      }
      return updated;
    });
    res.json({ role: storeRolesSvc.roleView(role) });
  });

  /** Deletes a custom role nobody holds and no waiting invitation offers. */
  app.delete(`${base}/roles/:id`, sellerOnly, team, async (req, res) => {
    const id = uuid.parse(req.params.id);
    await transaction(prisma, async (tx) => {
      await tx.$queryRaw`SELECT id FROM seller_stores WHERE id = ${req.storeId}::uuid FOR NO KEY UPDATE`;
      const role = await storeRolesSvc.roleOfStore(tx, req.storeId, id);
      if (role.key) throw new DomainError('Built-in roles can’t be deleted', 400);
      const holders = await tx.sellerMember.count({ where: { storeRoleId: id } });
      if (holders) throw new DomainError(`${holders} ${holders === 1 ? 'person has' : 'people have'} this role. Give them another role first.`, 409);
      const waiting = await tx.teamInvitation.count({ where: { storeId: req.storeId, role: id, status: 'PENDING', expiresAt: { gt: new Date() } } });
      if (waiting) throw new DomainError('An invitation waiting to be accepted offers this role. Withdraw it first.', 409);
      await tx.storeRole.delete({ where: { id } });
      await audit(tx, { actorId: req.user.id, action: 'store.role-deleted', entityType: 'store', entityId: req.storeId, metadata: { roleId: id, name: role.name } });
    });
    res.json({ ok: true });
  });

  /** Gives a team member another role. The owner's own place can't be changed here. */
  app.patch(`${base}/staff/:userId`, sellerOnly, team, async (req, res) => {
    const userId = uuid.parse(req.params.userId);
    const { roleId } = z.object({ roleId: uuid }).parse(req.body);
    const member = await transaction(prisma, async (tx) => {
      const current = await tx.sellerMember.findUnique({ where: { storeId_userId: { storeId: req.storeId, userId } }, include: { storeRole: true } });
      if (!current || current.role !== 'STAFF') throw new DomainError('Team member not found', 404);
      if (current.coOwner) throw new DomainError('A co-owner can do everything, whatever their role. The owner can end that first.', 409);
      const role = await storeRolesSvc.roleOfStore(tx, req.storeId, roleId);
      if (current.storeRoleId === role.id) return current;
      const updated = await tx.sellerMember.update({ where: { storeId_userId: { storeId: req.storeId, userId } }, data: { storeRoleId: role.id } });
      await audit(tx, { actorId: req.user.id, action: 'seller.staff-role-changed', entityType: 'store', entityId: req.storeId, metadata: { userId, from: current.storeRole?.name, to: role.name } });
      await notify(tx, userId, { title: 'Your role changed', body: `You are now ${role.name} at ${req.store.name}.`, link: '/seller' });
      return updated;
    });
    res.json({ ok: true, roleId: member.storeRoleId });
  });
  /** Sends the invitation's join link again (a new link; the old one stops working). */
  app.post(`${base}/invitations/:id/resend`, sellerOnly, team, limits.write, async (req, res) => {
    const inv = await transaction(prisma, (tx) => invitations.resend(tx, { id: uuid.parse(req.params.id), storeId: req.storeId, actor: req.user }));
    res.json({ invitation: invitations.invitationView(inv) });
  });
  app.delete(`${base}/invitations/:id`, sellerOnly, team, async (req, res) => {
    await transaction(prisma, (tx) => invitations.revoke(tx, { id: uuid.parse(req.params.id), storeId: req.storeId, actorId: req.user.id }));
    res.json({ ok: true });
  });
  /** A staff member leaves the store they're working in. The owner can't leave their own store. */
  app.post(`${base}/leave`, sellerOnly, anyStatus, async (req, res) => {
    if (req.sellerRole === 'OWNER') throw new DomainError('The owner can’t leave the store. Hand it over to someone first.', 409);
    await transaction(prisma, async (tx) => {
      await teamMembers.withdrawInvitationsBy(tx, { kind: 'store', teamId: req.storeId, userId: req.user.id, actorId: req.user.id });
      await tx.sellerMember.delete({ where: { storeId_userId: { storeId: req.storeId, userId: req.user.id } } });
      await tx.session.updateMany({ where: { userId: req.user.id, activeStoreId: req.storeId }, data: { activeStoreId: null } });
      await audit(tx, { actorId: req.user.id, action: 'seller.staff-left', entityType: 'store', entityId: req.storeId });
    });
    res.json({ ok: true });
  });
  /** One team member: who they are, their role and what it allows, who added them, when they last worked here. */
  app.get(`${base}/staff/:userId`, sellerOnly, team, async (req, res) => {
    const userId = uuid.parse(req.params.userId);
    const m = await prisma.sellerMember.findUnique({
      where: { storeId_userId: { storeId: req.storeId, userId } },
      include: { user: { select: { id: true, name: true, email: true, phone: true, avatarUrl: true } }, storeRole: { select: { id: true, name: true, permissions: true } } },
    });
    if (!m) throw new DomainError('Team member not found', 404);
    const people = await prisma.user.findMany({ where: { id: { in: [m.addedBy, m.pausedBy].filter(Boolean) } }, select: { id: true, name: true } });
    const nameOf = (id) => people.find((p) => p.id === id)?.name ?? null;
    const granted = storeMemberPermissions(m);
    res.json({
      member: {
        ...m.user, role: m.role, roleId: m.storeRole?.id ?? null, roleName: storeRoleName(m), coOwner: m.coOwner,
        can: storePermissions.filter((p) => granted.includes(p.key)).map((p) => ({ key: p.key, group: p.group, label: p.label })),
        since: m.createdAt, addedBy: nameOf(m.addedBy), lastActiveAt: m.lastActiveAt, pausedAt: m.pausedAt, pausedBy: nameOf(m.pausedBy),
      },
    });
  });
  /** Pauses a team member (they keep their role but can't open the store until resumed), or resumes them. */
  const setPaused = async (req, res, paused) => {
    const userId = uuid.parse(req.params.userId);
    const m = await transaction(prisma, (tx) => teamMembers.setPaused(tx, { kind: 'store', teamId: req.storeId, teamName: req.store.name, userId, actor: req.user, actorRole: req.sellerRole, paused }));
    res.json({ ok: true, pausedAt: m.pausedAt });
  };
  app.post(`${base}/staff/:userId/pause`, sellerOnly, team, async (req, res) => setPaused(req, res, true));
  app.post(`${base}/staff/:userId/resume`, sellerOnly, team, async (req, res) => setPaused(req, res, false));
  app.delete(`${base}/staff/:userId`, sellerOnly, team, async (req, res) => {
    const userId = uuid.parse(req.params.userId);
    await transaction(prisma, (tx) => teamMembers.remove(tx, { kind: 'store', teamId: req.storeId, teamName: req.store.name, userId, actor: req.user, actorRole: req.sellerRole }));
    res.json({ ok: true });
  });
}
