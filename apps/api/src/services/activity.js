// The team activity log: what the people of one store or business account did, in plain words, for its owner.
// It reads the audit entries tagged with that team (lib/audit.js tags everything done while working in a team).
// Actions by IBazzzar's own staff are never tagged, so no staff member's name can appear here.
import { z } from 'zod';
import { DomainError, storePermissions } from '../../../../packages/shared/src/index.js';
import { listParams, sendList } from '../lib/admin-list.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What the log can be narrowed to. */
const GROUPS = {
  store: { products: 'Products & prices', stock: 'Stock', deals: 'Deals', orders: 'Orders', returns: 'Returns', quotes: 'Quotations & purchase orders', team: 'Team & roles', settings: 'Store settings & bank' },
  business: { purchasing: 'Quotations, purchase orders & orders', team: 'Team & departments', settings: 'Addresses & settings' },
};

/** action → [group, sentence]. `{x}` is what the entry is about (a product, an order, a person…). */
const STORE = {
  'product.submitted': ['products', 'Added the product {x}'],
  'variant.submitted': ['products', 'Added a variant to {x}'],
  'offer.submitted': ['products', 'Started selling {x}'],
  'listing.updated': ['products', 'Changed the offer for {x}'],
  'product.edited': ['products', 'Edited the product page of {x}'],
  'stock.adjusted': ['stock', 'Changed the stock of {x}'],
  'deal.created': ['deals', 'Created the deal {x}'],
  'deal.updated': ['deals', 'Changed the deal {x}'],
  'deal.cancelled': ['deals', 'Cancelled the deal {x}'],
  'deal.ended-early': ['deals', 'Ended the deal {x} early'],
  'deal.join-requested': ['deals', 'Asked to add products to the sale {x}'],
  'deal.withdrawn': ['deals', 'Took a product out of the sale {x}'],
  'fulfilment.packed': ['orders', 'Packed order {x}'],
  'fulfilment.shipped': ['orders', 'Shipped order {x}'],
  'fulfilment.tracking': ['orders', 'Updated the tracking of order {x}'],
  'fulfilment.cancelled': ['orders', 'Cancelled order {x}'],
  'return.approved': ['returns', 'Accepted the return for order {x}'],
  'return.rejected': ['returns', 'Declined the return for order {x}'],
  'return.received': ['returns', 'Received the return for order {x}'],
  'quote.submitted': ['quotes', 'Sent a quotation for {x}'],
  'quote.message-sent': ['quotes', 'Replied to the buyer about {x}'],
  'purchase-order.seller-confirmed': ['quotes', 'Confirmed purchase order {x}'],
  'store.invitation-sent': ['team', 'Invited {x}'],
  'store.invitation-resent': ['team', 'Sent the invitation to {x} again'],
  'store.invitation-accepted': ['team', 'Joined the team'],
  'store.invitation-declined': ['team', '{x} turned down the invitation'],
  'store.invitation-revoked': ['team', 'Withdrew the invitation to {x}'],
  'seller.staff-role-changed': ['team', 'Changed the role of {x}'],
  'seller.staff-paused': ['team', 'Paused {x}'],
  'seller.staff-resumed': ['team', 'Resumed {x}'],
  'seller.staff-removed': ['team', 'Removed {x} from the team'],
  'seller.co-owner-added': ['team', 'Made {x} a co-owner'],
  'seller.co-owner-removed': ['team', 'Ended {x}’s place as co-owner'],
  'ownership.started': ['team', 'Started handing over ownership to {x}'],
  'ownership.offered': ['team', 'Confirmed handing over ownership to {x}'],
  'ownership.cancelled': ['team', 'Cancelled handing over ownership to {x}'],
  'ownership.declined': ['team', 'Declined to become the owner'],
  'ownership.transferred': ['team', 'Became the owner'],
  'seller.staff-left': ['team', 'Left the team'],
  'store.role-created': ['team', 'Created the role {x}'],
  'store.role-updated': ['team', 'Changed what the role {x} can do'],
  'store.role-deleted': ['team', 'Deleted the role {x}'],
  'store.updated': ['settings', 'Changed the store settings'],
  'store.payout-account-updated': ['settings', 'Changed the bank account for payouts'],
  'seller.applied': ['settings', 'Applied to open the store'],
};
const BUSINESS = {
  'rfq.created': ['purchasing', 'Asked for quotations: {x}'],
  'rfq.cancelled': ['purchasing', 'Cancelled the quotation request {x}'],
  'quote.message-sent': ['purchasing', 'Wrote to a seller about {x}'],
  'quote.accepted': ['purchasing', 'Accepted a quotation for {x}'],
  'quote.rejected': ['purchasing', 'Declined a quotation for {x}'],
  'purchase-order.approved': ['purchasing', 'Approved purchase order {x}'],
  'purchase-order.rejected': ['purchasing', 'Rejected purchase order {x}'],
  'purchase-order.ordered': ['purchasing', 'Placed the order for purchase order {x}'],
  'order.created': ['purchasing', 'Placed order {x}'],
  'order.cancelled.customer': ['purchasing', 'Cancelled order {x}'],
  'order.cancelled': ['purchasing', 'Cancelled order {x}'],
  'return.requested': ['purchasing', 'Asked to return items from order {x}'],
  'business.invitation-sent': ['team', 'Invited {x}'],
  'business.invitation-resent': ['team', 'Sent the invitation to {x} again'],
  'business.invitation-accepted': ['team', 'Joined the team'],
  'business.invitation-declined': ['team', '{x} turned down the invitation'],
  'business.invitation-revoked': ['team', 'Withdrew the invitation to {x}'],
  'organization.member-role': ['team', 'Changed the role of {x}'],
  'organization.member-limits': ['team', 'Changed the spending limit of {x}'],
  'organization.member-paused': ['team', 'Paused {x}'],
  'organization.member-resumed': ['team', 'Resumed {x}'],
  'organization.member-removed': ['team', 'Removed {x} from the team'],
  'ownership.started': ['team', 'Started handing over ownership to {x}'],
  'ownership.offered': ['team', 'Confirmed handing over ownership to {x}'],
  'ownership.cancelled': ['team', 'Cancelled handing over ownership to {x}'],
  'ownership.declined': ['team', 'Declined to become the owner'],
  'ownership.transferred': ['team', 'Became the owner'],
  'organization.member-left': ['team', 'Left the team'],
  'organization.member-department': ['team', 'Changed the department of {x}'],
  'organization.department-added': ['team', 'Added the department {x}'],
  'organization.department-updated': ['team', 'Changed the department {x}'],
  'organization.department-removed': ['team', 'Removed the department {x}'],
  'organization.address-added': ['settings', 'Added the address {x}'],
  'organization.address-updated': ['settings', 'Changed the address {x}'],
  'organization.address-removed': ['settings', 'Removed the address {x}'],
  'organization.threshold-updated': ['settings', 'Changed the purchase-order approval limit'],
  'organization.created': ['settings', 'Opened the business account'],
};
export const ACTIVITY = { store: STORE, business: BUSINESS };

