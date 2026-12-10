'use client';
/* eslint-disable @next/next/no-img-element -- small product thumbnails and banner previews */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Plus, Trash2, Pin, PinOff, Eye, Megaphone, Store, SlidersHorizontal, CircleCheck, TriangleAlert } from 'lucide-react';
import { api, del, patch, post, put } from '@/lib/api';
import { cn, formatDateTime, formatMoney, rupeesToPaise } from '@/lib/format';
import { Alert, Badge, Button, Checkbox, ConfirmButton, Field, Input, Modal, StatusBadge, Tabs, Textarea, useFormErrors } from '../ui';
import { ImageUploader } from '../image-uploader';
import { Loadable, MiniStats, Section, Table, attempt } from './kit';

type Sales = { orders: number; units: number; salesPaise: number; discountPaise: number; supportPaise: number };
type Promo = {
  id: string; kind: 'SELLER' | 'EVENT'; name: string; description: string; discountBps: number; startsAt: string; endsAt: string; state: string; active: boolean; pinned: boolean;
  seller: string | null; stopReason: string | null; platformShareBps: number; allowCoupons: boolean; bannerUrl: string | null; budgetPaise: number | null; committedPaise: number;
  items: number; pending: number; sales: Sales;
};
type Rules = { sellerMinDiscountBps: number; maxDiscountBps: number; sellerMaxDays: number; maxStartAheadDays: number; priceLookbackDays: number; minStock: number; heroSlots: number; heroMinRating: number; heroMinStock: number };
type Detail = {
  promotion: Promo;
  products: { listingId: string; name: string; variantLabel: string; image: string | null; pricePaise: number; stock: number; seller: string; status: string; note: string | null; requestedAt: string; dealPricePaise: number }[];
  money: { sales: Sales; committedPaise: number; fromOrdersPaise: number; matches: boolean; budgetLeftPaise: number | null };
};

const STATE_TEXT: Record<string, string> = { LIVE: 'Live', SCHEDULED: 'Scheduled', ENDED: 'Ended', STOPPED: 'Stopped', PAUSED: 'Paused', BUDGET_USED: 'Budget used up' };
const pctOf = (bps: number) => `${(bps / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}%`;
const localInput = (iso: string | Date) => { const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };
const over = (s: string) => ['ENDED', 'STOPPED'].includes(s);

