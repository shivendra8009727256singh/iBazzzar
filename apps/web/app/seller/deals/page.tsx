'use client';
/* eslint-disable @next/next/no-img-element -- small product thumbnails */
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Zap, Plus, CalendarClock, Megaphone, Info, PackageX } from 'lucide-react';
import { api, patch, post } from '@/lib/api';
import { cn, formatDateTime, formatMoney } from '@/lib/format';
import { Alert, Badge, Button, ConfirmButton, Empty, ErrorState, Field, Input, Modal, PageHeader, Spinner, StatusBadge, Tabs } from '@/components/ui';
import { useIsOwnStore, useStoreBase } from '@/components/store-base';
import { useSession } from '@/components/providers';

type DealProduct = { listingId: string; name: string; variantLabel: string; image: string | null; pricePaise: number; stock: number; status: string; note: string | null; dealPricePaise: number };
type Sales = { orders: number; units: number; salesPaise: number; discountPaise: number; supportPaise: number };
type Deal = {
  id: string; kind: 'SELLER' | 'EVENT'; name: string; description: string; discountBps: number; startsAt: string; endsAt: string; state: string; stopReason: string | null;
  allowCoupons: boolean; bannerUrl: string | null; sellerShareBps: number; platformShareBps: number; products: DealProduct[]; sales: Sales;
};
type Rules = { minDiscountBps: number; maxDiscountBps: number; maxDays: number; maxStartAheadDays: number; lookbackDays: number };
type Listing = { id: string; name: string; variantLabel: string; image: string; pricePaise: number; stock: number; status: string; promotion: { name: string } | null };
type Problem = { listingId: string; name: string; message: string };

const STATE_TEXT: Record<string, string> = { LIVE: 'Live', SCHEDULED: 'Scheduled', ENDED: 'Ended', STOPPED: 'Stopped by IBazzzar', PAUSED: 'Paused', BUDGET_USED: 'Sale budget used up' };
const pctOf = (bps: number) => `${(bps / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}%`;
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
const variant = (v: string) => (v && v !== 'Standard' ? ` · ${v}` : '');

/** Per-unit money for a ₹ price at a discount and split: what the shopper pays and what the seller is paid (before commission). */
function perUnit(pricePaise: number, discountBps: number, platformShareBps: number) {
  const discount = Math.floor((pricePaise * discountBps) / 10000);
  const platform = Math.floor((discount * platformShareBps) / 10000);
  return { shopper: pricePaise - discount, seller: pricePaise - discount + platform, youFund: discount - platform, ibazzzarFunds: platform };
}