/** Field → [label, how its value is shown]. */
const FIELDS = {
  pricePaise: ['Price', 'money'], mrpPaise: ['MRP', 'money'], costPaise: ['Cost price', 'money'], moq: ['Minimum quantity'], bulkPackUnits: ['Units per bulk pack'],
  wholesaleEnabled: ['Wholesale', 'onoff'], codAllowed: ['Cash on delivery', 'onoff'], returnable: ['Returns', 'onoff'], tiers: ['Wholesale prices'], paused: ['Paused', 'yesno'],
  name: ['Name'], description: ['Description'], highlights: ['Highlights'], images: ['Photos', 'count'], hsnCode: ['HSN code'], attributes: ['Details'],
  onHand: ['Stock'], contactPhone: ['Phone'], codEnabled: ['Cash on delivery', 'onoff'], handlingDays: ['Days to dispatch'], pickupAddress: ['Pickup address'], address: ['Address'],
  orderLimitPaise: ['Limit per order', 'limit'], monthlyLimitPaise: ['Limit per month', 'limit'],
  account: ['Bank account'], role: ['Role'], permissions: ['Can do', 'permissions'], discountBps: ['Discount', 'percent'], startsAt: ['Starts', 'date'], endsAt: ['Ends', 'date'], products: ['Products'],
  approvalThresholdPaise: ['Approval limit', 'money'], monthlyBudgetPaise: ['Monthly budget', 'money'], department: ['Department'],
  status: ['Status', 'status'], isDefault: ['Default address', 'yesno'], gstin: ['GSTIN'], label: ['Label'],
};
const money = (p) => `₹${(Number(p) / 100).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const readable = (s) => { const t = String(s).toLowerCase().replace(/[._-]+/g, ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1); };
const permissionLabel = new Map(storePermissions.map((p) => [p.key, p.label]));

function show(kind, v) {
  if (kind === 'limit') return v === null || v === undefined ? 'No limit' : money(v);
  if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) return '—';
  if (kind === 'money') return money(v);
  if (kind === 'percent') return `${Number(v) / 100}%`;
  if (kind === 'onoff') return v ? 'On' : 'Off';
  if (kind === 'yesno') return v ? 'Yes' : 'No';
  if (kind === 'date') return new Date(v).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  if (kind === 'status') return readable(v);
  if (kind === 'permissions') return v.map((k) => permissionLabel.get(k) ?? k).join(', ');
  return Array.isArray(v) ? v.join(', ') : String(v);
}

/** [{ label, from, to }] ready to show. Entries from before values were recorded only name the fields. */
function changesOf(r) {
  const m = r.metadata ?? {};
  const list = Array.isArray(m.changes) ? m.changes
    : r.action === 'store.role-updated' && m.before ? [{ field: 'permissions', from: m.before, to: m.after }, ...(m.renamedFrom ? [{ field: 'name', from: m.renamedFrom, to: m.name }] : [])]
      : ['seller.staff-role-changed', 'organization.member-role'].includes(r.action) && m.from ? [{ field: 'role', from: r.action === 'organization.member-role' ? readable(m.from) : m.from, to: r.action === 'organization.member-role' ? readable(m.role) : m.to }] : [];
  // For a role, only what was added or taken away is worth reading.
  return list.flatMap((c) => {
    if (c.field === 'permissions') {
      const added = c.to.filter((k) => !c.from.includes(k)); const gone = c.from.filter((k) => !c.to.includes(k));
      return [...(added.length ? [{ label: 'Can now', from: null, to: show('permissions', added) }] : []), ...(gone.length ? [{ label: 'Can no longer', from: null, to: show('permissions', gone) }] : [])];
    }
    const [label, kind] = FIELDS[c.field] ?? [readable(c.field)];
    if (kind === 'count') return [{ label, from: null, to: 'Changed' }];
    return [{ label, from: show(kind, c.from), to: show(kind, c.to) }];
  });
}

/** A short extra line: a reason, a tracking number, a role offered, an amount. */
function detailOf(r) {
  const m = r.metadata ?? {};
  if (r.action === 'fulfilment.shipped') return [m.carrier, m.trackingRef].filter(Boolean).join(' · ') || null;
  if (r.action === 'fulfilment.tracking') return [readable(m.status ?? ''), m.location].filter(Boolean).join(' · ') || null;
  if (r.action === 'order.created' && m.totalPaise != null) return money(m.totalPaise);
  if (r.action === 'store.payout-account-updated' && !m.changes && m.last4) return `Account ending ${m.last4}`;
  if (r.action === 'deal.created') return [m.discountBps != null ? `${m.discountBps / 100}% off` : null, m.products ? `${m.products} product${m.products === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ') || null;
  if (Array.isArray(m.fields) && !m.changes && m.fields.length) return `Changed: ${m.fields.map((f) => (FIELDS[f]?.[0] ?? readable(f)).toLowerCase()).join(', ')}`;
  return m.reason || m.note || null;
}

