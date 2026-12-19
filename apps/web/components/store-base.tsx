'use client';
import { createContext, useContext } from 'react';
import { useSession } from '@/components/providers';

/**
 * Where the store screens are running: the seller hub ('/seller') or IBazzzar's own store inside the admin console
 * ('/admin/store'). The same value prefixes API calls (the API mounts the same routes under /api/seller and
 * /api/admin/store) and in-app links, so one set of screens serves both.
 */
const StoreBase = createContext('/seller');

export const StoreBaseProvider = StoreBase.Provider;
export const useStoreBase = () => useContext(StoreBase);
/** True when the screens are running inside the admin console for IBazzzar's own store. */
export const useIsOwnStore = () => useContext(StoreBase) !== '/seller';

/** The store the signed-in person is working in (seller hub). */
export function useActiveStore() {
  const { user } = useSession();
  return user?.stores.find((s) => s.id === user.activeStoreId) ?? user?.stores[0] ?? null;
}

/**
 * What the signed-in person may do in this store, for showing or hiding buttons. The API checks every request itself;
 * this only keeps people from seeing actions that would refuse them. The own store (admin console) allows everything.
 */
export function useStoreCan() {
  const ownStore = useIsOwnStore();
  const store = useActiveStore();
  return (permission: string) => ownStore || store?.role === 'OWNER' || (store?.permissions ?? []).includes(permission);
}

/** True for the store's owner (the bank account and handing over the store are theirs alone). */
export function useIsStoreOwner() {
  const ownStore = useIsOwnStore();
  const store = useActiveStore();
  return ownStore || store?.role === 'OWNER';
}