export function Promotions() {
  const [tab, setTab] = useState<'EVENT' | 'SELLER' | 'RULES'>('EVENT');
  const query = useQuery({ queryKey: ['admin', 'promotions'], queryFn: () => api<{ promotions: Promo[]; rules: Rules }>('/admin/promotions') });
  const [form, setForm] = useState<EventFormState | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const refresh = () => query.refetch();
  const events = query.data?.promotions.filter((p) => p.kind === 'EVENT') ?? [];
  const sellerDeals = query.data?.promotions.filter((p) => p.kind === 'SELLER') ?? [];
  const waiting = events.reduce((s, e) => s + e.pending, 0);

  return (
    <Section title="Flash deals" description="Sellers run their own deals and fund them. IBazzzar sales share the discount with sellers who choose to join, within a budget. Real start and end times; the Deals page countdown follows them exactly."
      actions={tab === 'EVENT' && <Button onClick={() => setForm(emptyEvent())}><Plus size={15} />New IBazzzar sale</Button>}>
      <Tabs value={tab} onChange={setTab} items={[{ value: 'EVENT', label: 'IBazzzar sales', count: waiting || undefined }, { value: 'SELLER', label: 'Seller deals', count: sellerDeals.filter((d) => d.state === 'LIVE').length }, { value: 'RULES', label: 'Rules' }]} />
      <Loadable query={query}>{(d) => (
        tab === 'RULES' ? <RulesForm rules={d.rules} onSaved={refresh} /> : tab === 'EVENT' ? (
          <>
            {waiting > 0 && <Alert tone="warning" className="mb-4">{waiting} product{waiting === 1 ? '' : 's'} waiting for approval. Open a sale to review them.</Alert>}
            <Table head={['Sale', 'Discount', 'IBazzzar pays', 'Budget used', 'Runs', 'Products', 'State', '']} empty={!events.length}>
              {events.map((p) => (
                <tr key={p.id}>
                  <td className="font-semibold">{p.pinned && <Pin size={13} className="inline mr-1 text-gold-ink" aria-label="Pinned" />}{p.name}<span className="block text-xs text-muted font-normal line-clamp-1">{p.description}</span></td>
                  <td>{pctOf(p.discountBps)}</td>
                  <td>{p.platformShareBps ? `${pctOf(p.platformShareBps)} of it` : <span className="text-muted">Nothing</span>}{!p.allowCoupons && <span className="block text-xs text-muted">No coupons</span>}</td>
                  <td>{p.budgetPaise ? <BudgetBar used={p.committedPaise} total={p.budgetPaise} /> : <span className="text-muted">—</span>}</td>
                  <td className="text-sm">{formatDateTime(p.startsAt)} – {formatDateTime(p.endsAt)}</td>
                  <td>{p.items}{p.pending > 0 && <Badge tone="warning" className="ml-1.5">{p.pending} waiting</Badge>}</td>
                  <td><StatusBadge status={p.state} text={STATE_TEXT[p.state]} /></td>
                  <td><EventActions p={p} onOpen={() => setOpen(p.id)} onEdit={() => setForm(toForm(p))} onChanged={refresh} /></td>
                </tr>
              ))}
            </Table>
          </>
        ) : (
          <Table head={['Deal', 'Seller', 'Discount', 'Runs', 'Sales', 'State', '']} empty={!sellerDeals.length}>
            {sellerDeals.map((p) => (
              <tr key={p.id}>
                <td className="font-semibold">{p.pinned && <Pin size={13} className="inline mr-1 text-gold-ink" aria-label="Pinned" />}{p.name}<span className="block text-xs text-muted font-normal">{p.items} product{p.items === 1 ? '' : 's'}</span></td>
                <td>{p.seller}</td>
                <td>{pctOf(p.discountBps)}</td>
                <td className="text-sm">{formatDateTime(p.startsAt)} – {formatDateTime(p.endsAt)}</td>
                <td className="text-sm">{p.sales.units} sold<span className="block text-xs text-muted">{formatMoney(p.sales.salesPaise)}</span></td>
                <td><StatusBadge status={p.state} text={STATE_TEXT[p.state]} />{p.stopReason && <span className="block text-xs text-muted max-w-48 truncate" title={p.stopReason}>{p.stopReason}</span>}</td>
                <td><span className="flex flex-wrap gap-1">
                  <Button size="sm" variant="ghost" onClick={() => setOpen(p.id)}><Eye size={14} />Open</Button>
                  {!over(p.state) && <PinButton p={p} onChanged={refresh} />}
                  {!over(p.state) && <StopButton p={p} onChanged={refresh} />}
                </span></td>
              </tr>
            ))}
          </Table>
        )
      )}</Loadable>
      {form && <EventForm form={form} setForm={setForm} onSaved={() => { setForm(null); refresh(); }} />}
      {open && <DealDetail id={open} onClose={() => setOpen(null)} onChanged={refresh} />}
    </Section>
  );
}

function BudgetBar({ used, total }: { used: number; total: number }) {
  const share = Math.min(100, Math.round((used / total) * 100));
  return (
    <span className="block min-w-32">
      <span className="block text-xs tabular-nums">{formatMoney(used)} of {formatMoney(total)}</span>
      <span className="block h-1.5 rounded-full bg-line mt-1 overflow-hidden"><span className={cn('block h-full rounded-full', share >= 90 ? 'bg-danger' : 'bg-forest')} style={{ width: `${share}%` }} /></span>
    </span>
  );
}

function PinButton({ p, onChanged }: { p: Promo; onChanged: () => void }) {
  return (
    <Button size="sm" variant="ghost" onClick={async () => { if (await attempt(() => patch(`/admin/promotions/${p.id}`, { pinned: !p.pinned }), p.pinned ? 'Unpinned' : 'Pinned to the Deals page banner')) onChanged(); }}>
      {p.pinned ? <><PinOff size={14} />Unpin</> : <><Pin size={14} />Pin</>}
    </Button>
  );
}

