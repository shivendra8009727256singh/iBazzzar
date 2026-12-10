'use client';
// IBazzzar's own store in the admin console. The day-to-day screens (products, stock, orders, returns, quotations,
// reviews) are the seller hub's own screens running against /api/admin/store; setup, settings and the profit report
// are specific to the own store.
import { Suspense, useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { BadgeCheck, Download, Store, Warehouse, TrendingUp } from 'lucide-react';
import { api, patch, post } from '@/lib/api';
import { formatMoney, cn } from '@/lib/format';
import { Alert, Badge, Button, Checkbox, Field, Input, Select, Spinner, Textarea, useFormErrors, ErrorState } from '../ui';
import { PostalFields, TaxFields, cleanTax, type Postal, type TaxIdentity } from '../business-fields';
import { StoreBaseProvider } from '../store-base';
import { downloadCsv, MonthPicker } from '../business-bits';
import { Section } from './kit';
import SellerOverview from '@/app/seller/page';
import SellerProductsPage from '@/app/seller/products/page';
import NewProductPage from '@/app/seller/products/new/page';
import EditProductPage from '@/app/seller/products/[id]/edit/page';
import SellerOrdersPage from '@/app/seller/orders/page';
import SellerReturnsPage from '@/app/seller/returns/page';
import SellerRfqsPage from '@/app/seller/rfqs/page';
import SellerPosPage from '@/app/seller/purchase-orders/page';
import SellerPurchaseOrderDocumentPage from '@/app/seller/purchase-orders/[id]/page';
import SellerReviewsPage from '@/app/seller/reviews/page';
import SellerDealsPage from '@/app/seller/deals/page';

type Details = TaxIdentity & {
  name: string; description: string; legalName: string; contactPhone: string; pickupAddress: Postal; warehouseName: string;
  primaryCategory: string; codEnabled: boolean; handlingDays: number; open: boolean;
};
type StoreSettings = Details & { id: string; slug: string; status: string };
type OwnStoreResponse = { store: StoreSettings | null; categories?: string[]; convertible?: { id: string; name: string; legalName: string }[]; defaults?: { legalName: string; gstin: string; contactPhone: string; pickupAddress: Postal | null } };

const BASE = '/admin/store';
const useOwnStore = () => useQuery({ queryKey: ['admin', 'own-store'], queryFn: () => api<OwnStoreResponse>('/admin/own-store') });
const useTopCategories = () => useQuery({ queryKey: ['categories-top'], queryFn: async () => (await api<{ categories: { name: string; parentId: string | null }[] }>('/categories')).categories.filter((c) => !c.parentId).map((c) => c.name) });

/** Name, legal details, GST, warehouse, address and selling options — the same form for setup and for later changes. */
function DetailsForm({ initial, categories, submitLabel, onSubmit }: { initial: Details; categories: string[]; submitLabel: string; onSubmit: (d: Details) => Promise<void> }) {
  const [d, setD] = useState<Details>(initial);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors();
  const set = (patchValue: Partial<Details>) => setD((x) => ({ ...x, ...patchValue }));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); errors.clear();
    try { await onSubmit(d); } catch (err) { errors.set(err); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="grid gap-5" noValidate>
      {errors.message && <Alert>{errors.message}</Alert>}
      <section className="card card-pad grid gap-4">
        <h2 className="text-lg flex items-center gap-2"><Store size={18} />Store</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Store name" required error={errors.field('name')} hint="Shown to customers on every product"><Input value={d.name} onChange={(e) => set({ name: e.target.value })} /></Field>
          <Field label="Main category" required error={errors.field('primaryCategory')}>
            <Select value={d.primaryCategory} onChange={(e) => set({ primaryCategory: e.target.value })}><option value="">Select…</option>{categories.map((c) => <option key={c} value={c}>{c}</option>)}</Select>
          </Field>
        </div>
        <Field label="About the store" required error={errors.field('description')} hint={`${d.description.length}/1000 · at least 20 characters`}><Textarea rows={3} maxLength={1000} value={d.description} onChange={(e) => set({ description: e.target.value })} /></Field>
        <Checkbox checked={d.open} onChange={(e) => set({ open: e.target.checked })} label="Store is open" hint="Untick to take every product off sale at once (orders already placed can still be fulfilled)." />
      </section>
      <section className="card card-pad grid gap-4">
        <h2 className="text-lg">Company and GST</h2>
        <p className="text-sm text-muted">Printed on every tax invoice from this store. Without a GSTIN, invoices are issued as a bill of supply; add the GSTIN here when you have it and new invoices use it straight away.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Legal name of the company" required error={errors.field('legalName')} className="sm:col-span-2"><Input value={d.legalName} onChange={(e) => set({ legalName: e.target.value })} /></Field>
          <Field label="Contact phone" required error={errors.field('contactPhone')}><Input inputMode="numeric" maxLength={10} value={d.contactPhone} onChange={(e) => set({ contactPhone: e.target.value.replace(/\D/g, '') })} /></Field>
        </div>
        <TaxFields value={d} onChange={(t) => set(t)} err={(k) => errors.field(k)} />
      </section>
      <section className="card card-pad grid gap-4">
        <h2 className="text-lg flex items-center gap-2"><Warehouse size={18} />Warehouse and dispatch</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Warehouse name" required error={errors.field('warehouseName')}><Input value={d.warehouseName} onChange={(e) => set({ warehouseName: e.target.value })} /></Field>
          <Field label="Days to dispatch" error={errors.field('handlingDays')} hint="Added to delivery estimates"><Input inputMode="numeric" value={String(d.handlingDays)} onChange={(e) => set({ handlingDays: Number(e.target.value.replace(/\D/g, '') || 0) })} /></Field>
        </div>
        <PostalFields value={d.pickupAddress} onChange={(v) => set({ pickupAddress: v })} err={(k) => errors.field(`pickupAddress.${k}`)} />
        <Checkbox checked={d.codEnabled} onChange={(e) => set({ codEnabled: e.target.checked })} label="Offer cash on delivery" />
      </section>
      <Button type="submit" size="lg" className="justify-self-start" loading={busy}>{submitLabel}</Button>
    </form>
  );
}

