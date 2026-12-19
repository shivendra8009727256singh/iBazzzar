'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { LayoutDashboard, Boxes, ClipboardList, RotateCcw, FileText, FileCheck2, Wallet, Star, Settings, Store, Zap, Users } from 'lucide-react';
import { post, setShownTeams } from '@/lib/api';
import { WorkspaceShell } from '@/components/workspace';
import { useSession } from '@/components/providers';
import { Empty } from '@/components/ui';
import { PausedTeams } from '@/components/team-invitations';
import { TeamScope } from '@/components/team-scope';

// `needs`: the store permission a page needs ('team' for the owner and co-owners). Pages without it are for every member.
const NAV = [
  { href: '/seller', label: 'Overview', icon: LayoutDashboard, exact: true },
  { href: '/seller/products', label: 'Products & stock', icon: Boxes, needs: 'products.view' },
  { href: '/seller/deals', label: 'Deals', icon: Zap, needs: 'deals.manage' },
  { href: '/seller/orders', label: 'Orders', icon: ClipboardList, needs: 'orders.view' },
  { href: '/seller/returns', label: 'Returns', icon: RotateCcw, needs: 'orders.view' },
  { href: '/seller/rfqs', label: 'Quotation requests', icon: FileText, needs: 'b2b.view' },
  { href: '/seller/purchase-orders', label: 'Purchase orders', icon: FileCheck2, needs: 'b2b.view' },
  { href: '/seller/payments', label: 'Payments', icon: Wallet, needs: 'finance.view' },
  { href: '/seller/reviews', label: 'Reviews', icon: Star, needs: 'reviews.view' },
  { href: '/seller/team', label: 'Team & roles', icon: Users, needs: 'team' },
  { href: '/seller/settings', label: 'Store settings', icon: Settings },
];

function StoreSwitcher() {
  const { user } = useSession();
  const qc = useQueryClient();
  if (!user || user.stores.length < 2) return null;
  return (
    <label className="flex items-center gap-2 text-sm mb-5"><Store size={16} className="text-forest" />Working in
      <select className="input w-auto min-h-[38px] py-1" value={user.activeStoreId ?? ''} onChange={async (e) => { const storeId = e.target.value; await post('/auth/context', { storeId }); setShownTeams({ storeId }); qc.invalidateQueries(); }}>
        {user.stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
    </label>
  );
}

export default function SellerLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { user } = useSession();
  const activeStore = user?.stores.find((s) => s.id === user.activeStoreId) ?? user?.stores[0];
  // Team members see only the pages their role allows, so no menu item leads to a refusal.
  const allowed = (needs?: string) => !needs || activeStore?.role === 'OWNER' || (needs === 'team' ? !!activeStore?.coOwner : (activeStore?.permissions ?? []).includes(needs));
  const nav = NAV.filter((n) => allowed(n.needs));
  const section = NAV.filter((n) => (n.exact ? pathname === n.href : pathname.startsWith(n.href))).at(-1);
  // Adding or editing a product is more than seeing the list.
  const current = /^\/seller\/products\/(new|[^/]+\/edit)/.test(pathname) ? { needs: 'products.manage' } : section;
  if (pathname === '/seller/register') return <>{children}</>;
  return (
    <WorkspaceShell title="Seller hub" nav={nav} header={<StoreSwitcher />}
      gate={(u) => {
        if (!u.stores.length && u.pausedTeams?.some((t) => t.kind === 'store')) return <PausedTeams teams={u.pausedTeams.filter((t) => t.kind === 'store')} />;
        if (!u.stores.length) return <div className="card"><Empty icon={<Store size={26} />} title="Open your IBazzzar store" body="Apply with your store and tax details. We review applications before you can list products." action={<Link href="/seller/register" className="btn btn-primary">Apply to sell</Link>} /></div>;
        const store = u.stores.find((s) => s.id === u.activeStoreId) ?? u.stores[0];
        if (store.status !== 'APPROVED' && pathname !== '/seller') return <div className="card"><Empty icon={<Store size={26} />} title="Your application is under review" body="You’ll be able to list products once our team approves your store." /></div>;
        if (current && !allowed(current.needs)) return <><h1 className="sr-only">Not part of your role</h1><div className="card"><Empty icon={<Store size={26} />} title="This page isn’t part of your role" body={`You work here as ${store.roleName ?? 'a team member'}. Ask the store owner if you need access.`} /></div></>;
        return null;
      }}>
      <TeamScope id={user?.activeStoreId ?? null} area="seller">{children}</TeamScope>
    </WorkspaceShell>
  );
}
