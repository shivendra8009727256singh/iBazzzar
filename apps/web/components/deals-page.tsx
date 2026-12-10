'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowRight, Bell, BellRing, ChevronLeft, ChevronRight, Star, Store } from 'lucide-react';
import { api, post } from '@/lib/api';
import type { Product } from '@/lib/types';
import { cn, formatMoney } from '@/lib/format';
import { useSession } from './providers';
import { ProductGrid } from './product-card';
import { CountdownBoxes } from './home-sections';
import { TILE_BG } from '@/lib/tiles';

export type DealProduct = Product & { score?: number; upcomingDealPricePaise?: number };
export type Slide = { promotionId: string; name: string; description: string; discountBps: number; endsAt: string; seller: string; product: DealProduct };
export type EventBanner = { id: string; name: string; description: string; discountBps: number; startsAt: string; endsAt: string; bannerUrl: string | null; products: DealProduct[] };
const pct = (bps: number) => Math.round(bps / 100);
const unopt = (src: string) => src.startsWith('/api/');

/** A live IBazzzar sale takes the whole banner. */
export function EventHero({ event }: { event: EventBanner }) {
  return (
    <div className="relative overflow-hidden text-white bg-[linear-gradient(115deg,#3d0808_0%,#c8331f_55%,#e8902d_100%)]">
      {event.bannerUrl && <Image src={event.bannerUrl} alt="" fill priority sizes="100vw" className="object-cover opacity-35" unoptimized={unopt(event.bannerUrl)} />}
      <span className="absolute inset-0 bg-gradient-to-r from-black/45 via-black/15 to-transparent" aria-hidden />
      <div className="container-page relative py-9 md:py-14 grid gap-8 lg:grid-cols-[1.1fr_1fr] items-center">
        <div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 border border-white/25 px-3 py-1 text-[11px] md:text-xs font-bold uppercase tracking-[0.16em]">IBazzzar sale · live now</span>
          <h1 className="mt-4 font-display text-[42px] leading-[1.02] md:text-[68px] text-white">{event.name}</h1>
          <p className="mt-2 font-display text-[30px] md:text-[44px] bg-gradient-to-b from-white to-[#ffd98a] bg-clip-text text-transparent">{pct(event.discountBps)}% off</p>
          <p className="text-white/85 mt-2 max-w-lg text-[15px] md:text-[17px]">{event.description}</p>
          <div className="mt-6 flex flex-wrap items-end gap-5">
            <CountdownBoxes endsAt={event.endsAt} />
            <a href={`#deal-${event.id}`} className="btn bg-white text-ink hover:bg-ivory rounded-full">Shop the sale<ArrowRight size={16} /></a>
          </div>
        </div>
        {event.products.length > 0 && (
          // The same collage as the Deals page banner always had: tilted product tiles with the red deal tag.
          <div className="relative h-[230px] sm:h-[300px] md:h-[340px] max-lg:hidden sm:max-lg:block">
            {event.products.slice(0, 3).map((p, i) => (
              <Link key={p.listingId} href={`/products/${p.slug}`} aria-label={p.name}
                className={cn('absolute rounded-[28px] bg-white/95 shadow-[0_30px_60px_-20px_rgba(0,0,0,0.5)] overflow-hidden transition duration-500 hover:-translate-y-2 hover:rotate-0',
                  i === 0 && 'left-[22%] top-[6%] w-[44%] aspect-square z-20 -rotate-3',
                  i === 1 && 'left-0 top-[34%] w-[34%] aspect-square z-10 rotate-[-9deg]',
                  i === 2 && 'right-0 top-[30%] w-[34%] aspect-square z-10 rotate-[8deg]')}>
                <span className={cn('absolute inset-0', TILE_BG[i % TILE_BG.length])} />
                <Image src={p.image} alt="" fill sizes="240px" className="object-contain p-6" unoptimized={unopt(p.image)} />
                <span className="absolute top-3 left-3 rounded-full bg-danger text-white text-[11px] font-bold px-2 py-0.5">DEAL · {pct(p.promotion?.discountBps ?? event.discountBps)}% OFF</span>
                <span className="absolute bottom-0 inset-x-0 bg-white/95 px-3 py-2 text-[12px] font-bold text-ink truncate">{formatMoney(p.pricePaise)} <span className="text-muted font-normal line-through">{formatMoney(p.listPricePaise ?? p.mrpPaise)}</span></span>
              </Link>
            ))}
            <span className="absolute right-[6%] top-0 z-30 size-24 md:size-28 rounded-full bg-[#ffd98a] text-[#7a1a10] grid place-items-center text-center font-display leading-none rotate-12 shadow-lift">
              <span><span className="block text-[12px] font-sans font-bold tracking-wider">SALE</span><span className="text-[34px] md:text-[40px]">{pct(event.discountBps)}%</span><span className="block text-[12px] font-sans font-bold">OFF</span></span>
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

/** No sale running: the best deals (pinned by staff first), one per seller, rotating every few seconds. */
export function DealSlider({ slides, bg }: { slides: Slide[]; bg: string }) {
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (slides.length < 2 || paused) return;
    const t = setInterval(() => setI((x) => (x + 1) % slides.length), 6000);
    return () => clearInterval(t);
  }, [slides.length, paused]);
  const s = slides[i];
  if (!s) return null;
  const p = s.product;
  return (
    <div className="relative overflow-hidden text-white" style={{ background: bg }} onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)} onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}>
      <span className="absolute inset-0 opacity-[0.08] bg-[radial-gradient(circle_at_1px_1px,white_1px,transparent_0)] [background-size:20px_20px]" aria-hidden />
      <section aria-roledescription="carousel" aria-label="Featured deals" className="container-page relative py-8 md:py-12 grid gap-8 lg:grid-cols-[1.1fr_1fr] items-center min-h-[360px]">
        <div key={s.promotionId} className="animate-fade-up" aria-live={paused ? 'polite' : 'off'}>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 border border-white/20 px-3 py-1 text-[11px] md:text-xs font-bold uppercase tracking-[0.16em]"><Store size={13} className="text-[#ffd98a]" />{s.seller}</span>
          <h1 className="mt-4 text-white leading-[0.95]">
            <span className="block text-[20px] md:text-[26px] font-sans font-semibold text-white/85">{s.name}</span>
            <span className="block font-display text-[64px] md:text-[104px] bg-gradient-to-b from-white to-[#ffd98a] bg-clip-text text-transparent">{pct(s.discountBps)}% OFF</span>
          </h1>
          <p className="text-white/85 mt-1 text-[15px] md:text-[17px] line-clamp-2">{p.name}</p>
          <p className="mt-1 text-[22px] font-bold">{formatMoney(p.pricePaise)} <span className="text-base font-normal text-white/70 line-through">{formatMoney(p.listPricePaise ?? p.mrpPaise)}</span>
            {p.rating && p.rating.count > 0 && <span className="ml-3 inline-flex items-center gap-1 text-sm font-semibold align-middle"><Star size={14} fill="currentColor" className="text-[#ffd98a]" />{p.rating.average.toFixed(1)} ({p.rating.count})</span>}</p>
          <div className="mt-5 flex flex-wrap items-end gap-5">
            <CountdownBoxes endsAt={s.endsAt} />
            <Link href={`/products/${p.slug}`} className="btn bg-white text-ink hover:bg-ivory rounded-full">Shop this deal<ArrowRight size={16} /></Link>
          </div>
        </div>
        <Link href={`/products/${p.slug}`} className="relative mx-auto w-[62%] sm:w-[50%] lg:w-[72%] aspect-square rounded-[32px] bg-white/95 shadow-[0_30px_60px_-20px_rgba(0,0,0,0.5)] overflow-hidden" aria-label={p.name}>
          <span className={cn('absolute inset-0', TILE_BG[i % TILE_BG.length])} />
          <Image src={p.image} alt="" fill priority sizes="(max-width: 1024px) 60vw, 420px" className="object-contain p-8" unoptimized={unopt(p.image)} />
        </Link>
        {slides.length > 1 && (
          <div className="lg:col-span-2 flex items-center justify-center gap-3">
            <button type="button" aria-label="Previous deal" onClick={() => setI((x) => (x - 1 + slides.length) % slides.length)} className="size-9 rounded-full bg-white/15 hover:bg-white/25 grid place-items-center"><ChevronLeft size={18} /></button>
            {slides.map((x, k) => <button key={x.promotionId} type="button" aria-label={`Deal ${k + 1} of ${slides.length}: ${x.name}`} aria-current={k === i} onClick={() => setI(k)} className={cn('h-2 rounded-full transition-all', k === i ? 'w-7 bg-white' : 'w-2 bg-white/45')} />)}
            <button type="button" aria-label="Next deal" onClick={() => setI((x) => (x + 1) % slides.length)} className="size-9 rounded-full bg-white/15 hover:bg-white/25 grid place-items-center"><ChevronRight size={18} /></button>
          </div>
        )}
      </section>
    </div>
  );
}