const toPayload = (d: Details) => ({
  name: d.name, description: d.description, legalName: d.legalName, contactPhone: d.contactPhone, pickupAddress: d.pickupAddress,
  warehouseName: d.warehouseName, primaryCategory: d.primaryCategory, codEnabled: d.codEnabled, handlingDays: d.handlingDays, open: d.open,
  ...cleanTax(d),
});

/** First visit: create the store, or make an existing seller store the own store. */
function Setup({ data, onDone }: { data: OwnStoreResponse; onDone: () => void }) {
  const [existing, setExisting] = useState('');
  const [busy, setBusy] = useState(false);
  const def = data.defaults;
  const initial: Details = {
    name: '', description: '', legalName: def?.legalName ?? '', contactPhone: (def?.contactPhone ?? '').replace(/\D/g, '').slice(-10),
    businessType: 'PRIVATE_LIMITED', gstRegistered: !!def?.gstin, gstin: def?.gstin || undefined,
    pickupAddress: { line1: def?.pickupAddress?.line1 ?? '', line2: def?.pickupAddress?.line2 ?? '', city: def?.pickupAddress?.city ?? '', state: def?.pickupAddress?.state ?? '', pincode: def?.pickupAddress?.pincode ?? '' },
    warehouseName: '', primaryCategory: data.categories?.[0] ?? '', codEnabled: true, handlingDays: 1, open: true,
  };
  return (
    <Section title="Set up IBazzzar’s own store" description="Sell your own products from this console. The store takes no commission and no payouts — its sales are the company’s own revenue — and its products go live straight away. Everything here can be changed later.">
      <DetailsForm initial={initial} categories={data.categories ?? []} submitLabel="Create the store" onSubmit={async (d) => { await post('/admin/own-store/setup', toPayload(d)); toast.success('Your store is ready'); onDone(); }} />
      {!!data.convertible?.length && (
        <section className="card card-pad grid gap-3 mt-5 max-w-2xl">
          <h2 className="text-lg">Already have a seller account for it?</h2>
          <p className="text-sm text-muted">Turn that store into the own store instead: its products, stock, orders and reviews stay, commission becomes 0% and it is run from here from now on.</p>
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Store"><Select value={existing} onChange={(e) => setExisting(e.target.value)}><option value="">Choose…</option>{data.convertible.map((s) => <option key={s.id} value={s.id}>{s.name} — {s.legalName}</option>)}</Select></Field>
            <Button variant="outline" loading={busy} disabled={!existing} onClick={async () => { setBusy(true); try { await post('/admin/own-store/setup', { existingStoreId: existing }); toast.success('That store is now the own store'); onDone(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); } }}>Use this store</Button>
          </div>
        </section>
      )}
    </Section>
  );
}

