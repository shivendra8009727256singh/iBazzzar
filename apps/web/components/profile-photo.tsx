'use client';
/* eslint-disable @next/next/no-img-element -- profile photos and local previews, shown as-is */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Camera, Minus, Plus, Trash2, Move, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { del, upload } from '@/lib/api';
import { cn } from '@/lib/format';
import { Button, ConfirmButton, Modal } from './ui';

const initialsOf = (name: string) => name.trim().split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase() || '?';

/** A person's photo, or their initials when they haven't added one. */
export function Avatar({ name, url, className, rounded = 'rounded-full' }: { name: string; url?: string | null; className?: string; rounded?: string }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [url]);
  return (
    <span className={cn('relative grid shrink-0 place-items-center overflow-hidden font-bold select-none', rounded, className)}>
      {url && !broken
        ? <img src={url} alt="" className="absolute inset-0 size-full object-cover" onError={() => setBroken(true)} />
        : <span aria-hidden>{initialsOf(name)}</span>}
    </span>
  );
}

// ─── Cropper ───────────────────────────────────────────────────────────────────

const VIEW = 288; // crop area, px
const OUT = 512; // saved photo, px
const MAX_ZOOM = 4;
const SOURCE_TYPES = /^image\/(jpeg|png|webp)$/;
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const MIN_SOURCE_PX = 96;

type Pos = { x: number; y: number };

/**
 * Lets the person drag the photo up, down and sideways and zoom (slider, buttons, mouse wheel, pinch or keyboard) until
 * their face sits in the circle, then saves a square JPEG. The server re-encodes it to a 512 × 512 WebP.
 */
