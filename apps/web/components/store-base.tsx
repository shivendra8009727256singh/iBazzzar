'use client';
import { createContext, useContext } from 'react';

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