function SettingsPage({ store }: { store: StoreSettings }) {
  const qc = useQueryClient();
  const categories = useTopCategories();
  if (!categories.data) return <Spinner />;
  const initial: Details = { ...store, gstin: store.gstin ?? undefined, pan: store.pan ?? undefined, pickupAddress: { line2: '', ...store.pickupAddress } };
  return (
    <Section title="Store settings" description="Every detail can be changed at any time; each change is recorded in the audit log.">
      <DetailsForm key={store.id} initial={initial} categories={categories.data} submitLabel="Save changes" onSubmit={async (d) => { await patch('/admin/own-store', toPayload(d)); toast.success('Store updated'); await qc.invalidateQueries({ queryKey: ['admin', 'own-store'] }); }} />
    </Section>
  );
}

type Profit = {
  store: string; from: string; to: string;
  summary: { orders: number; units: number; salesPaise: number; gstPaise: number; netSalesPaise: number; shippingPaise: number; costPaise: number; refundsPaise: number; grossProfitPaise: number; linesMissingCost: number };
  products: { name: string; variant: string; sku: string; units: number; salesPaise: number; netSalesPaise: number; costPaise: number | null; grossProfitPaise: number | null; missingCost: boolean }[];
};

/** Sales, GST, purchase cost and profit for a month, with a CSV for the accountant. */
function ProfitPage() {
  const [month, setMonth] = useState(() => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 7));
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const { data, error, refetch } = useQuery({ queryKey: ['admin', 'own-store', 'profit', month], queryFn: () => api<Profit>(`/admin/own-store/profit?from=${month}-01&to=${last}`) });
  if (error) return <ErrorState error={error} onRetry={refetch} />;
  const s = data?.summary;
  const csv = () => data && downloadCsv(`own-store-profit-${month}.csv`, [
    ['Product', 'Variant', 'SKU', 'Units', 'Sales incl. GST (₹)', 'Sales excl. GST (₹)', 'Purchase cost (₹)', 'Gross profit (₹)'],
    ...data.products.map((p) => [p.name, p.variant, p.sku, p.units, (p.salesPaise / 100).toFixed(2), (p.netSalesPaise / 100).toFixed(2), p.costPaise == null ? '' : (p.costPaise / 100).toFixed(2), p.grossProfitPaise == null ? '' : (p.grossProfitPaise / 100).toFixed(2)]),
  ]);
  const tiles: [string, number | undefined, string?][] = s ? [
    ['Sales (incl. GST)', s.salesPaise], ['GST collected', s.gstPaise], ['Sales (excl. GST)', s.netSalesPaise],
    ['Purchase cost', s.costPaise], ['Gross profit', s.grossProfitPaise, s.grossProfitPaise < 0 ? 'text-danger' : 'text-forest'], ['Refunds', s.refundsPaise],
  ] : [];
  return (
    <Section title="Profit" description="From confirmed orders of this store. Gross profit = sales without GST − purchase cost. Courier and payment-gateway fees aren’t known to the system and aren’t included." actions={<div className="flex flex-wrap items-center gap-2"><MonthPicker value={month} onChange={setMonth} /><Button size="sm" variant="outline" onClick={csv} disabled={!data?.products.length}><Download size={15} />Excel (CSV)</Button></div>}>
      {!data ? <Spinner /> : (
        <div className="grid gap-5">
          {s!.linesMissingCost > 0 && <Alert tone="warning">{s!.linesMissingCost} order line{s!.linesMissingCost === 1 ? ' has' : 's have'} no purchase cost, so profit is overstated. Add the cost on the product (Products → Edit); new orders use it.</Alert>}
          <div className="grid gap-3 grid-cols-2 lg:grid-cols-3">
            {tiles.map(([labelText, value, tone]) => (
              <div key={labelText} className="rounded-2xl border border-line bg-white p-4 shadow-card"><p className="text-sm text-muted">{labelText}</p><p className={cn('mt-1 text-2xl font-bold tabular-nums', tone)}>{formatMoney(value ?? 0)}</p></div>
            ))}
          </div>
          <p className="text-sm text-muted">{s!.orders} order{s!.orders === 1 ? '' : 's'} · {s!.units} unit{s!.units === 1 ? '' : 's'} · delivery charges collected {formatMoney(s!.shippingPaise)}</p>
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Product</th><th className="text-right">Units</th><th className="text-right">Sales</th><th className="text-right">Cost</th><th className="text-right">Gross profit</th></tr></thead>
            <tbody>{data.products.length ? data.products.map((p) => (
              <tr key={`${p.sku}:${p.variant}`}><td><p className="font-semibold">{p.name}</p><p className="text-xs text-muted">{p.variant} · {p.sku}</p></td><td className="text-right tabular-nums">{p.units}</td><td className="text-right tabular-nums">{formatMoney(p.salesPaise)}</td>
                <td className="text-right tabular-nums">{p.costPaise == null ? <Badge tone="warning">No cost</Badge> : formatMoney(p.costPaise)}</td><td className="text-right tabular-nums font-semibold">{p.grossProfitPaise == null ? '—' : formatMoney(p.grossProfitPaise)}</td></tr>
            )) : <tr><td colSpan={5} className="text-center text-muted py-8">No sales in this month yet.</td></tr>}</tbody>
          </table></div>
        </div>
      )}
    </Section>
  );
}