export default function SellerDealsPage() {
  const b = useStoreBase();
  const ownStore = useIsOwnStore();
  const { user } = useSession();
  // Deals change prices and money, so only the store owner runs them; staff can look.
  const store = user?.stores.find((x) => x.id === user.activeStoreId) ?? user?.stores[0];
  const canManage = ownStore || store?.role === 'OWNER';
  const [tab, setTab] = useState<'mine' | 'events'>('mine');
  const [form, setForm] = useState<{ id?: string; name: string; discount: string; start: string; end: string; ids: string[] } | null>(null);
  const [joining, setJoining] = useState<Deal | null>(null);
  const query = useQuery({ queryKey: [b, 'deals'], queryFn: () => api<{ rules: Rules; deals: Deal[]; events: Deal[] }>(`${b}/deals`) });
  if (query.error) return <ErrorState error={query.error} onRetry={query.refetch} />;
  if (!query.data) return <Spinner />;
  const { rules, deals, events } = query.data;
  const refresh = () => query.refetch();
  const groups: [string, Deal[]][] = [
    ['Live now', deals.filter((d) => d.state === 'LIVE')],
    ['Scheduled', deals.filter((d) => d.state === 'SCHEDULED')],
    ['Ended', deals.filter((d) => !['LIVE', 'SCHEDULED'].includes(d.state))],
  ];
  const newDeal = () => {
    const start = new Date(Date.now() + 10 * 60_000);
    setForm({ name: '', discount: String(Math.max(10, rules.minDiscountBps / 100)), start: localInput(start), end: localInput(new Date(start.getTime() + 2 * 86_400_000)), ids: [] });
  };

  return (
    <>
      <PageHeader title="Deals" description={ownStore ? 'Run flash deals on the store’s products and take part in IBazzzar sales.' : 'Run flash deals on your products, and join IBazzzar sales where IBazzzar pays part of the discount.'}
        actions={tab === 'mine' && canManage && <Button onClick={newDeal}><Plus size={16} />New deal</Button>} />
      {!canManage && <Alert tone="info" className="mb-4">Only the store owner can create deals or join IBazzzar sales. You can see them here.</Alert>}
      <Tabs value={tab} onChange={setTab} items={[{ value: 'mine', label: 'My deals', count: deals.filter((d) => ['LIVE', 'SCHEDULED'].includes(d.state)).length }, { value: 'events', label: 'IBazzzar sales', count: events.length }]} />

      {tab === 'mine' ? (
        <div className="grid gap-6 ">
          <Alert tone="info" title="How your deals work">
            You choose the products, the discount ({pctOf(rules.minDiscountBps)}–{pctOf(rules.maxDiscountBps)}) and the time (up to {rules.maxDays} days, starting within {rules.maxStartAheadDays} days). You fund the whole discount: you’re paid the deal price, and commission is on the deal price.
            The discount is measured from the product’s lowest price in the last {rules.lookbackDays} days, and its price and MRP can’t go up while it’s in a deal.
          </Alert>
          {deals.length === 0 && <div className="card"><Empty icon={<Zap size={26} />} title="No deals yet" body="Put a few products on a time-limited discount. Good deals can be featured on the Deals page." action={canManage ? <Button onClick={newDeal}><Plus size={16} />Create your first deal</Button> : undefined} /></div>}
          {groups.filter(([, list]) => list.length).map(([title, list]) => (
            <section key={title} aria-label={title} className="grid gap-3">
              <h2 className="text-lg">{title} <span className="text-muted font-normal">({list.length})</span></h2>
              {list.map((d) => <DealCard key={d.id} deal={d} b={b} canManage={canManage} onEdit={() => setForm({ id: d.id, name: d.name, discount: String(d.discountBps / 100), start: localInput(new Date(d.startsAt)), end: localInput(new Date(d.endsAt)), ids: d.products.map((p) => p.listingId) })} onChanged={refresh} />)}
            </section>
          ))}
        </div>
      ) : (
        <div className="grid gap-4">
          {events.length === 0 && <div className="card"><Empty icon={<Megaphone size={26} />} title="No IBazzzar sales open right now" body="When IBazzzar plans a sale, it appears here with its discount and how the cost is shared. You choose whether to take part." /></div>}
          {events.map((e) => <EventCard key={e.id} event={e} b={b} canManage={canManage} onJoin={() => setJoining(e)} onChanged={refresh} />)}
        </div>
      )}

      {form && <DealForm b={b} rules={rules} form={form} setForm={setForm} onSaved={() => { setForm(null); refresh(); }} />}
      {joining && <JoinEvent b={b} event={joining} onClose={() => setJoining(null)} onSaved={() => { setJoining(null); refresh(); }} />}
    </>
  );
}

function ProductLine({ p, children }: { p: DealProduct; children?: React.ReactNode }) {
  return (
    <li className="flex items-center gap-3 py-2">
      <span className="size-11 shrink-0 rounded-lg border border-line bg-cream overflow-hidden">{p.image && <img src={p.image} alt="" className="size-full object-contain" />}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium truncate">{p.name}{variant(p.variantLabel)}</span>
        <span className="block text-xs text-muted"><span className="line-through">{formatMoney(p.pricePaise)}</span> → <strong className="text-ink">{formatMoney(p.dealPricePaise)}</strong> · {p.stock} in stock</span>
      </span>
      {children}
    </li>
  );
}

function SalesStrip({ s, event }: { s: Sales; event?: boolean }) {
  const items: [string, string][] = [['Orders', String(s.orders)], ['Units sold', String(s.units)], ['Sales at deal price', formatMoney(s.salesPaise)], ['Discount given', formatMoney(s.discountPaise)]];
  if (event) items.push(['Paid by IBazzzar', formatMoney(s.supportPaise)]);
  return <dl className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-2 mt-3">{items.map(([k, v]) => <div key={k} className="rounded-xl bg-cream px-3 py-2"><dt className="text-[11px] text-muted">{k}</dt><dd className="text-sm font-semibold tabular-nums">{v}</dd></div>)}</dl>;
}