function StopButton({ p, onChanged }: { p: Promo; onChanged: () => void }) {
  return (
    <ConfirmButton danger title={`Stop “${p.name}”?`} body={p.kind === 'SELLER' ? 'Prices go back to normal now. The seller sees your reason. Orders already placed keep their price.' : 'Prices go back to normal now for every product in this sale. Sellers who joined see your reason.'}
      reason={{ label: p.kind === 'SELLER' ? 'Reason for the seller' : 'Reason for the sellers' }} confirmLabel="Stop now"
      onConfirm={async (reason) => { if (await attempt(() => post(`/admin/promotions/${p.id}/stop`, { reason }), 'Stopped')) onChanged(); }}>Stop</ConfirmButton>
  );
}

function EventActions({ p, onOpen, onEdit, onChanged }: { p: Promo; onOpen: () => void; onEdit: () => void; onChanged: () => void }) {
  return (
    <span className="flex flex-wrap gap-1">
      <Button size="sm" variant="ghost" onClick={onOpen}><Eye size={14} />Open</Button>
      {!over(p.state) && <Button size="sm" variant="ghost" onClick={onEdit}>Edit</Button>}
      {!over(p.state) && <Button size="sm" variant="outline" onClick={async () => { if (await attempt(() => patch(`/admin/promotions/${p.id}`, { active: !p.active }), p.active ? 'Paused' : 'Resumed')) onChanged(); }}>{p.active ? 'Pause' : 'Resume'}</Button>}
      {!over(p.state) && <PinButton p={p} onChanged={onChanged} />}
      {!over(p.state) && <StopButton p={p} onChanged={onChanged} />}
      {p.state !== 'LIVE' && p.sales.orders === 0 && <ConfirmButton variant="ghost" danger title={`Delete “${p.name}”?`} body="No orders used this sale, so nothing is lost." confirmLabel="Delete" onConfirm={async () => { if (await attempt(() => del(`/admin/promotions/${p.id}`), 'Deleted')) onChanged(); }}><Trash2 size={14} /></ConfirmButton>}
    </span>
  );
}

// ───────────── New / edit IBazzzar sale ─────────────

type EventFormState = { id?: string; joined?: boolean; name: string; description: string; discount: string; share: string; budget: string; start: string; end: string; allowCoupons: boolean; pinned: boolean; banner: string[] };
const emptyEvent = (): EventFormState => {
  const start = new Date(Date.now() + 86_400_000); start.setHours(0, 0, 0, 0);
  return { name: '', description: '', discount: '20', share: '0', budget: '', start: localInput(start), end: localInput(new Date(start.getTime() + 3 * 86_400_000)), allowCoupons: false, pinned: false, banner: [] };
};
const toForm = (p: Promo): EventFormState => ({
  id: p.id, joined: p.items + p.pending > 0, name: p.name, description: p.description, discount: String(p.discountBps / 100), share: String(p.platformShareBps / 100),
  budget: p.budgetPaise ? String(p.budgetPaise / 100) : '', start: localInput(p.startsAt), end: localInput(p.endsAt), allowCoupons: p.allowCoupons, pinned: p.pinned, banner: p.bannerUrl ? [p.bannerUrl] : [],
});

