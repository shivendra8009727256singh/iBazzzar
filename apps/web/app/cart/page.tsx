'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { ShoppingBag, Minus, Plus, Trash2, Bookmark, Truck, Tag, Store, ArrowRight, TriangleAlert, MapPin, Check, X, Receipt } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { ApiError, post } from '@/lib/api';
import { formatMoney, cn, percentOff } from '@/lib/format';
import type { CartProblem, Quote } from '@/lib/types';
import { useCart } from '@/components/providers';
import { useQuote } from '@/components/use-quote';
import { PriceDetails } from '@/components/price-details';
import { Empty, Skeleton, ErrorState, Button } from '@/components/ui';

function SavedForLater() {
  const { saved, saveForLater, remove } = useCart();
  const { data } = useQuery({
    queryKey: ['saved-lines', saved.map((s) => s.listingId)],
    queryFn: () => post<{ quote: Quote }>('/cart/quote', { items: saved.map((s) => ({ listingId: s.listingId, quantity: 1 })) }).then((r) => r.quote).catch(() => null),
    enabled: saved.length > 0,
  });
  if (!saved.length) return null;
  return (
    <section className="rounded-2xl border border-line bg-white shadow-card mt-5 overflow-hidden" aria-labelledby="saved-title">
      <h2 id="saved-title" className="px-5 py-4 border-b border-line text-lg">Saved for later ({saved.length})</h2>
      <ul className="divide-y divide-line">
        {saved.map((s) => {
          const line = data?.lines.find((l) => l.listingId === s.listingId);
          return (
            <li key={s.listingId} className="p-5 flex gap-4 items-center">
              {line ? <span className="relative size-16 shrink-0 rounded-xl bg-white border border-line"><Image src={line.image} alt="" fill sizes="64px" className="object-contain p-1.5" unoptimized /></span> : <Skeleton className="size-16" />}
              <div className="flex-1 min-w-0"><p className="font-semibold truncate">{line?.name ?? 'Item'}</p><p className="text-sm font-bold mt-0.5">{line ? formatMoney(line.unitPaise) : <span className="text-muted font-normal">Unavailable</span>}</p></div>
              <div className="flex gap-4 text-sm font-semibold"><button className="text-forest hover:underline" onClick={() => saveForLater(s.listingId, false)}>Move to cart</button><button className="text-muted hover:text-danger" onClick={() => remove(s.listingId)}>Remove</button></div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * An item that can't be bought as it is (below the business minimum, not in packs, short of stock, gone). It stays in
 * view with the reason and a one-tap fix, instead of the whole cart turning into an error.
 */
function NeedsAttention({ problem: p, mode, onQuantity, onPersonal, onRemove }: { problem: CartProblem; mode: string; onQuantity: (q: number) => void; onPersonal: () => void; onRemove: () => void }) {
  const fix = p.suggestedQuantity && (p.kind === 'MIN_QUANTITY' || p.kind === 'PACK_SIZE' || p.kind === 'QUANTITY' || p.kind === 'LOW_STOCK');
  return (
    <li className="p-5">
      <div className="flex gap-4">
        {p.image ? (
          <Link href={p.productSlug ? `/products/${p.productSlug}` : '#'} className="relative size-20 md:size-24 shrink-0 rounded-xl bg-white border border-line overflow-hidden"><Image src={p.image} alt={p.name ?? ''} fill sizes="96px" className="object-contain p-2" unoptimized /></Link>
        ) : <span className="size-20 md:size-24 shrink-0 rounded-xl bg-mint grid place-items-center text-forest"><ShoppingBag size={26} /></span>}
        <div className="flex-1 min-w-0">
          {p.name ? <Link href={p.productSlug ? `/products/${p.productSlug}` : '#'} className="font-semibold hover:text-forest line-clamp-2">{p.name}</Link> : <p className="font-semibold">An item in your cart</p>}
          {p.variantLabel && p.variantLabel !== 'Standard' && <p className="text-sm text-muted">{p.variantLabel}</p>}
          {p.sellerName && <p className="text-[12.5px] text-muted mt-0.5">Seller: {p.sellerName}</p>}
          <p className="mt-2.5 inline-flex items-start gap-2 rounded-lg bg-warning-bg/70 px-3 py-2 text-[13.5px] text-ink">
            <TriangleAlert size={15} className="text-warning shrink-0 mt-0.5" aria-hidden />
            <span>{p.message}{p.kind === 'MIN_QUANTITY' || p.kind === 'PACK_SIZE' ? '.' : ''}</span>
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 mt-4">
        {fix && <Button size="sm" onClick={() => onQuantity(p.suggestedQuantity!)}>Change to {p.suggestedQuantity} unit{p.suggestedQuantity === 1 ? '' : 's'}</Button>}
        {p.personalAllowed && mode === 'BUSINESS' && <Button size="sm" variant="outline" onClick={onPersonal}>Buy at personal prices</Button>}
        <Button size="sm" variant="ghost" onClick={onRemove}><Trash2 size={15} />Remove</Button>
      </div>
    </li>
  );
}

export default function CartPage() {
  const { lines, mode, setMode, setQuantity, remove, saveForLater, ready } = useCart();
  const [coupon, setCoupon] = useState('');
  const [applied, setApplied] = useState<string>();
  const [pincode, setPincode] = useState<string>();
  useEffect(() => { try { const p = localStorage.getItem('ibazzzar.pincode'); if (p) setPincode(p); } catch { /* ignore */ } }, []);
  const { data: quote, error, isFetching, refetch } = useQuote({ lines, mode, couponCode: applied, pincode });
  // A coupon that stops qualifying (e.g. the cart drops below its minimum) is removed with the reason, and the cart is
  // re-priced without it; otherwise the last good quote (old quantities) would keep showing.
  const [couponNotice, setCouponNotice] = useState<string | null>(null);
  useEffect(() => {
    if (applied && error instanceof ApiError && error.fields?.coupon) { setCouponNotice(`${applied}: ${error.message}`); setApplied(undefined); }
  }, [applied, error]);
  const couponError = couponNotice;
  useEffect(() => { try { if (applied && !error) sessionStorage.setItem('ibazzzar.coupon', applied); else sessionStorage.removeItem('ibazzzar.coupon'); } catch { /* ignore */ } }, [applied, error]);

  if (!ready) return <div className="container-page py-10"><Skeleton className="h-10 w-48 mb-6" /><Skeleton className="h-64" /></div>;
  if (!lines.length) {
    return (
      <div className="bg-[#f5f6f2] min-h-[70vh]">
        <div className="container-page py-12">
          <h1 className="sr-only">Your cart</h1>
          <div className="rounded-2xl border border-line bg-white shadow-card"><Empty icon={<ShoppingBag size={26} />} title="Your cart is empty" body="Find something you love, or switch to Business mode for wholesale prices." action={<div className="flex gap-2"><Link href="/products" className="btn btn-primary">Start shopping</Link><Link href="/wholesale" className="btn btn-outline">Wholesale</Link></div>} /></div>
          <SavedForLater />
        </div>
      </div>
    );
  }

  // When every item has a problem the server answers with an error listing them (fields.items) instead of a quote.
  const errorProblems = error instanceof ApiError && Array.isArray(error.fields?.items) ? (error.fields.items as CartProblem[]) : null;
  const problems: CartProblem[] = quote?.problems ?? errorProblems ?? [];
  // A real failure (not a coupon or item problem): shown as a retryable state, never as a bare red box.
  const failed = error && !errorProblems && !(error instanceof ApiError && error.fields?.coupon) ? error : null;
  const problemFor = (id: string) => problems.find((p) => p.listingId === id)?.message;
  const unknown = quote ? lines.filter((l) => !quote.lines.some((q) => q.listingId === l.listingId) && !problemFor(l.listingId)) : [];
  const count = lines.reduce((s, l) => s + l.quantity, 0);

  return (
    <div className="bg-[#f5f6f2] min-h-screen pb-28 lg:pb-12">
      <div className="container-page py-5 md:py-6">
        <div className="grid gap-5 lg:grid-cols-[1fr_380px] items-start">
          <div className="grid gap-4 min-w-0">
            {/* Header: title, mode and delivery PIN */}
            <div className="rounded-2xl border border-line bg-white shadow-card px-5 py-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="text-2xl">Your cart</h1>
                <p className="text-sm text-muted">{count} item{count === 1 ? '' : 's'}{quote ? ` from ${quote.sellers.length} seller${quote.sellers.length === 1 ? '' : 's'}` : ''}</p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <span className="inline-flex items-center gap-1.5 text-sm text-muted"><MapPin size={15} className="text-forest" />{pincode ? <>Deliver to <strong className="text-ink">{pincode}</strong></> : 'Delivery PIN set at checkout'}</span>
                <div className="inline-flex rounded-full bg-mint p-0.5 text-sm" role="radiogroup" aria-label="Pricing">
                  {(['RETAIL', 'BUSINESS'] as const).map((m) => <button key={m} role="radio" aria-checked={mode === m} onClick={() => setMode(m)} className={cn('rounded-full px-3 py-1.5 font-semibold transition', mode === m ? 'bg-white text-forest shadow-sm' : 'text-muted')}>{m === 'RETAIL' ? 'Personal prices' : 'Business prices'}</button>)}
                </div>
              </div>
            </div>
            {failed && <ErrorState compact error={failed} onRetry={refetch} />}

            {quote?.sellers.map((g) => {
              const sellerLines = quote.lines.filter((l) => l.sellerId === g.sellerId);
              // Free delivery is judged on the items' value before any coupon (same rule as the server).
              const itemsValue = sellerLines.reduce((s, l) => s + l.lineTotalPaise, 0);
              const remaining = quote.freeShippingThresholdPaise - itemsValue;
              return (
                <section key={g.sellerId} className="rounded-2xl border border-line bg-white shadow-card overflow-hidden" aria-label={`Items from ${g.sellerName}`}>
                  <header className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 border-b border-line bg-[#fbfaf5]">
                    <p className="font-semibold flex items-center gap-2"><Store size={16} className="text-forest" />Sold by {g.sellerName}</p>
                    <p className="text-sm text-muted flex items-center gap-1.5"><Truck size={15} />{g.shippingPaise ? `Delivery ${formatMoney(g.shippingPaise)}` : <span className="text-success font-semibold">Free delivery</span>}{g.estimate?.serviceable && ` · ${g.estimate.minDays}–${g.estimate.maxDays} days`}</p>
                  </header>
                  {g.shippingPaise > 0 && remaining > 0 && (
                    <div className="px-5 pt-3">
                      <p className="text-[13px] text-muted">Add <strong className="text-ink">{formatMoney(remaining)}</strong> more from this seller for free delivery</p>
                      <div className="h-1.5 rounded-full bg-mint mt-1.5 overflow-hidden"><div className="h-full rounded-full bg-gradient-to-r from-gold to-gold-light" style={{ width: `${Math.min(100, (itemsValue / quote.freeShippingThresholdPaise) * 100)}%` }} /></div>
                    </div>
                  )}
                  <ul className="divide-y divide-line">
                    {sellerLines.map((l) => {
                      const off = percentOff(l.unitPaise, l.mrpPaise);
                      return (
                        <li key={l.listingId} className="p-5">
                          <div className="flex gap-4">
                            <Link href={`/products/${l.productSlug}`} className="relative size-24 md:size-28 shrink-0 rounded-xl bg-white border border-line overflow-hidden"><Image src={l.image} alt={l.name} fill sizes="112px" className="object-contain p-2" unoptimized /></Link>
                            <div className="flex-1 min-w-0">
                              <Link href={`/products/${l.productSlug}`} className="font-semibold hover:text-forest line-clamp-2">{l.name}</Link>
                              {l.variantLabel !== 'Standard' && <p className="text-sm text-muted">{l.variantLabel}</p>}
                              <p className="text-[12.5px] text-muted mt-0.5">Seller: {l.sellerName}</p>
                              <div className="flex flex-wrap items-baseline gap-2 mt-2">
                                {l.mrpPaise > l.unitPaise && <span className="text-sm text-muted line-through">{formatMoney(l.mrpPaise)}</span>}
                                <span className="text-lg font-bold">{formatMoney(l.unitPaise)}</span>
                                {off > 0 && <span className="text-sm font-bold text-success">{off}% off</span>}
                                {l.priceSource === 'TIER' && <span className="rounded bg-info-bg text-info text-[11px] font-bold px-1.5 py-0.5">Bulk price</span>}
                                {l.priceSource === 'DEAL' && <span className="rounded bg-danger text-white text-[11px] font-bold px-1.5 py-0.5">Deal price</span>}
                                {l.couponEligible === false && <span className="text-[11px] text-muted">Coupons don’t apply to this sale item</span>}
                              </div>
                              {l.quantity > 1 && <p className="text-[13px] text-muted mt-0.5">{l.quantity} × {formatMoney(l.unitPaise)} = <strong className="text-ink">{formatMoney(l.lineTotalPaise)}</strong></p>}
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-5 mt-4">
                            <div className="flex items-center gap-2" role="group" aria-label={`Quantity of ${l.name}`}>
                              <button className="size-8 rounded-full border border-line-strong grid place-items-center hover:border-forest" aria-label="Decrease" onClick={() => (l.quantity > 1 ? setQuantity(l.listingId, l.quantity - 1) : remove(l.listingId))}><Minus size={14} /></button>
                              <span className="w-10 text-center font-bold tabular-nums border border-line rounded-md py-0.5" aria-live="polite">{l.quantity}</span>
                              <button className="size-8 rounded-full border border-line-strong grid place-items-center hover:border-forest" aria-label="Increase" onClick={() => setQuantity(l.listingId, l.quantity + 1)}><Plus size={14} /></button>
                            </div>
                            <button className="text-sm font-semibold uppercase tracking-wide text-ink/80 hover:text-forest inline-flex items-center gap-1.5" onClick={() => saveForLater(l.listingId, true)}><Bookmark size={15} />Save for later</button>
                            <button className="text-sm font-semibold uppercase tracking-wide text-ink/80 hover:text-danger inline-flex items-center gap-1.5" onClick={() => remove(l.listingId)}><Trash2 size={15} />Remove</button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
            {problems.length > 0 && (
              <section className="rounded-2xl border border-line border-l-[3px] border-l-warning bg-white shadow-card overflow-hidden" aria-labelledby="attention-title">
                <header className="px-5 py-3 border-b border-line bg-[#fffbf2]">
                  <h2 id="attention-title" className="text-[15px] font-semibold flex items-center gap-2"><TriangleAlert size={16} className="text-warning" />Needs your attention ({problems.length})</h2>
                  <p className="text-[13px] text-muted mt-0.5">{problems.length === 1 ? 'This item' : 'These items'} can’t be ordered as {problems.length === 1 ? 'it is' : 'they are'}. Fix or remove {problems.length === 1 ? 'it' : 'them'} to continue.</p>
                </header>
                <ul className="divide-y divide-line">
                  {problems.map((pr) => (
                    <NeedsAttention key={pr.listingId} problem={pr} mode={mode}
                      onQuantity={(q) => setQuantity(pr.listingId, q)} onPersonal={() => setMode('RETAIL')} onRemove={() => remove(pr.listingId)} />
                  ))}
                </ul>
              </section>
            )}
            {unknown.map((l) => <div key={l.listingId} className="rounded-2xl border border-line bg-white p-4 flex items-center gap-3"><p className="flex-1 text-sm text-muted">An item in your cart is no longer available.</p><button className="btn btn-outline btn-sm" onClick={() => remove(l.listingId)}>Remove</button></div>)}
            {!quote && !error && <Skeleton className="h-64 rounded-2xl" />}
            <SavedForLater />
          </div>

          <aside className="lg:sticky lg:top-32 grid gap-4" aria-label="Order summary">
            <section className="rounded-2xl border border-line bg-white shadow-card p-5">
              <p className="font-semibold flex items-center gap-2 mb-3"><Tag size={16} className="text-forest" />Apply a coupon</p>
              {quote?.coupon ? (
                <div className="flex items-start gap-2 rounded-xl border border-success/30 bg-success-bg px-3 py-2.5 text-sm">
                  <Check size={16} className="text-success mt-0.5" />
                  <p className="flex-1"><strong>{quote.coupon.code}</strong> applied<br /><span className="text-muted">{quote.coupon.description}</span></p>
                  <button aria-label="Remove coupon" className="text-muted hover:text-danger" onClick={() => { setApplied(undefined); setCoupon(''); }}><X size={16} /></button>
                </div>
              ) : (
                <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); setCouponNotice(null); setApplied(coupon.trim().toUpperCase() || undefined); }}>
                  <label htmlFor="coupon" className="sr-only">Coupon code</label>
                  <input id="coupon" className="input min-h-[42px] uppercase" placeholder="Enter coupon code" value={coupon} onChange={(e) => setCoupon(e.target.value)} />
                  <button className="btn btn-outline btn-sm min-h-[42px] px-4">Apply</button>
                </form>
              )}
              {couponError && <p className="error-text mt-2" role="alert">{couponError}</p>}
            </section>
            {!quote && (errorProblems || failed) ? (
              <section className="rounded-2xl border border-line bg-white shadow-card p-6 text-center" aria-label="Price details">
                <span className="mx-auto grid size-11 place-items-center rounded-xl bg-mint text-forest"><Receipt size={20} /></span>
                <p className="mt-3 font-semibold">Your total will appear here</p>
                <p className="mt-1 text-[13.5px] text-muted">{errorProblems ? 'Sort out the items marked “Needs your attention” to see prices and continue to checkout.' : 'We’ll show the price details as soon as your cart loads.'}</p>
              </section>
            ) : (
              <PriceDetails quote={quote} fetching={isFetching}>
                <Link href="/checkout" aria-disabled={!quote?.lines.length} className={cn('btn btn-primary btn-lg w-full h-13 text-[16px]', !quote?.lines.length && 'pointer-events-none opacity-50')}>Proceed to checkout<ArrowRight size={18} /></Link>
              </PriceDetails>
            )}
          </aside>
        </div>
      </div>

      {/* Phones: total and the checkout button stay in reach */}
      {quote && (
        <div className="lg:hidden fixed bottom-[56px] inset-x-0 z-30 bg-white border-t border-line px-4 py-2.5 flex items-center gap-3 shadow-lift">
          <div className="flex-1 min-w-0"><p className="text-lg font-bold leading-tight">{formatMoney(quote.totalPaise)}</p><a href="#price" className="text-xs text-forest font-semibold">View price details</a></div>
          <Link href="/checkout" className="btn btn-primary" aria-label="Checkout">Place order</Link>
        </div>
      )}
    </div>
  );
}