function DealCard({ deal: d, b, canManage, onEdit, onChanged }: { deal: Deal; b: string; canManage: boolean; onEdit: () => void; onChanged: () => void }) {
  const end = async () => {
    const r = await post<{ removed: boolean }>(`${b}/deals/${d.id}/end`);
    toast.success(r.removed ? 'Deal cancelled' : 'Deal ended. Prices are back to normal.');
    onChanged();
  };
  return (
    <article className="card card-pad" aria-label={d.name}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2"><h3 className="text-base font-semibold">{d.name}</h3><StatusBadge status={d.state} text={STATE_TEXT[d.state]} /><Badge tone="danger">{pctOf(d.discountBps)} off</Badge></div>
          <p className="text-sm text-muted mt-1 flex items-center gap-1.5"><CalendarClock size={14} />{formatDateTime(d.startsAt)} – {formatDateTime(d.endsAt)}</p>
        </div>
        <div className={cn('flex flex-wrap gap-2', !canManage && 'hidden')}>
          {d.state === 'SCHEDULED' && <Button size="sm" variant="outline" onClick={onEdit}>Edit</Button>}
          {d.state === 'SCHEDULED' && <ConfirmButton danger title={`Cancel “${d.name}”?`} body="It hasn’t started, so nothing changes for shoppers." confirmLabel="Cancel deal" onConfirm={end}>Cancel</ConfirmButton>}
          {d.state === 'LIVE' && <ConfirmButton danger title={`End “${d.name}” now?`} body="Prices go back to normal straight away. Orders already placed keep their deal price." confirmLabel="End now" onConfirm={end}>End now</ConfirmButton>}
        </div>
      </div>
      {d.stopReason && <Alert tone="warning" className="mt-3" title="IBazzzar stopped this deal">{d.stopReason}</Alert>}
      <ul className="divide-y divide-line mt-2">{d.products.map((p) => <ProductLine key={p.listingId} p={p} />)}</ul>
      {d.state !== 'SCHEDULED' && <SalesStrip s={d.sales} />}
    </article>
  );
}

function EventCard({ event: e, b, canManage, onJoin, onChanged }: { event: Deal; b: string; canManage: boolean; onJoin: () => void; onChanged: () => void }) {
  const ex = perUnit(100000, e.discountBps, e.platformShareBps);
  const withdraw = async (listingId: string) => { await post(`${b}/events/${e.id}/withdraw`, { listingId }); toast.success('Taken out of the sale'); onChanged(); };
  const open = canManage && ['SCHEDULED', 'LIVE'].includes(e.state);
  return (
    <article className="card overflow-hidden" aria-label={e.name}>
      <div className="relative bg-[linear-gradient(120deg,#5c1010_0%,#b42318_55%,#e0892b_100%)] text-white p-5">
        {e.bannerUrl && <img src={e.bannerUrl} alt="" className="absolute inset-0 size-full object-cover opacity-25" />}
        <div className="relative flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-white/80">IBazzzar sale · {STATE_TEXT[e.state] ?? e.state}</p>
            <h3 className="text-2xl text-white mt-1">{e.name} · {pctOf(e.discountBps)} off</h3>
            <p className="text-sm text-white/85 mt-1">{e.description}</p>
            <p className="text-sm text-white/85 mt-1">{formatDateTime(e.startsAt)} – {formatDateTime(e.endsAt)}</p>
          </div>
          {open && <Button variant="on-dark" onClick={onJoin}><Plus size={16} />Add products</Button>}
        </div>
      </div>
      <div className="p-5 grid gap-4">
        <div className="rounded-2xl border border-line bg-cream/60 p-4">
          <p className="font-semibold flex items-center gap-2"><Info size={16} className="text-forest" />Who pays the discount</p>
          <p className="text-sm mt-1">You fund <strong>{pctOf(e.sellerShareBps)}</strong> of the discount and IBazzzar funds <strong>{pctOf(e.platformShareBps)}</strong>. IBazzzar’s part is paid to you with your sale.</p>
          <p className="text-sm text-muted mt-2">For a product priced {formatMoney(100000)}: the shopper pays <strong className="text-ink">{formatMoney(ex.shopper)}</strong>; you’re paid <strong className="text-ink">{formatMoney(ex.seller)}</strong> ({formatMoney(ex.shopper)} + {formatMoney(ex.ibazzzarFunds)} from IBazzzar), and commission is on {formatMoney(ex.seller)}. Your share of the discount is {formatMoney(ex.youFund)}.</p>
          <p className="text-xs text-muted mt-2">{e.allowCoupons ? 'Coupons can be used on top.' : 'Coupons don’t apply to sale items.'} Products join once IBazzzar approves them. You can take a product out until the sale starts.</p>
        </div>
        {e.products.length > 0 ? (
          <div>
            <p className="label mb-1">Your products</p>
            <ul className="divide-y divide-line">{e.products.map((p) => (
              <ProductLine key={p.listingId} p={p}>
                <span className="flex flex-col items-end gap-1">
                  <StatusBadge status={p.status} text={{ PENDING: 'Waiting for approval', APPROVED: 'In the sale', REJECTED: 'Not accepted', WITHDRAWN: 'Taken out' }[p.status]} />
                  {canManage && (p.status === 'PENDING' || (p.status === 'APPROVED' && e.state === 'SCHEDULED')) && <button type="button" className="text-xs link" onClick={() => withdraw(p.listingId)}>Take out</button>}
                </span>
              </ProductLine>
            ))}</ul>
            {e.products.filter((p) => p.note && p.status === 'REJECTED').map((p) => <p key={p.listingId} className="text-xs text-muted mt-1">{p.name}: {p.note}</p>)}
          </div>
        ) : <p className="text-sm text-muted">You haven’t added any products to this sale.</p>}
        {e.state !== 'SCHEDULED' && e.products.some((p) => p.status === 'APPROVED') && <SalesStrip s={e.sales} event />}
      </div>
    </article>
  );
}