function EventForm({ form: f, setForm, onSaved }: { form: EventFormState; setForm: (f: EventFormState | null) => void; onSaved: () => void }) {
  const errors = useFormErrors();
  const [busy, setBusy] = useState(false);
  const discountBps = Math.round(Number(f.discount || 0) * 100);
  const shareBps = Math.round(Number(f.share || 0) * 100);
  const d = Math.floor((100000 * discountBps) / 10000);
  const ib = Math.floor((d * shareBps) / 10000);
  const locked = !!f.joined;
  const save = async () => {
    setBusy(true); errors.clear();
    const body: Record<string, unknown> = {
      name: f.name, description: f.description, endsAt: new Date(f.end).toISOString(), budgetPaise: f.budget ? rupeesToPaise(f.budget) : null,
      bannerUrl: f.banner[0] ?? null, pinned: f.pinned,
      ...(locked ? {} : { discountBps, platformShareBps: shareBps, startsAt: new Date(f.start).toISOString(), allowCoupons: f.allowCoupons }),
    };
    try {
      if (f.id) await patch(`/admin/promotions/${f.id}`, body); else await post('/admin/promotions', body);
      toast.success(f.id ? 'Sale updated' : 'Sale created. Sellers can now ask to join.');
      onSaved();
    } catch (e) { errors.set(e); } finally { setBusy(false); }
  };
  return (
    <Modal open onOpenChange={(o) => !o && setForm(null)} title={f.id ? `Edit “${f.name}”` : 'New IBazzzar sale'} description="Sellers see these terms before they choose to join, and their products join only once you approve them." wide>
      <div className="grid gap-4">
        {errors.message && <Alert>{errors.message}</Alert>}
        {locked && <Alert tone="info">Sellers have joined on these terms, so the discount, IBazzzar’s share, start time and coupon rule are fixed. The sale can end earlier, and the budget can grow.</Alert>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Sale name" error={errors.field('name')}><Input value={f.name} maxLength={80} onChange={(e) => setForm({ ...f, name: e.target.value })} /></Field>
          <Field label="Discount %" hint="Off each product’s selling price" error={errors.field('discountBps')}><Input inputMode="decimal" disabled={locked} value={f.discount} onChange={(e) => setForm({ ...f, discount: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
        </div>
        <Field label="Description" hint="Shown to shoppers and sellers" error={errors.field('description')}><Textarea rows={2} value={f.description} onChange={(e) => setForm({ ...f, description: e.target.value })} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="IBazzzar pays (% of the discount)" hint="0 means sellers fund all of it" error={errors.field('platformShareBps')}><Input inputMode="decimal" disabled={locked} value={f.share} onChange={(e) => setForm({ ...f, share: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
          <Field label={`IBazzzar budget (₹)${shareBps ? '' : ' (optional)'}`} hint="The most IBazzzar will pay in total. When it’s used up, products go back to their normal price." error={errors.field('budgetPaise')}><Input inputMode="decimal" value={f.budget} onChange={(e) => setForm({ ...f, budget: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
        </div>
        <div className="rounded-xl border border-line bg-cream/60 p-3 text-sm" aria-live="polite">
          <p className="font-semibold">On a ₹1,000 product</p>
          <p className="text-muted mt-0.5">Shopper pays <strong className="text-ink">{formatMoney(100000 - d)}</strong>. Discount {formatMoney(d)}: seller funds {formatMoney(d - ib)}, IBazzzar funds {formatMoney(ib)}. The seller is paid {formatMoney(100000 - d + ib)} before commission.</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Starts" error={errors.field('startsAt')}><Input type="datetime-local" disabled={locked} value={f.start} onChange={(e) => setForm({ ...f, start: e.target.value })} /></Field>
          <Field label="Ends" error={errors.field('endsAt')}><Input type="datetime-local" value={f.end} onChange={(e) => setForm({ ...f, end: e.target.value })} /></Field>
        </div>
        <div className="grid gap-2">
          <Checkbox disabled={locked} checked={f.allowCoupons} onChange={(e) => setForm({ ...f, allowCoupons: e.target.checked })} label="Coupons can be used on sale items" />
          <Checkbox checked={f.pinned} onChange={(e) => setForm({ ...f, pinned: e.target.checked })} label="Feature first on the Deals page banner" />
        </div>
        <ImageUploader value={f.banner} onChange={(banner) => setForm({ ...f, banner })} max={1} uploadPath="/admin/media" label="Banner picture (optional)" hint="Shown on the Deals page while the sale is live. A wide photo works best." compact />
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button variant="outline" onClick={() => setForm(null)}>Cancel</Button>
          <Button loading={busy} onClick={save}>{f.id ? 'Save sale' : 'Create sale'}</Button>
        </div>
      </div>
    </Modal>
  );
}

// ───────────── One deal: products, requests, money ─────────────

function DealDetail({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const query = useQuery({ queryKey: ['admin', 'promotion', id], queryFn: () => api<Detail>(`/admin/promotions/${id}`) });
  const decide = async (listingId: string, decision: 'APPROVED' | 'REJECTED', note?: string) => {
    if (await attempt(() => post(`/admin/promotions/${id}/items/${listingId}`, { decision, note }), decision === 'APPROVED' ? 'Added to the sale' : 'Declined')) { query.refetch(); onChanged(); }
  };
  const p = query.data?.promotion;
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title={p?.name ?? 'Deal'} description={p ? `${p.kind === 'EVENT' ? 'IBazzzar sale' : `Seller deal · ${p.seller}`} · ${pctOf(p.discountBps)} off · ${formatDateTime(p.startsAt)} – ${formatDateTime(p.endsAt)}` : undefined} wide>
      <Loadable query={query}>{(d) => (
        <div className="grid gap-5">
          <MiniStats items={[
            ['Orders', String(d.money.sales.orders)], ['Units sold', String(d.money.sales.units)], ['Sales', formatMoney(d.money.sales.salesPaise)], ['Discount given', formatMoney(d.money.sales.discountPaise)],
            ...(d.promotion.kind === 'EVENT' ? [['IBazzzar’s share', formatMoney(d.money.committedPaise), d.money.budgetLeftPaise != null ? `${formatMoney(d.money.budgetLeftPaise)} of the budget left` : undefined] as [string, string, string?]] : []),
          ]} />
          {d.promotion.kind === 'EVENT' && d.promotion.platformShareBps > 0 && (
            d.money.matches
              ? <p className="text-sm text-success flex items-center gap-1.5"><CircleCheck size={16} />IBazzzar’s share matches the orders ({formatMoney(d.money.fromOrdersPaise)}).</p>
              : <Alert tone="warning" title="IBazzzar’s share doesn’t match the orders"><span className="flex items-center gap-1.5"><TriangleAlert size={15} />Running total {formatMoney(d.money.committedPaise)}, from the orders {formatMoney(d.money.fromOrdersPaise)}. Please check with engineering before paying sellers.</span></Alert>
          )}
          {d.promotion.stopReason && <Alert tone="warning" title="Stopped">{d.promotion.stopReason}</Alert>}
          <div>
            <h3 className="text-base font-semibold mb-2">Products</h3>
            {d.products.length ? (
              <ul className="divide-y divide-line">
                {d.products.map((x) => (
                  <li key={x.listingId} className="flex flex-wrap items-center gap-3 py-2.5">
                    <span className="size-11 shrink-0 rounded-lg border border-line bg-cream overflow-hidden">{x.image && <img src={x.image} alt="" className="size-full object-contain" />}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">{x.name}{x.variantLabel !== 'Standard' ? ` · ${x.variantLabel}` : ''}</span>
                      <span className="block text-xs text-muted">{x.seller} · {formatMoney(x.pricePaise)} → <strong className="text-ink">{formatMoney(x.dealPricePaise)}</strong> · {x.stock} in stock</span>
                      {x.note && <span className="block text-xs text-muted">{x.note}</span>}
                    </span>
                    <StatusBadge status={x.status} text={{ PENDING: 'Waiting', APPROVED: 'In the sale', REJECTED: 'Declined', WITHDRAWN: 'Taken out' }[x.status]} />
                    {x.status === 'PENDING' && !over(d.promotion.state) && (
                      <span className="flex gap-1">
                        <Button size="sm" onClick={() => decide(x.listingId, 'APPROVED')}>Approve</Button>
                        <ConfirmButton danger title={`Decline ${x.name}?`} reason={{ label: 'Reason for the seller' }} confirmLabel="Decline" onConfirm={(note) => decide(x.listingId, 'REJECTED', note)}>Decline</ConfirmButton>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-muted">{d.promotion.kind === 'EVENT' ? 'No seller has asked to join yet. Sellers see this sale under Seller hub → Deals → IBazzzar sales.' : 'No products.'}</p>}
          </div>
        </div>
      )}</Loadable>
    </Modal>
  );
}

// ───────────── Rules ─────────────

function RulesForm({ rules, onSaved }: { rules: Rules; onSaved: () => void }) {
  const [f, setF] = useState(() => ({
    sellerMinDiscount: String(rules.sellerMinDiscountBps / 100), maxDiscount: String(rules.maxDiscountBps / 100), sellerMaxDays: String(rules.sellerMaxDays), maxStartAheadDays: String(rules.maxStartAheadDays),
    priceLookbackDays: String(rules.priceLookbackDays), minStock: String(rules.minStock), heroSlots: String(rules.heroSlots), heroMinRating: String(rules.heroMinRating), heroMinStock: String(rules.heroMinStock),
  }));
  const errors = useFormErrors();
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); errors.clear();
    try {
      await put('/admin/deal-rules', {
        sellerMinDiscountBps: Math.round(Number(f.sellerMinDiscount) * 100), maxDiscountBps: Math.round(Number(f.maxDiscount) * 100), sellerMaxDays: Number(f.sellerMaxDays), maxStartAheadDays: Number(f.maxStartAheadDays),
        priceLookbackDays: Number(f.priceLookbackDays), minStock: Number(f.minStock), heroSlots: Number(f.heroSlots), heroMinRating: Number(f.heroMinRating), heroMinStock: Number(f.heroMinStock),
      });
      toast.success('Deal rules saved');
      onSaved();
    } catch (e) { errors.set(e); } finally { setBusy(false); }
  };
  const field = (k: keyof typeof f, labelText: string, hint: string, err: string) => <Field label={labelText} hint={hint} error={errors.field(err)}><Input inputMode="decimal" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value.replace(/[^\d.]/g, '') })} /></Field>;
  return (
    <div className="grid gap-6 max-w-3xl">
      {errors.message && <Alert>{errors.message}</Alert>}
      <section aria-labelledby="rules-sellers" className="card card-pad grid gap-4">
        <h3 id="rules-sellers" className="text-lg flex items-center gap-2"><Store size={18} className="text-forest" />Seller deals</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          {field('sellerMinDiscount', 'Smallest discount %', 'Smaller “deals” aren’t worth a countdown', 'sellerMinDiscountBps')}
          {field('maxDiscount', 'Largest discount %', 'For every deal and sale', 'maxDiscountBps')}
          {field('sellerMaxDays', 'Longest deal (days)', 'A flash deal is short by nature', 'sellerMaxDays')}
          {field('maxStartAheadDays', 'Schedule up to (days ahead)', '', 'maxStartAheadDays')}
          {field('priceLookbackDays', 'Discount measured from the lowest price of the last (days)', 'Stops raising a price just before a deal', 'priceLookbackDays')}
          {field('minStock', 'Stock needed to join a deal', '', 'minStock')}
        </div>
      </section>
      <section aria-labelledby="rules-banner" className="card card-pad grid gap-4">
        <h3 id="rules-banner" className="text-lg flex items-center gap-2"><Megaphone size={18} className="text-forest" />Deals page banner</h3>
        <p className="text-sm text-muted">While an IBazzzar sale is live, the banner shows the sale. Otherwise it shows a slider: deals you pin first, then the best-ranked deals (discount, rating, recent sales, stock and the seller’s record), one per seller.</p>
        <div className="grid gap-3 sm:grid-cols-3">
          {field('heroSlots', 'Slides', '1–8', 'heroSlots')}
          {field('heroMinRating', 'Lowest rating to feature', 'Products with under 3 reviews aren’t judged on rating yet', 'heroMinRating')}
          {field('heroMinStock', 'Stock needed to feature', '', 'heroMinStock')}
        </div>
      </section>
      <Button className="justify-self-start" loading={busy} onClick={save}><SlidersHorizontal size={15} />Save rules</Button>
    </div>
  );
}