/** The own store's screens, by console path: store, store/products, store/products/new, store/orders, … */
export function OwnStore({ path }: { path: string }) {
  const qc = useQueryClient();
  const { data, error, refetch } = useOwnStore();
  if (error) return <ErrorState error={error} onRetry={refetch} />;
  if (!data) return <Spinner />;
  if (!data.store) {
    if (path !== 'store') return <Alert tone="info" title="The store isn’t set up yet">Set it up first under <Link href="/admin/store" className="underline font-semibold">Our store → Overview</Link>.</Alert>;
    return <Setup data={data} onDone={() => qc.invalidateQueries({ queryKey: ['admin', 'own-store'] })} />;
  }
  const sub = path.replace(/^store\/?/, '');
  const po = sub.match(/^purchase-orders\/([0-9a-f-]{36})$/);
  const edit = sub.match(/^products\/([0-9a-f-]{36})\/edit$/);
  let screen: React.ReactNode;
  if (sub === '') screen = <SellerOverview />;
  else if (sub === 'products') screen = <SellerProductsPage />;
  else if (sub === 'products/new') screen = <NewProductPage />;
  else if (edit) screen = <EditProductPage params={Promise.resolve({ id: edit[1] })} />;
  else if (sub === 'orders') screen = <SellerOrdersPage />;
  else if (sub === 'returns') screen = <SellerReturnsPage />;
  else if (sub === 'rfqs') screen = <SellerRfqsPage />;
  else if (sub === 'purchase-orders') screen = <SellerPosPage />;
  else if (po) screen = <SellerPurchaseOrderDocumentPage params={Promise.resolve({ id: po[1] })} />;
  else if (sub === 'reviews') screen = <SellerReviewsPage />;
  else if (sub === 'deals') screen = <SellerDealsPage />;
  else if (sub === 'settings') screen = <SettingsPage store={data.store} />;
  else if (sub === 'profit') screen = <ProfitPage />;
  else screen = <Alert tone="info">This page doesn’t exist. <Link href="/admin/store" className="underline">Back to the store</Link></Alert>;
  return (
    <StoreBaseProvider value={BASE}>
      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-mint px-3 py-1 font-semibold text-forest"><BadgeCheck size={15} />{data.store.name}</span>
        {!data.store.open && <Badge tone="warning">Closed — products are off sale</Badge>}
        {!data.store.gstin && <Badge tone="neutral">No GSTIN yet</Badge>}
        <Link href={`/sellers/${data.store.slug}`} className="text-forest hover:underline inline-flex items-center gap-1" target="_blank"><TrendingUp size={14} />View on the site</Link>
      </div>
      <Suspense fallback={<Spinner />}>{screen}</Suspense>
    </StoreBaseProvider>
  );
}