/** Picks the store's live products for a deal, showing each one's deal price. */
function ProductPicker({ b, selected, onChange, discountBps, problems }: { b: string; selected: string[]; onChange: (ids: string[]) => void; discountBps: number; problems: Problem[] }) {
  const [q, setQ] = useState('');
  const { data } = useQuery({ queryKey: [b, 'deal-listings', q], queryFn: () => api<{ listings: Listing[] }>(`${b}/products?status=APPROVED${q ? `&q=${encodeURIComponent(q)}` : ''}`) });
  return (
    <fieldset>
      <legend className="label mb-2">Products ({selected.length} chosen)</legend>
      <Input className="mb-2 min-h-[38px]" aria-label="Find your products" placeholder="Find your products…" value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="max-h-72 overflow-y-auto grid gap-1 rounded-xl border border-line p-1.5">
        {data ? data.listings.length ? data.listings.map((l) => {
          const problem = problems.find((p) => p.listingId === l.id);
          const deal = l.pricePaise - Math.floor((l.pricePaise * discountBps) / 10000);
          return (
            <li key={l.id}>
              <label className={cn('flex items-center gap-3 rounded-lg px-2 py-1.5 cursor-pointer hover:bg-cream', problem && 'bg-[#fdf1d8]')}>
                <input type="checkbox" className="checkbox mt-0" checked={selected.includes(l.id)} onChange={(e) => onChange(e.target.checked ? [...selected, l.id] : selected.filter((x) => x !== l.id))} />
                <img src={l.image} alt="" className="size-9 rounded-md border border-line object-contain bg-white" />
                <span className="min-w-0 flex-1 text-sm">
                  <span className="block truncate">{l.name}{variant(l.variantLabel)}</span>
                  <span className="block text-xs text-muted">{formatMoney(l.pricePaise)} → <strong className="text-ink">{formatMoney(deal)}</strong> · {l.stock} in stock{l.promotion ? ` · now in “${l.promotion.name}”` : ''}</span>
                  {problem && <span className="block text-xs text-[#8a5a00] mt-0.5">{problem.message}</span>}
                </span>
                {l.stock < 1 && <PackageX size={16} className="text-muted" aria-label="Out of stock" />}
              </label>
            </li>
          );
        }) : <li className="text-sm text-muted p-3">No live products found.</li> : <li className="p-3"><Spinner size="sm" /></li>}
      </ul>
    </fieldset>
  );
}

