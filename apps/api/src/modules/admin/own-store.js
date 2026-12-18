// IBazzzar's own store, run from the admin console by staff with the store.manage capability.
//
// It is an ordinary seller store with platformStore = true (a unique column, so there is only ever one). That means the
// whole seller system — products, stock, orders, invoices, returns, quotations — works for it unchanged; the console
// reaches it through the same handlers mounted under /api/admin/store (see modules/seller.js). What differs:
//   • its products and offers go live without moderation (every change is still in the audit log);
//   • no commission and no payouts: its sales are the company's own revenue, so no settlement entries are booked;
//   • its notices go to the staff who run it; the storefront marks its offers as sold by IBazzzar;
//   • everything about it (name, legal name, GSTIN, warehouse, address…) can be changed here at any time.
import { z } from 'zod';
import { DomainError, assertStateCode, panFromGstin, storePermissionKeys } from '../../../../../packages/shared/src/index.js';
import { ownStoreSchema } from '../../../../../packages/validation/src/index.js';
import { requireStaff } from '../../http/middleware.js';
import { transaction, Prisma } from '../../lib/db.js';
import { audit } from '../../lib/audit.js';
import { slugify } from '../../lib/http.js';
import { randomToken } from '../../lib/security.js';
import { getSetting } from '../../services/settings.js';
import { registerOwnStoreRoutes } from '../seller.js';

const IST_MS = 5.5 * 3_600_000;

/** The settings view of the own store (everything the console form edits). */
function settingsView(s, warehouse) {
  return {
    id: s.id, slug: s.slug, name: s.name, description: s.description, legalName: s.legalName, businessType: s.businessType,
    gstRegistered: s.gstRegistered, gstin: s.gstin, pan: s.pan, contactPhone: s.contactPhone, pickupAddress: s.pickupAddress,
    warehouseName: warehouse?.name ?? 'Warehouse', primaryCategory: s.primaryCategory?.name ?? null, codEnabled: s.codEnabled,
    handlingDays: s.handlingDays, open: s.status === 'APPROVED', status: s.status, createdAt: s.createdAt,
  };
}

/** First and last moment of a range given as YYYY-MM-DD dates (IST), defaulting to this month so far. */
function rangeOf(query) {
  const today = new Date(Date.now() + IST_MS).toISOString().slice(0, 10);
  const from = /^\d{4}-\d{2}-\d{2}$/.test(query.from ?? '') ? query.from : `${today.slice(0, 7)}-01`;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(query.to ?? '') ? query.to : today;
  const start = new Date(Date.parse(`${from}T00:00:00Z`) - IST_MS);
  const end = new Date(Date.parse(`${to}T00:00:00Z`) - IST_MS + 86_400_000);
  if (!(start < end) || end - start > 400 * 86_400_000) throw new DomainError('Choose a range of up to about a year', 400);
  return { from, to, start, end };
}

