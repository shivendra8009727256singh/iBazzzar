'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Package, Truck, RotateCcw, FileText, FileCheck2, AlertTriangle, IndianRupee, Star, Plus } from 'lucide-react';
import { api } from '@/lib/api';
import { formatMoney } from '@/lib/format';
import { DailyBars } from '@/components/charts';
import { Alert, Empty, PageHeader, Spinner, Stat, StatusBadge, Stars, ErrorState } from '@/components/ui';
import { useActiveStore, useIsOwnStore, useStoreBase, useStoreCan } from '@/components/store-base';

type Overview = {
  store: { name: string; status: string; role: string; slug: string; payoutAccount: { verified: boolean } | null };
  pending?: boolean;
  queues?: { toPack: number; toShip: number; returns: number; rfqs: number; posToConfirm: number; lowStock: number };
  // Money is null for roles that can't see sales and earnings (canSeeMoney false).
  metrics?: { revenue30dPaise: number | null; orders30d: number; rating: { average: number; count: number } | null; payablePaise: number | null };
  series?: { date: string; orders: number; revenuePaise: number | null }[];
  topProducts?: { name: string; units: number; revenuePaise: number | null }[];
  canSeeMoney?: boolean;
};

export default function SellerOverview() {
  const b = useStoreBase();
  const ownStore = useIsOwnStore();
  const can = useStoreCan();
  const member = useActiveStore();
  const eyebrow = ownStore ? 'Our store' : member && member.role !== 'OWNER' && member.roleName ? `Seller hub · you work here as ${member.roleName}` : 'Seller hub';
  const { data, error, refetch } = useQuery({ queryKey: [b, 'seller-overview'], queryFn: () => api<Overview>(`${b}/overview`) });
  if (error) return <ErrorState error={error} onRetry={refetch} />;
  if (!data) return <Spinner />;
  if (data.pending) {
    return (
      <>
        <PageHeader eyebrow={eyebrow} title={data.store.name} />
        <div className="card"><Empty title={data.store.status === 'PENDING' ? 'Application under review' : 'Store not active'} body={data.store.status === 'PENDING' ? 'Our team checks your store and tax details, usually within one working day. You’ll get a notification when you can start listing.' : 'Please contact seller support for details.'} action={<StatusBadge status={data.store.status} />} /></div>
      </>
    );
  }
  const q = data.queues!;
  const m = data.metrics!;
  const money = data.canSeeMoney !== false;
  // Only the work this person's role can open.
  const tasks = [
    { n: q.toPack, label: 'orders to pack', href: `${b}/orders?status=PENDING`, icon: Package, needs: 'orders.view' },
    { n: q.toShip, label: 'packed, ready to ship', href: `${b}/orders?status=PACKED`, icon: Truck, needs: 'orders.view' },
    { n: q.returns, label: 'returns to handle', href: `${b}/returns`, icon: RotateCcw, needs: 'orders.view' },
    { n: q.rfqs, label: 'quotation requests', href: `${b}/rfqs`, icon: FileText, needs: 'b2b.view' },
    { n: q.posToConfirm, label: 'POs to confirm', href: `${b}/purchase-orders`, icon: FileCheck2, needs: 'b2b.view' },
    { n: q.lowStock, label: 'listings low on stock', href: `${b}/products?filter=low`, icon: AlertTriangle, needs: 'products.view' },
  ].filter((t) => t.n > 0 && can(t.needs));
  return (
    <>
      <PageHeader eyebrow={eyebrow} title={data.store.name} actions={<><Link href={`/sellers/${data.store.slug}`} className="btn btn-outline">View storefront</Link>{can('products.manage') && <Link href={`${b}/products/new`} className="btn btn-primary"><Plus size={16} />Add product</Link>}</>} />
      {!ownStore && data.store.role === 'OWNER' && !data.store.payoutAccount && <div className="mb-5"><Alert tone="warning" title="Add your bank account">Payouts are made only to a verified bank account. <Link href={`${b}/settings`} className="underline">Add it in store settings</Link>.</Alert></div>}
      <div className="grid gap-4 grid-cols-2 xl:grid-cols-4 mb-6">
        {money && <Stat label="Sales, last 30 days" value={formatMoney(m.revenue30dPaise ?? 0)} icon={<IndianRupee size={18} />} tone="gold" />}
        <Stat label="Orders, last 30 days" value={m.orders30d} icon={<Package size={18} />} />
        <Stat label="Customer rating" value={m.rating ? <Stars value={m.rating.average} count={m.rating.count} /> : '—'} icon={<Star size={18} />} tone="gold" />
        {ownStore
          ? <Stat label="Commission & payouts" value="None" hint="Sales are the company’s own revenue — see Profit" icon={<IndianRupee size={18} />} />
          : money && <Stat label="Payable balance" value={formatMoney(m.payablePaise ?? 0)} hint="Delivered sales minus commission and refunds" icon={<IndianRupee size={18} />} />}
      </div>
      <div className="grid gap-6 xl:grid-cols-[1.6fr_1fr]">
        <section className="card card-pad">{money
          ? <DailyBars data={data.series!} value={(d: { revenuePaise: number | null }) => d.revenuePaise ?? 0} format={formatMoney} label="Sales" />
          : <DailyBars data={data.series!} value={(d: { orders: number }) => d.orders} format={(n: number) => String(n)} label="Orders" />}</section>
        <section className="card card-pad">
          <h2 className="text-lg mb-3">Needs your attention</h2>
          {tasks.length ? <ul className="grid gap-2">{tasks.map((t) => <li key={t.label}><Link href={t.href} className="flex items-center gap-3 rounded-xl border border-line p-3 hover:border-forest"><t.icon size={18} className="text-forest" /><span className="flex-1"><strong>{t.n}</strong> {t.label}</span>→</Link></li>)}</ul>
            : <p className="text-muted text-sm">All caught up. Nice work.</p>}
        </section>
      </div>
      <section className="card card-pad mt-6">
        <h2 className="text-lg mb-3">Top products this month</h2>
        {data.topProducts!.length ? <div className="table-wrap border-0"><table className="table"><thead><tr><th>Product</th><th className="text-right">Units</th>{money && <th className="text-right">Revenue</th>}</tr></thead><tbody>{data.topProducts!.map((t) => <tr key={t.name}><td>{t.name}</td><td className="text-right">{t.units}</td>{money && <td className="text-right">{formatMoney(t.revenuePaise ?? 0)}</td>}</tr>)}</tbody></table></div>
          : <p className="text-muted text-sm">Sales appear here once customers start ordering.</p>}
      </section>
    </>
  );
}