export function PhotoCropper({ file, onCancel, onDone }: { file: File | null; onCancel: () => void; onDone: (photo: File) => void | Promise<void> }) {
  const [src, setSrc] = useState<string | null>(null);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pos, setPos] = useState<Pos>({ x: 0, y: 0 });
  const [busy, setBusy] = useState(false);
  const view = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, Pos>());
  const gesture = useRef<{ start: Pos; pos: Pos; dist: number; zoom: number } | null>(null);

  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    const el = new Image();
    el.onload = () => {
      if (el.naturalWidth < MIN_SOURCE_PX || el.naturalHeight < MIN_SOURCE_PX) { toast.error(`This photo is too small. Choose one at least ${MIN_SOURCE_PX} × ${MIN_SOURCE_PX} pixels.`); onCancel(); return; }
      const s = Math.max(VIEW / el.naturalWidth, VIEW / el.naturalHeight);
      setImg(el); setZoom(1); setPos({ x: (VIEW - el.naturalWidth * s) / 2, y: (VIEW - el.naturalHeight * s) / 2 });
    };
    el.onerror = () => { toast.error('This photo couldn’t be opened. Try a JPEG or PNG.'); onCancel(); };
    el.src = url;
    setSrc(url);
    return () => { URL.revokeObjectURL(url); setImg(null); setSrc(null); };
  }, [file, onCancel]);

  const base = img ? Math.max(VIEW / img.naturalWidth, VIEW / img.naturalHeight) : 1;
  const scale = base * zoom;
  const w = (img?.naturalWidth ?? 0) * scale;
  const h = (img?.naturalHeight ?? 0) * scale;
  /** The photo always covers the whole crop area. */
  const clamp = useCallback((p: Pos, s: number): Pos => {
    if (!img) return p;
    const dw = img.naturalWidth * s; const dh = img.naturalHeight * s;
    return { x: Math.min(0, Math.max(VIEW - dw, p.x)), y: Math.min(0, Math.max(VIEW - dh, p.y)) };
  }, [img]);

  /** Zooms around the centre of the circle (or a given point), so what's in the middle stays there. */
  const zoomTo = useCallback((next: number, at: Pos = { x: VIEW / 2, y: VIEW / 2 }, from?: { pos: Pos; zoom: number }) => {
    if (!img) return;
    const z = Math.min(MAX_ZOOM, Math.max(1, next));
    const b = Math.max(VIEW / img.naturalWidth, VIEW / img.naturalHeight);
    const origin = from ?? { pos, zoom };
    const ix = (at.x - origin.pos.x) / (b * origin.zoom); const iy = (at.y - origin.pos.y) / (b * origin.zoom);
    setZoom(z);
    setPos(clamp({ x: at.x - ix * b * z, y: at.y - iy * b * z }, b * z));
  }, [img, pos, zoom, clamp]);

  // Mouse wheel / trackpad zoom (needs a non-passive listener to stop the page scrolling).
  useEffect(() => {
    const el = view.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomTo(zoom * Math.exp(-e.deltaY / 400), { x: e.clientX - r.left, y: e.clientY - r.top });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoom, zoomTo]);

  const local = (e: React.PointerEvent): Pos => { const r = view.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const startGesture = () => {
    const pts = [...pointers.current.values()];
    const mid = pts.length > 1 ? { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 } : pts[0];
    gesture.current = mid ? { start: mid, pos, dist: pts.length > 1 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0, zoom } : null;
  };
  const onPointerDown = (e: React.PointerEvent) => {
    view.current?.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, local(e));
    startGesture();
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId) || !gesture.current) return;
    pointers.current.set(e.pointerId, local(e));
    const pts = [...pointers.current.values()];
    const g = gesture.current;
    if (pts.length > 1 && g.dist) {
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      zoomTo(g.zoom * (dist / g.dist), g.start, { pos: g.pos, zoom: g.zoom });
    } else {
      setPos(clamp({ x: g.pos.x + pts[0].x - g.start.x, y: g.pos.y + pts[0].y - g.start.y }, scale));
    }
  };
  const onPointerUp = (e: React.PointerEvent) => { pointers.current.delete(e.pointerId); startGesture(); };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 40 : 10;
    const moves: Record<string, Pos> = { ArrowUp: { x: 0, y: -step }, ArrowDown: { x: 0, y: step }, ArrowLeft: { x: -step, y: 0 }, ArrowRight: { x: step, y: 0 } };
    if (moves[e.key]) { e.preventDefault(); setPos(clamp({ x: pos.x + moves[e.key].x, y: pos.y + moves[e.key].y }, scale)); }
    if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomTo(zoom + 0.2); }
    if (e.key === '-') { e.preventDefault(); zoomTo(zoom - 0.2); }
  };
  const reset = () => { if (!img) return; setZoom(1); setPos({ x: (VIEW - img.naturalWidth * base) / 2, y: (VIEW - img.naturalHeight * base) / 2 }); };

  const save = async () => {
    if (!img || !file) return;
    setBusy(true);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = OUT; canvas.height = OUT;
      const g = canvas.getContext('2d')!;
      g.fillStyle = '#fff'; g.fillRect(0, 0, OUT, OUT);
      g.imageSmoothingQuality = 'high';
      const side = VIEW / scale;
      g.drawImage(img, -pos.x / scale, -pos.y / scale, side, side, 0, 0, OUT, OUT);
      const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/jpeg', 0.92));
      if (!blob) throw new Error('This photo couldn’t be prepared. Please try another one.');
      await onDone(new File([blob], 'profile-photo.jpg', { type: 'image/jpeg' }));
    } catch (e) {
      toast.error((e as Error).message);
    } finally { setBusy(false); }
  };

  return (
    <Modal open={!!file} onOpenChange={(o) => { if (!o && !busy) onCancel(); }} title="Adjust your photo" description="Drag the photo to move it up, down or sideways. Zoom to fit your face in the circle.">
      <div className="grid justify-items-center gap-4">
        <div ref={view} tabIndex={0} role="application" aria-label="Photo position. Drag, or use the arrow keys to move and plus or minus to zoom."
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onKeyDown={onKeyDown}
          className="relative overflow-hidden rounded-2xl bg-ink/90 cursor-grab active:cursor-grabbing touch-none outline-none focus-visible:ring-4 focus-visible:ring-emerald/30"
          style={{ width: VIEW, height: VIEW }}>
          {src && img && (
            <img src={src} alt="" draggable={false} className="absolute max-w-none select-none pointer-events-none"
              style={{ width: w, height: h, transform: `translate(${pos.x}px, ${pos.y}px)` }} />
          )}
          {/* The part outside the circle is dimmed; a thin grid helps line up eyes and chin. */}
          <div aria-hidden className="pointer-events-none absolute inset-0 rounded-full shadow-[0_0_0_999px_rgb(16_24_20/0.55)] ring-2 ring-white/90" />
          <div aria-hidden className="pointer-events-none absolute inset-0 rounded-full overflow-hidden opacity-30">
            <div className="absolute inset-y-0 left-1/3 w-px bg-white" /><div className="absolute inset-y-0 left-2/3 w-px bg-white" />
            <div className="absolute inset-x-0 top-1/3 h-px bg-white" /><div className="absolute inset-x-0 top-2/3 h-px bg-white" />
          </div>
          {!img && <span className="absolute inset-0 grid place-items-center text-sm text-white/80">Opening photo…</span>}
        </div>

        <div className="flex w-full max-w-[288px] items-center gap-2">
          <button type="button" className="btn btn-ghost btn-icon" aria-label="Zoom out" onClick={() => zoomTo(zoom - 0.25)} disabled={zoom <= 1}><Minus size={16} /></button>
          <input type="range" min={1} max={MAX_ZOOM} step={0.01} value={zoom} onChange={(e) => zoomTo(Number(e.target.value))} aria-label="Zoom" className="flex-1 accent-[var(--color-emerald,#0f6b4b)]" />
          <button type="button" className="btn btn-ghost btn-icon" aria-label="Zoom in" onClick={() => zoomTo(zoom + 0.25)} disabled={zoom >= MAX_ZOOM}><Plus size={16} /></button>
        </div>
        <p className="flex items-center gap-1.5 text-xs text-muted"><Move size={13} />Drag to move · scroll or pinch to zoom</p>

        <div className="flex w-full flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
          <Button type="button" variant="ghost" size="sm" onClick={reset} disabled={!img || busy}><RotateCcw size={15} />Reset</Button>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>Cancel</Button>
            <Button type="button" onClick={save} loading={busy} disabled={!img}>Use this photo</Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

/** Checks a chosen file before opening the cropper. Returns an error message, or null when it can be used. */
function checkSource(file: File) {
  if (!SOURCE_TYPES.test(file.type)) return 'Choose a JPEG, PNG or WebP photo.';
  if (file.size > MAX_SOURCE_BYTES) return 'This photo is larger than 20 MB. Please choose a smaller one.';
  return null;
}

/** Hidden file input + cropper. `pick()` opens the file chooser; the cropped photo goes to onPhoto. */
function usePhotoChooser(onPhoto: (photo: File) => void | Promise<void>) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const cancel = useCallback(() => setFile(null), []);
  const element = (
    <>
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" tabIndex={-1} aria-hidden data-testid="profile-photo-input"
        onChange={(e) => {
          const f = e.target.files?.[0]; e.target.value = '';
          if (!f) return;
          const problem = checkSource(f);
          if (problem) toast.error(problem); else setFile(f);
        }} />
      <PhotoCropper file={file} onCancel={cancel} onDone={async (photo) => { await onPhoto(photo); setFile(null); }} />
    </>
  );
  return { pick: () => input.current?.click(), element };
}

