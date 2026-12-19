'use client';
import { useSession } from '@/components/providers';

/**
 * What the signed-in person may do in the business account they work in, for showing or hiding buttons. The API checks
 * every request itself.
 */
export function useOrgCan() {
  const { user } = useSession();
  const org = user?.organizations.find((o) => o.id === user.activeOrganizationId) ?? user?.organizations[0];
  return (permission: string) => (org?.permissions ?? []).includes(permission);
}
