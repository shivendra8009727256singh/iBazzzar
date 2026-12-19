// Marketplace staff roles and what each may do. ADMIN is the Admin and holds every capability.
// The API enforces these on every staff route; the console only uses them to decide what to show.
export const staffRoles = {
  ADMIN: { label: 'Admin', description: 'Full control, including staff roles and platform settings' },
  OPERATIONS: { label: 'Operations manager', description: 'Approvals, catalogue, orders, returns, B2B, content and media' },
  FINANCE: { label: 'Finance manager', description: 'Payments, refunds, commissions, settlements, payouts and reports' },
  SUPPORT: { label: 'Support agent', description: 'Support tickets and read-only customer and order lookups' },
};

export const allCapabilities = [
  'dashboard', 'users.view', 'users.manage', 'staff.manage', 'approvals.manage', 'catalogue.manage',
  'orders.view', 'orders.manage', 'b2b.view', 'finance.view', 'finance.manage', 'returns.manage',
  'promotions.manage', 'cms.manage', 'media.manage', 'notifications.send', 'support.manage',
  'reports.view', 'audit.view', 'settings.manage', 'shipping.manage', 'store.manage',
];

const capabilities = {
  ADMIN: allCapabilities,
  OPERATIONS: ['dashboard', 'users.view', 'approvals.manage', 'catalogue.manage', 'orders.view', 'orders.manage', 'b2b.view',
    'returns.manage', 'promotions.manage', 'cms.manage', 'media.manage', 'notifications.send', 'reports.view', 'support.manage', 'shipping.manage'],
  FINANCE: ['dashboard', 'users.view', 'orders.view', 'b2b.view', 'finance.view', 'finance.manage', 'reports.view'],
  SUPPORT: ['users.view', 'orders.view', 'support.manage'],
};

/** True when any of the given staff roles grants the capability. */
export function can(roles, capability) {
  const list = Array.isArray(roles) ? roles : [roles];
  return list.some((role) => (capabilities[role] || []).includes(capability));
}

export const isStaffRole = (role) => role in staffRoles;
export const capabilitiesFor = (roles) => [...new Set((Array.isArray(roles) ? roles : [roles]).flatMap((r) => capabilities[r] || []))];

/** Business team permissions. Approval rules are enforced server-side in the purchase-order service. */
export const orgPermissions = {
  // policy.manage: the company's approval limit. With activity.view it stays with the owner, so an Admin can neither
  // loosen the approval rule for themselves nor act unseen.
  OWNER: ['rfq.create', 'quote.decide', 'po.approve', 'po.checkout', 'team.manage', 'settings.manage', 'orders.view', 'policy.manage', 'activity.view', 'ownership.transfer'],
  ADMIN: ['rfq.create', 'quote.decide', 'po.approve', 'po.checkout', 'team.manage', 'settings.manage', 'orders.view'],
  APPROVER: ['rfq.create', 'quote.decide', 'po.approve', 'po.checkout', 'orders.view'],
  BUYER: ['rfq.create', 'quote.decide', 'po.checkout', 'orders.view'],
  FINANCE: ['orders.view'],
};
/** The roles someone can be given in a business account, in the order they are offered. */
export const orgRoles = {
  BUYER: { name: 'Buyer', description: 'Asks for quotations and places orders' },
  APPROVER: { name: 'Approver', description: 'Buys, and approves other people’s purchase orders' },
  FINANCE: { name: 'Finance', description: 'Sees orders, dues, statements and spending; gets payment reminders; can’t buy' },
  ADMIN: { name: 'Admin', description: 'Buys and approves, and manages the team, departments and addresses' },
  OWNER: { name: 'Owner', description: 'Everything, including the approval limit, Admins and the activity log' },
};
export const orgCan = (role, permission) => (orgPermissions[role] || []).includes(permission);

// ───────────── Seller store team ─────────────
// The owner can do everything. Everyone else works through a role: one of the built-in roles below (whose permissions the
// owner may adjust) or a custom role the owner creates. The bank account, payouts, the team itself and handing over the
// store are never part of a role: they stay with the owner.

/** What a store role can be allowed to do, grouped for the role editor. `needs` are switched on with it. */
export const storePermissions = [
  { key: 'products.view', group: 'Products', label: 'See products and stock' },
  { key: 'products.manage', group: 'Products', label: 'Add and edit products, photos and prices', needs: ['products.view'] },
  { key: 'stock.manage', group: 'Products', label: 'Change stock levels', needs: ['products.view'] },
  { key: 'deals.manage', group: 'Products', label: 'Run deals and join IBazzzar sales', needs: ['products.view'] },
  { key: 'orders.view', group: 'Orders', label: 'See orders, customers’ delivery details and invoices' },
  { key: 'orders.fulfil', group: 'Orders', label: 'Pack and ship orders, update tracking', needs: ['orders.view'] },
  { key: 'orders.cancel', group: 'Orders', label: 'Cancel orders', needs: ['orders.view'] },
  { key: 'returns.manage', group: 'Orders', label: 'Accept, decline and receive returns', needs: ['orders.view'] },
  { key: 'b2b.view', group: 'Business buyers', label: 'See quotation requests and purchase orders' },
  { key: 'b2b.manage', group: 'Business buyers', label: 'Send quotations, reply to buyers and confirm purchase orders', needs: ['b2b.view', 'products.view'] },
  { key: 'reviews.view', group: 'Customers', label: 'See product reviews' },
  { key: 'finance.view', group: 'Money', label: 'See sales figures, earnings and settlements' },
  { key: 'settings.manage', group: 'Store', label: 'Edit the store profile, phone, pickup address and COD' },
];
export const storePermissionKeys = storePermissions.map((p) => p.key);

/** The built-in roles every store has, with their starting permissions. */
export const storeRoleDefaults = {
  MANAGER: { name: 'Manager', description: 'Runs the store day to day: everything except the bank account, payouts and the team.', permissions: storePermissionKeys },
  CATALOGUE: { name: 'Catalogue', description: 'Products, photos, prices, stock and deals.', permissions: ['products.view', 'products.manage', 'stock.manage', 'deals.manage', 'reviews.view'] },
  ORDERS: { name: 'Orders & packing', description: 'Packs and ships orders, handles cancellations and returns.', permissions: ['orders.view', 'orders.fulfil', 'orders.cancel', 'returns.manage', 'products.view'] },
  ACCOUNTS: { name: 'Accounts', description: 'Sees sales, earnings, settlements and purchase orders. Changes nothing.', permissions: ['finance.view', 'orders.view', 'b2b.view'] },
  SUPPORT: { name: 'Support', description: 'Answers business buyers and reads orders and reviews.', permissions: ['products.view', 'orders.view', 'reviews.view', 'b2b.view', 'b2b.manage'] },
};
export const storeRoleKeys = Object.keys(storeRoleDefaults);

/** Keeps only known permissions and adds what each one needs (editing products needs seeing them), in a stable order. */
export function normalizeStorePermissions(list) {
  const chosen = new Set((list ?? []).filter((p) => storePermissionKeys.includes(p)));
  for (const p of storePermissions) if (chosen.has(p.key)) for (const n of p.needs ?? []) chosen.add(n);
  return storePermissionKeys.filter((k) => chosen.has(k));
}

/** What a store member may do: everything for the owner, otherwise their role's permissions. */
export function storeMemberCan(member, permission) {
  if (!member) return false;
  if (member.role === 'OWNER' || member.coOwner) return true;
  return (member.permissions ?? []).includes(permission);
}
