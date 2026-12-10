'use client';
import { BrandLoader } from './brand-loader';
import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/format';
import type { User } from '@/lib/types';
import { useSession } from './providers';
import { Avatar } from './profile-photo';

export type NavItem = { href: string; label: string; icon: LucideIcon; exact?: boolean; badge?: number };

/**
 * Signed-in area with a side menu (desktop) and a scrollable tab row (mobile). Pages still rely on the API for access control.
 * On desktop it fills the screen below the header: the menu stays put and only the page on the right scrolls (no footer).
 */
export function WorkspaceShell({ title, nav, children, header, gate }: { title: string; nav: NavItem[]; children: React.ReactNode; header?: React.ReactNode; gate?: (u: User) => React.ReactNode | null }) {
  const { user, loading } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  useEffect(() => { if (!loading && !user) router.replace(`/login?next=${encodeURIComponent(pathname)}`); }, [loading, user, router, pathname]);
  // The layout stays mounted between pages, so a new page starts at the top of the pane.
  const pane = useRef<HTMLElement>(null);
  useEffect(() => { pane.current?.scrollTo({ top: 0 }); }, [pathname]);
  if (loading || !user) return <BrandLoader fullScreen size="lg" label="Checking your session" />;
  const blocked = gate?.(user);
  const active = (n: NavItem) => (n.exact ? pathname === n.href : pathname === n.href || pathname.startsWith(`${n.href}/`));
  return (
    <div className="container-page py-6 md:py-8 lg:py-0 lg:flex lg:flex-col lg:h-[calc(100dvh_-_var(--site-header-h,77px))] print:h-auto print:block">
      {header && <div className="shrink-0 lg:pt-6 print:hidden">{header}</div>}
      <div className="grid gap-6 lg:grid-cols-[230px_1fr] lg:grid-rows-[minmax(0,1fr)] lg:flex-1 lg:min-h-0 print:block">
        <aside aria-label={`${title} menu`} className="min-w-0 lg:py-6 lg:overflow-y-auto no-scrollbar print:hidden">
          <div className="lg:rounded-3xl lg:bg-white lg:border lg:border-line lg:shadow-card lg:p-3">
          <div className="hidden lg:flex items-center gap-3 px-2 pt-1 pb-3 mb-2 border-b border-line">
            <Avatar name={user.name} url={user.avatarUrl} rounded="rounded-xl" className="size-10 bg-gradient-to-br from-emerald to-forest text-gold-light font-display font-normal text-sm" />
            <span className="min-w-0"><span className="block font-semibold text-[14.5px] truncate">{user.name}</span><span className="block text-[12px] text-muted">{title}</span></span>
          </div>
          <nav className="flex lg:flex-col gap-1.5 lg:gap-0.5 overflow-x-auto no-scrollbar -mx-4 px-4 lg:mx-0 lg:px-0 pb-2 lg:pb-0">
            {nav.map((n) => (
              <Link key={n.href} href={n.href} aria-current={active(n) ? 'page' : undefined}
                className={cn('flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-[14.5px] font-medium whitespace-nowrap transition max-lg:border', active(n) ? 'bg-emerald text-white max-lg:border-emerald shadow-card' : 'text-ink hover:bg-mint max-lg:bg-white max-lg:border-line')}>
                <n.icon size={17} className={active(n) ? 'text-gold-light' : 'text-forest'} />{n.label}
                {!!n.badge && <span className={cn('ml-auto rounded-full px-1.5 text-[11px] font-bold', active(n) ? 'bg-gold-light text-deep' : 'bg-gold/20 text-gold-ink')}>{n.badge}</span>}
              </Link>
            ))}
          </nav>
          </div>
        </aside>
        <section ref={pane} data-workspace-pane className="min-w-0 lg:relative lg:overflow-y-auto lg:overscroll-contain lg:py-6 lg:px-2 lg:-mx-2 pane-scroll print:overflow-visible print:p-0 print:m-0">{blocked ?? children}</section>
      </div>
    </div>
  );
}