function DealForm({ b, rules, form, setForm, onSaved }: { b: string; rules: Rules; form: { id?: string; name: string; discount: string; start: string; end: string; ids: string[] }; setForm: (f: typeof form | null) => void; onSaved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; fields: Record<string, string>; problems: Problem[] } | null>(null);
  const discountBps = Math.round(Number(form.discount || 0) * 100);
  const save = async () => {
    setBusy(true); setError(null);
    const body = { name: form.name, discountBps, startsAt: new Date(form.start).toISOString(), endsAt: new Date(form.end).toISOString(), listingIds: form.ids };
    try {
      if (form.id) await patch(`${b}/deals/${form.id}`, body); else await post(`${b}/deals`, body);
      toast.success(form.id ? 'Deal updated' : 'Deal created');
      onSaved();
    } catch (e) {
      const err = e as Error & { fields?: Record<string, unknown> };
      const fields = (err.fields ?? {}) as Record<string, unknown>;
      setError({ message: err.message, fields: Object.fromEntries(Object.entries(fields).filter(([, v]) => typeof v === 'string')) as Record<string, string>, problems: Array.isArray(fields.listings) ? fields.listings as Problem[] : [] });
    } finally { setBusy(false); }
  };
  return (
    <Modal open onOpenChange={(o) => !o && setForm(null)} title={form.id ? 'Edit deal' : 'New deal'} description="You fund the whole discount. Shoppers see the deal price with a countdown." wide>
      <div className="grid gap-4">
        {error && <Alert>{error.message}</Alert>}
        <div className="grid gap-3 sm:grid-cols-[1fr_160px]">
          <Field label="Deal name" hint="Shown to shoppers, e.g. “Weekend lamp sale”" error={error?.fields.name}><Input value={form.name} maxLength={80} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Discount %" hint={`${pctOf(rules.minDiscountBps)}–${pctOf(rules.maxDiscountBps)}`} error={error?.fields.discountBps}><Input inputMode="decimal" value={form.discount} onChange={(e) => setForm({ ...form, discount: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Starts" error={error?.fields.startsAt}><Input type="datetime-local" value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} /></Field>
          <Field label="Ends" hint={`Up to ${rules.maxDays} days after the start`} error={error?.fields.endsAt}><Input type="datetime-local" value={form.end} onChange={(e) => setForm({ ...form, end: e.target.value })} /></Field>
        </div>
        <ProductPicker b={b} selected={form.ids} onChange={(ids) => setForm({ ...form, ids })} discountBps={discountBps} problems={error?.problems ?? []} />
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button variant="outline" onClick={() => setForm(null)}>Cancel</Button>
          <Button loading={busy} onClick={save} disabled={!form.ids.length}>{form.id ? 'Save deal' : 'Create deal'}</Button>
        </div>
      </div>
    </Modal>
  );
}

function JoinEvent({ b, event, onClose, onSaved }: { b: string; event: Deal; onClose: () => void; onSaved: () => void }) {
  const [ids, setIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; problems: Problem[] } | null>(null);
  const ex = useMemo(() => perUnit(100000, event.discountBps, event.platformShareBps), [event]);
  const join = async () => {
    setBusy(true); setError(null);
    try { await post(`${b}/events/${event.id}/join`, { listingIds: ids }); toast.success('Sent to IBazzzar for approval'); onSaved(); } catch (e) {
      const err = e as Error & { fields?: { listings?: Problem[] } };
      setError({ message: err.message, problems: err.fields?.listings ?? [] });
    } finally { setBusy(false); }
  };
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title={`Add products to “${event.name}”`} description={`${pctOf(event.discountBps)} off · you fund ${pctOf(event.sellerShareBps)} of the discount, IBazzzar ${pctOf(event.platformShareBps)}`} wide>
      <div className="grid gap-4">
        <Alert tone="info">On a {formatMoney(100000)} product the shopper pays {formatMoney(ex.shopper)} and you’re paid {formatMoney(ex.seller)} before commission. By adding products you agree to these terms for the whole sale ({formatDateTime(event.startsAt)} – {formatDateTime(event.endsAt)}).</Alert>
        {error && <Alert>{error.message}</Alert>}
        <ProductPicker b={b} selected={ids} onChange={setIds} discountBps={event.discountBps} problems={error?.problems ?? []} />
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button loading={busy} onClick={join} disabled={!ids.length}>Agree and send for approval</Button>
        </div>
      </div>
    </Modal>
  );
}