export function registerOwnStore(app, ctx) {
  const { prisma } = ctx;
  const manage = requireStaff('store.manage');

  /** Loads the platform store for the shared seller handlers, as if the staff member were its owner. */
  const loadPlatformStore = async (req, _res, next) => {
    const store = await prisma.sellerStore.findUnique({ where: { platformStore: true }, select: { id: true, name: true, slug: true, status: true } });
    if (!store) return next(new DomainError('Set up IBazzzar’s own store first (Our store → Overview).', 404, { store: 'not-set-up' }));
    req.store = store;
    req.storeId = store.id;
    req.sellerRole = 'OWNER';
    req.sellerPermissions = [...storePermissionKeys];
    next();
  };
  registerOwnStoreRoutes(app, ctx, [manage, loadPlatformStore]);

  /** Whether the store exists, its settings, and (before setup) the details to start from. */
  app.get('/api/admin/own-store', manage, async (_req, res) => {
    const store = await prisma.sellerStore.findUnique({ where: { platformStore: true }, include: { primaryCategory: true, warehouses: { where: { isDefault: true }, take: 1 } } });
    if (store) return res.json({ store: settingsView(store, store.warehouses[0]) });
    const [site, categories, convertible] = await Promise.all([
      getSetting(prisma, 'site'),
      prisma.category.findMany({ where: { active: true, parentId: null }, orderBy: { sortOrder: 'asc' }, select: { name: true } }),
      prisma.sellerStore.findMany({ where: { status: 'APPROVED', platformStore: null }, orderBy: { name: 'asc' }, take: 200, select: { id: true, name: true, legalName: true } }),
    ]);
    res.json({
      store: null,
      categories: categories.map((c) => c.name),
      // A store already registered as an ordinary seller (e.g. before this feature) can become the own store.
      convertible,
      defaults: { legalName: site?.legalName ?? '', gstin: site?.gstin ?? '', contactPhone: site?.supportPhone ?? '', pickupAddress: site?.address ?? null },
    });
  });

  /** Creates the own store, or turns an existing approved store into it. */
  app.post('/api/admin/own-store/setup', manage, async (req, res) => {
    const body = req.body ?? {};
    const store = await transaction(prisma, async (tx) => {
      if (await tx.sellerStore.findUnique({ where: { platformStore: true } })) throw new DomainError('IBazzzar’s own store is already set up', 409);
      if (body.existingStoreId) {
        const id = z.uuid().parse(body.existingStoreId);
        const existing = await tx.sellerStore.findUnique({ where: { id } });
        if (!existing || existing.status !== 'APPROVED') throw new DomainError('Choose an approved store', 404);
        const s = await tx.sellerStore.update({ where: { id }, data: { platformStore: true, commissionBps: 0 } });
        await audit(tx, { actorId: req.user.id, action: 'own-store.converted', entityType: 'store', entityId: id, metadata: { name: existing.name } });
        return s;
      }
      const input = ownStoreSchema.parse(body);
      if (input.gstin && await tx.sellerStore.findUnique({ where: { gstin: input.gstin } })) throw new DomainError('This GSTIN is already registered to another store', 409, { gstin: 'Already used by another store' });
      const category = await tx.category.findFirst({ where: { name: input.primaryCategory, active: true } });
      if (!category) throw new DomainError('Please choose one of the current categories', 400, { primaryCategory: 'Choose a category' });
      let slug = slugify(input.name) || 'store';
      if (await tx.sellerStore.findUnique({ where: { slug } })) slug = `${slug}-${randomToken(3)}`;
      const s = await tx.sellerStore.create({
        data: {
          slug, name: input.name, description: input.description, legalName: input.legalName,
          businessType: input.businessType, gstRegistered: input.gstRegistered, gstin: input.gstin ?? null, pan: input.pan ?? (input.gstin ? panFromGstin(input.gstin) : null),
          contactPhone: input.contactPhone, pickupAddress: input.pickupAddress, stateCode: assertStateCode(input.pickupAddress.state),
          primaryCategoryId: category.id, codEnabled: input.codEnabled, handlingDays: input.handlingDays,
          status: input.open ? 'APPROVED' : 'SUSPENDED', platformStore: true, commissionBps: 0, termsAcceptedAt: new Date(),
          warehouses: { create: { name: input.warehouseName, address: input.pickupAddress, pincode: input.pickupAddress.pincode, isDefault: true } },
        },
      });
      await audit(tx, { actorId: req.user.id, action: 'own-store.created', entityType: 'store', entityId: s.id, metadata: { name: s.name } });
      return s;
    });
    res.status(201).json({ store: { id: store.id, name: store.name, slug: store.slug } });
  });

  /** Changes anything about the own store. The result is checked as a whole (e.g. GSTIN and PAN must match). */
  app.patch('/api/admin/own-store', manage, async (req, res) => {
    const updated = await transaction(prisma, async (tx) => {
      const current = await tx.sellerStore.findUnique({ where: { platformStore: true }, include: { primaryCategory: true, warehouses: { where: { isDefault: true }, take: 1 } } });
      if (!current) throw new DomainError('Set up IBazzzar’s own store first', 404);
      const merged = { ...settingsView(current, current.warehouses[0]), ...(req.body ?? {}) };
      // Giving a GSTIN means the company is registered (unless the same request says otherwise); turning registration
      // off clears the GSTIN and the PAN that came from it. A new GSTIN brings its own PAN.
      if (req.body?.gstin) merged.gstRegistered = req.body.gstRegistered ?? true;
      if (merged.gstRegistered === false) { merged.gstin = undefined; merged.pan = undefined; }
      if (merged.gstin == null || merged.gstin === '') merged.gstin = undefined;
      if (merged.pan == null || merged.pan === '' || (req.body?.gstin && !req.body?.pan)) merged.pan = undefined;
      const input = ownStoreSchema.parse(merged);
      if (input.gstin && input.gstin !== current.gstin && await tx.sellerStore.findUnique({ where: { gstin: input.gstin } })) throw new DomainError('This GSTIN is already registered to another store', 409, { gstin: 'Already used by another store' });
      const category = await tx.category.findFirst({ where: { name: input.primaryCategory, active: true } });
      if (!category) throw new DomainError('Please choose one of the current categories', 400, { primaryCategory: 'Choose a category' });
      const s = await tx.sellerStore.update({
        where: { id: current.id },
        data: {
          name: input.name, description: input.description, legalName: input.legalName,
          businessType: input.businessType, gstRegistered: input.gstRegistered, gstin: input.gstin ?? null, pan: input.pan ?? (input.gstin ? panFromGstin(input.gstin) : null),
          contactPhone: input.contactPhone, pickupAddress: input.pickupAddress, stateCode: assertStateCode(input.pickupAddress.state),
          primaryCategoryId: category.id, codEnabled: input.codEnabled, handlingDays: input.handlingDays, status: input.open ? 'APPROVED' : 'SUSPENDED',
        },
        include: { primaryCategory: true },
      });
      const wh = current.warehouses[0];
      const warehouse = wh
        ? await tx.warehouse.update({ where: { id: wh.id }, data: { name: input.warehouseName, address: input.pickupAddress, pincode: input.pickupAddress.pincode } })
        : await tx.warehouse.create({ data: { storeId: current.id, name: input.warehouseName, address: input.pickupAddress, pincode: input.pickupAddress.pincode, isDefault: true } });
      const changed = Object.keys(req.body ?? {});
      await audit(tx, { actorId: req.user.id, action: 'own-store.updated', entityType: 'store', entityId: current.id, metadata: { fields: changed } });
      return settingsView(s, warehouse);
    });
    res.json({ store: updated });
  });

  /**
   * Profit for a date range (IST): sales and GST from confirmed orders, the purchase cost recorded on each line, refunds.
   * Courier and payment-gateway fees are not known to the system and are not included.
   */
  app.get('/api/admin/own-store/profit', requireStaff('store.manage'), async (req, res) => {
    const store = await prisma.sellerStore.findUnique({ where: { platformStore: true }, select: { id: true, name: true } });
    if (!store) throw new DomainError('Set up IBazzzar’s own store first', 404);
    const { from, to, start, end } = rangeOf(req.query);
    const live = Prisma.sql`so."storeId" = ${store.id}::uuid AND so.status <> 'CANCELLED' AND o.status NOT IN ('AWAITING_PAYMENT', 'CANCELLED') AND so."createdAt" >= ${start} AND so."createdAt" < ${end}`;
    const [[totals], [ship], lines, [refunds]] = await Promise.all([
      prisma.$queryRaw`SELECT COUNT(DISTINCT so.id)::int AS orders, COALESCE(SUM(oi.quantity), 0)::int AS units,
          COALESCE(SUM(oi."totalPaise"), 0)::bigint AS sales, COALESCE(SUM(oi."taxablePaise"), 0)::bigint AS net,
          COALESCE(SUM(oi."cgstPaise" + oi."sgstPaise" + oi."igstPaise"), 0)::bigint AS gst,
          COALESCE(SUM(oi."unitCostPaise" * oi.quantity), 0)::bigint AS cost,
          COUNT(*) FILTER (WHERE oi."unitCostPaise" IS NULL)::int AS "missingCost"
        FROM order_items oi JOIN seller_orders so ON so.id = oi."sellerOrderId" JOIN orders o ON o.id = oi."orderId" WHERE ${live}`,
      prisma.$queryRaw`SELECT COALESCE(SUM(so."shippingPaise"), 0)::bigint AS shipping FROM seller_orders so JOIN orders o ON o.id = so."orderId" WHERE ${live}`,
      prisma.$queryRaw`SELECT oi.name, oi."variantLabel" AS variant, oi.sku, SUM(oi.quantity)::int AS units, SUM(oi."totalPaise")::bigint AS sales,
          SUM(oi."taxablePaise")::bigint AS net, SUM(oi."unitCostPaise" * oi.quantity)::bigint AS cost, BOOL_OR(oi."unitCostPaise" IS NULL) AS "missingCost"
        FROM order_items oi JOIN seller_orders so ON so.id = oi."sellerOrderId" JOIN orders o ON o.id = oi."orderId" WHERE ${live}
        GROUP BY oi.name, oi."variantLabel", oi.sku ORDER BY sales DESC LIMIT 100`,
      prisma.$queryRaw`SELECT COALESCE(SUM(r."amountPaise"), 0)::bigint AS refunded FROM refunds r WHERE r."storeId" = ${store.id}::uuid AND r.status <> 'FAILED' AND r."createdAt" >= ${start} AND r."createdAt" < ${end}`,
    ]);
    const n = (v) => Number(v ?? 0);
    const net = n(totals.net);
    const cost = n(totals.cost);
    res.json({
      store: store.name, from, to,
      summary: {
        orders: totals.orders, units: totals.units, salesPaise: n(totals.sales), gstPaise: n(totals.gst), netSalesPaise: net,
        shippingPaise: n(ship.shipping), costPaise: cost, refundsPaise: n(refunds.refunded),
        grossProfitPaise: net - cost, linesMissingCost: totals.missingCost,
      },
      products: lines.map((l) => ({ name: l.name, variant: l.variant, sku: l.sku, units: l.units, salesPaise: n(l.sales), netSalesPaise: n(l.net), costPaise: l.cost == null ? null : n(l.cost), grossProfitPaise: l.missingCost ? null : n(l.net) - n(l.cost), missingCost: l.missingCost })),
    });
  });
}