/** What each entry is about, looked up in one query per kind. A deleted record falls back to the name saved with it. */
async function subjects(db, rows) {
  const ids = (type) => [...new Set(rows.filter((r) => r.entityType === type && UUID.test(r.entityId)).map((r) => r.entityId))];
  const meta = (key) => [...new Set(rows.map((r) => r.metadata?.[key]).filter((v) => typeof v === 'string' && UUID.test(v)))];
  const find = (list, fn) => (list.length ? fn({ in: list }) : []);
  const [sellerOrders, orders, returns, listings, products, deals, rfqs, quotations, pos, people, invites] = await Promise.all([
    find(ids('seller_order'), (id) => db.sellerOrder.findMany({ where: { id }, select: { id: true, order: { select: { number: true } } } })),
    find(ids('order'), (id) => db.order.findMany({ where: { id }, select: { id: true, number: true } })),
    find(ids('return'), (id) => db.returnRequest.findMany({ where: { id }, select: { id: true, order: { select: { number: true } } } })),
    find(ids('listing'), (id) => db.sellerListing.findMany({ where: { id }, select: { id: true, variant: { select: { label: true, product: { select: { name: true } } } } } })),
    find(ids('catalog_product'), (id) => db.catalogProduct.findMany({ where: { id }, select: { id: true, name: true } })),
    find(ids('promotion'), (id) => db.promotion.findMany({ where: { id }, select: { id: true, name: true } })),
    find(ids('rfq'), (id) => db.rfq.findMany({ where: { id }, select: { id: true, number: true, title: true } })),
    find(ids('quotation'), (id) => db.quotation.findMany({ where: { id }, select: { id: true, request: { select: { rfq: { select: { number: true, title: true } } } } } })),
    find(ids('purchase_order'), (id) => db.purchaseOrder.findMany({ where: { id }, select: { id: true, number: true } })),
    find(meta('userId'), (id) => db.user.findMany({ where: { id }, select: { id: true, name: true } })),
    find(meta('invitationId'), (id) => db.teamInvitation.findMany({ where: { id }, select: { id: true, email: true } })),
  ]);
  const rfqName = (x) => `${x.title} (${x.number})`;
  const names = new Map([
    ...sellerOrders.map((x) => [x.id, x.order.number]), ...orders.map((x) => [x.id, x.number]), ...returns.map((x) => [x.id, x.order.number]),
    ...listings.map((x) => [x.id, x.variant.label === 'Standard' ? x.variant.product.name : `${x.variant.product.name} (${x.variant.label})`]),
    ...products.map((x) => [x.id, x.name]), ...deals.map((x) => [x.id, x.name]), ...rfqs.map((x) => [x.id, rfqName(x)]),
    ...quotations.map((x) => [x.id, rfqName(x.request.rfq)]), ...pos.map((x) => [x.id, x.number]),
    ...people.map((x) => [x.id, x.name]), ...invites.map((x) => [x.id, x.email]),
  ]);
  return (r) => {
    const m = r.metadata ?? {};
    return names.get(m.userId) ?? names.get(m.invitationId) ?? m.subject ?? names.get(r.entityId) ?? m.name ?? m.label ?? null;
  };
}