const STEPS = [0, 10, 30, 50];
/** Every live deal, best first, with discount and category filters. */
export function LiveDeals({ products }: { products: DealProduct[] }) {
  const [min, setMin] = useState(0);
  const [category, setCategory] = useState('');
  const categories = useMemo(() => [...new Set(products.map((p) => p.category))].sort(), [products]);
  const shown = products.filter((p) => (p.promotion ? p.promotion.discountBps / 100 >= min : false) && (!category || p.category === category));
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 mb-4" role="group" aria-label="Filter deals">
        {STEPS.map((s) => (
          <button key={s} type="button" aria-pressed={min === s} onClick={() => setMin(s)}
            className={cn('rounded-full border px-3.5 py-1.5 text-sm font-semibold transition', min === s ? 'bg-ink text-white border-ink' : 'bg-white border-line hover:border-ink')}>
            {s ? `${s}% off or more` : 'All deals'}
          </button>
        ))}
        {categories.length > 1 && (
          <select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)} className="input w-auto min-h-[36px] py-1 text-sm ml-auto">
            <option value="">All categories</option>
            {categories.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        )}
      </div>
      {shown.length ? <ProductGrid products={shown} /> : <p className="rounded-2xl bg-white border border-line p-6 text-center text-muted">No deals match. Try a smaller discount or another category.</p>}
    </div>
  );
}

/** "Notify me" on an upcoming deal: an in-app notification when it starts. */
export function NotifyMe({ promotionId }: { promotionId: string }) {
  const { user } = useSession();
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['deal-reminders'], queryFn: () => api<{ promotionIds: string[] }>('/deals/reminders'), enabled: !!user });
  const [busy, setBusy] = useState(false);
  const on = data?.promotionIds.includes(promotionId) ?? false;
  if (!user) return <Link href={`/login?next=${encodeURIComponent('/deals#upcoming')}`} className="btn btn-outline btn-sm"><Bell size={15} />Sign in to get notified</Link>;
  const toggle = async () => {
    setBusy(true);
    try {
      await post(`/deals/${promotionId}/remind`, { on: !on });
      await qc.invalidateQueries({ queryKey: ['deal-reminders'] });
      toast.success(on ? 'Reminder removed' : 'We’ll let you know when it starts');
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <button type="button" onClick={toggle} disabled={busy} aria-pressed={on} className={cn('btn btn-sm', on ? 'btn-primary' : 'btn-outline')}>
      {on ? <><BellRing size={15} />You’ll be notified</> : <><Bell size={15} />Notify me</>}
    </button>
  );
}
