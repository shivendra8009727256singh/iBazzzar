// Store team roles: the built-in roles every store has, the owner's custom roles, and who holds which.
// What each permission allows is decided route by route in modules/seller.js and modules/deals.js (storeCan).
import { DomainError, storeRoleDefaults, storeRoleKeys, normalizeStorePermissions } from '../../../../packages/shared/src/index.js';

/** Custom roles one store may have, so the list stays readable. */
export const MAX_CUSTOM_ROLES = 20;

/**
 * Makes sure a store has its built-in roles (new stores, and stores created before roles existed, get them on first use).
 * Safe to call any number of times, also from two requests at once.
 */
export async function ensureStoreRoles(tx, storeId) {
  const have = await tx.storeRole.findMany({ where: { storeId, key: { not: null } }, select: { key: true } });
  const missing = storeRoleKeys.filter((k) => !have.some((r) => r.key === k));
  if (missing.length) {
    await tx.storeRole.createMany({
      data: missing.map((key) => ({ storeId, key, name: storeRoleDefaults[key].name, permissions: storeRoleDefaults[key].permissions })),
      skipDuplicates: true,
    });
  }
}

/** A store's role by key (MANAGER…), created if missing. */
export async function builtInRole(tx, storeId, key) {
  await ensureStoreRoles(tx, storeId);
  return tx.storeRole.findUnique({ where: { storeId_key: { storeId, key } } });
}

/** A role of this store, or a 404 (never another store's role). */
export async function roleOfStore(tx, storeId, roleId) {
  const role = await tx.storeRole.findUnique({ where: { id: roleId } });
  if (!role || role.storeId !== storeId) throw new DomainError('Role not found', 404);
  return role;
}

/** Built-in roles in their fixed order, then custom roles by name; each with how many people hold it. */
export async function storeRoles(tx, storeId) {
  await ensureStoreRoles(tx, storeId);
  const rows = await tx.storeRole.findMany({ where: { storeId }, include: { _count: { select: { members: true } } } });
  const order = (r) => (r.key ? storeRoleKeys.indexOf(r.key) : storeRoleKeys.length);
  return rows.sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name)).map(roleView);
}

export function roleView(r) {
  const builtIn = r.key ? storeRoleDefaults[r.key] : null;
  return {
    id: r.id, key: r.key, name: r.name, builtIn: !!builtIn, description: builtIn?.description ?? null,
    permissions: normalizeStorePermissions(r.permissions),
    // A built-in role the owner has changed can be put back to how it started.
    customised: !!builtIn && normalizeStorePermissions(r.permissions).join() !== normalizeStorePermissions(builtIn.permissions).join(),
    members: r._count?.members ?? undefined,
  };
}

/** Throws when another role in the store already uses this name (names are compared without case or outer spaces). */
export async function assertNameFree(tx, storeId, name, exceptId = null) {
  // "Owner" is how the team list shows the owner; a role with that name would mislead.
  if (/^owner$/i.test(name.trim())) throw new DomainError('“Owner” is reserved for the store owner. Choose another name.', 400, { name: 'Choose a different name' });
  const clash = await tx.storeRole.findFirst({ where: { storeId, name: { equals: name.trim(), mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) } });
  if (clash) throw new DomainError(`There is already a role called “${clash.name}”`, 409, { name: 'Choose a different name' });
}