// ─── Sign-up: the photo is kept in the browser and uploaded once the account exists ───

export function ProfilePhotoField({ name, value, onChange }: { name: string; value: File | null; onChange: (photo: File | null) => void }) {
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    if (!value) { setPreview(null); return; }
    const url = URL.createObjectURL(value);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [value]);
  const chooser = usePhotoChooser((photo) => onChange(photo));
  return (
    <div className="flex items-center gap-4 sm:col-span-2">
      <button type="button" onClick={chooser.pick} aria-label={value ? 'Change profile photo' : 'Add a profile photo'}
        className="group relative rounded-full focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-emerald/25">
        {preview || name.trim()
          ? <Avatar name={name} url={preview} className={cn('size-20 text-2xl', preview ? 'bg-cream' : 'bg-mint text-forest border-2 border-dashed border-forest/30')} />
          : <span className="size-20 rounded-full grid place-items-center bg-mint text-forest/70 border-2 border-dashed border-forest/30"><Camera size={24} aria-hidden /></span>}
        <span className="absolute -bottom-0.5 -right-0.5 size-7 rounded-full bg-emerald text-white grid place-items-center ring-2 ring-white shadow"><Camera size={14} /></span>
      </button>
      <div className="min-w-0">
        <p className="label mb-0.5">Profile photo <span className="font-normal text-muted">(optional)</span></p>
        <p className="hint mb-2">A clear photo of your face or your business logo. JPEG, PNG or WebP.</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" onClick={chooser.pick}><Camera size={15} />{value ? 'Change photo' : 'Add photo'}</Button>
          {value && <Button type="button" variant="ghost" size="sm" onClick={() => onChange(null)}><Trash2 size={15} />Remove</Button>}
        </div>
      </div>
      {chooser.element}
    </div>
  );
}

/** Uploads a cropped photo for the signed-in person and refreshes their session everywhere. */
export async function saveProfilePhoto(photo: File) {
  return upload<{ avatarUrl: string }>('/auth/avatar', photo);
}

// ─── Signed in: change or remove the photo (customers, business buyers, sellers and staff) ───

export function ProfilePhotoCard({ name, url }: { name: string; url: string | null }) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ['me'] });
  const chooser = usePhotoChooser(async (photo) => {
    await saveProfilePhoto(photo);
    await refresh();
    toast.success('Profile photo updated');
  });
  const remove = async () => {
    await del('/auth/avatar');
    await refresh();
    toast.success('Profile photo removed');
  };
  return (
    <section aria-labelledby="profile-photo-heading" className="card card-pad max-w-2xl">
      <h2 id="profile-photo-heading" className="text-lg mb-4">Profile photo</h2>
      <div className="flex flex-wrap items-center gap-5">
        <button type="button" onClick={chooser.pick} aria-label="Change profile photo" className="group relative rounded-full focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-emerald/25">
          <Avatar name={name} url={url} className="size-24 text-3xl bg-gradient-to-br from-gold-light to-gold text-deep shadow-card" />
          <span className="absolute inset-0 rounded-full bg-black/0 group-hover:bg-black/30 transition grid place-items-center">
            <Camera size={22} className="text-white opacity-0 group-hover:opacity-100 transition" />
          </span>
        </button>
        <div className="min-w-0 flex-1">
          <p className="text-sm text-muted mb-3">{url ? 'This photo appears on your account and in the menu.' : 'Add a photo so your account is easy to recognise. Without one we show your initials.'}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={chooser.pick}><Camera size={15} />{url ? 'Change photo' : 'Upload photo'}</Button>
            {url && (
              <ConfirmButton variant="ghost" danger title="Remove your profile photo?" body="Your initials will be shown instead. You can add a photo again at any time." confirmLabel="Remove photo" onConfirm={remove}>
                <Trash2 size={15} />Remove
              </ConfirmButton>
            )}
          </div>
        </div>
      </div>
      {chooser.element}
    </section>
  );
}