const filters = z.object({ person: z.uuid().optional(), group: z.string().max(20).optional() });

/**
 * Answers one page of a team's log (or the same entries as a CSV file). The caller has checked that the signed-in person
 * owns the team; `kind` and `teamId` come from that check, never from the request.
 */
export async function sendTeamActivity(req, res, db, { kind, teamId }) {
  const p = listParams({ ...req.query, q: undefined }, { newest: (d) => [{ createdAt: d }, { id: d }] });
  const { person, group } = filters.parse({ person: req.query.person || undefined, group: req.query.group || undefined });
  const words = ACTIVITY[kind];
  if (group && !Object.hasOwn(GROUPS[kind], group)) throw new DomainError('Choose one of the listed kinds of activity', 400);
  const actions = Object.keys(words).filter((a) => !group || words[a][0] === group);
  const team = kind === 'store' ? { storeId: teamId } : { organizationId: teamId };
  // Only entries with a sentence are shown. The rest are steps of something already listed (a photo uploaded for a product).
  const where = { ...team, action: { in: actions }, ...(person ? { actorId: person } : {}), ...(p.createdAt ? { createdAt: p.createdAt } : {}) };
  const [rows, total, actors, members] = await Promise.all([
    db.auditLog.findMany({ where, orderBy: p.orderBy, skip: p.skip, take: p.take }),
    db.auditLog.count({ where }),
    db.auditLog.groupBy({ by: ['actorId'], where: { ...team, action: { in: Object.keys(words) }, actorId: { not: null } } }),
    kind === 'store' ? db.sellerMember.findMany({ where: team, select: { userId: true } }) : db.organizationMember.findMany({ where: team, select: { userId: true } }),
  ]);
  const current = new Set(members.map((x) => x.userId));
  const everyone = [...new Set([...current, ...actors.map((a) => a.actorId).filter((id) => UUID.test(id))])];
  const users = await db.user.findMany({ where: { id: { in: everyone } }, select: { id: true, name: true } });
  const people = users.map((u) => ({ id: u.id, name: u.name, left: !current.has(u.id) })).sort((a, b) => a.left - b.left || a.name.localeCompare(b.name));
  const nameOf = new Map(people.map((u) => [u.id, u.left ? `${u.name} (left the team)` : u.name]));
  const about = await subjects(db, rows);
  const entries = rows.map((r) => {
    const [g, sentence] = words[r.action];
    const x = about(r);
    const text = x ? sentence.replace('{x}', () => x) : sentence.replace(/:? ?\{x\}/, '').trim() || readable(r.action);
    return { id: r.id, at: r.createdAt, person: r.actorId ? nameOf.get(r.actorId) ?? 'Someone' : null, group: g, text, detail: detailOf(r), changes: changesOf(r) };
  });
  sendList(res, p, {
    key: 'entries', rows: entries, total, filename: 'team-activity', extra: { people, groups: Object.entries(GROUPS[kind]).map(([value, label]) => ({ value, label })) },
    toCsvRow: (e) => ({
      'Date and time (IST)': new Date(e.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }), Person: e.person ?? '', Area: GROUPS[kind][e.group], 'What happened': e.text,
      Changes: e.changes.map((c) => (c.from === null ? `${c.label}: ${c.to}` : `${c.label}: ${c.from} → ${c.to}`)).join('; '), Note: e.detail ?? '',
    }),
  });
}
