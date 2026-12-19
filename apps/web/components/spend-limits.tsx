'use client';
import { useState } from 'react';
import { toast } from 'sonner';
import { patch } from '@/lib/api';
import { formatMoney, rupeesToPaise } from '@/lib/format';
import { Alert, Button, Field, Input, Modal, useFormErrors } from '@/components/ui';

export type Limits = { orderLimitPaise?: number | null; monthlyLimitPaise?: number | null; usedThisMonthPaise?: number };

/** Two optional rupee fields. Empty means no limit. */
export type LimitText = { order: string; month: string };
export const NO_LIMITS: LimitText = { order: '', month: '' };
const toText = (p?: number | null) => (p == null ? '' : String(p / 100));
export const toLimits = (t: LimitText) => ({ orderLimitPaise: t.order === '' ? null : rupeesToPaise(t.order), monthlyLimitPaise: t.month === '' ? null : rupeesToPaise(t.month) });

export function LimitFields({ value, onChange }: { value: LimitText; onChange: (v: LimitText) => void }) {
  const clean = (s: string) => s.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1');
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Limit per order (₹)" hint="Empty: no limit"><Input inputMode="decimal" value={value.order} onChange={(e) => onChange({ ...value, order: clean(e.target.value) })} /></Field>
      <Field label="Limit per month (₹)" hint="Empty: no limit"><Input inputMode="decimal" value={value.month} onChange={(e) => onChange({ ...value, month: clean(e.target.value) })} /></Field>
    </div>
  );
}

/** "₹5,000 per order · ₹12,000 of ₹50,000 used this month", or "No spending limit". */
export function limitText(l: Limits) {
  const parts = [
    l.orderLimitPaise != null && `${formatMoney(l.orderLimitPaise)} per order`,
    l.monthlyLimitPaise != null && `${formatMoney(l.usedThisMonthPaise ?? 0)} of ${formatMoney(l.monthlyLimitPaise)} used this month`,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'No spending limit';
}

/** Button and dialog to change one member's limits. */
export function EditLimits({ member, onSaved }: { member: { id: string; name: string } & Limits; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<LimitText>(NO_LIMITS);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors();
  const show = () => { setText({ order: toText(member.orderLimitPaise), month: toText(member.monthlyLimitPaise) }); errors.clear(); setOpen(true); };
  const save = async () => {
    setBusy(true); errors.clear();
    try { await patch(`/business/members/${member.id}`, toLimits(text)); toast.success(`${member.name}’s spending limit saved`); setOpen(false); onSaved(); } catch (e) { errors.set(e); } finally { setBusy(false); }
  };
  return (
    <>
      <button type="button" className="link text-xs" aria-label={`Change the spending limit of ${member.name}`} onClick={show}>Change limit</button>
      <Modal open={open} onOpenChange={setOpen} title={`Spending limit for ${member.name}`} description="Takes effect from their next purchase. They’re told about the change.">
        <div className="grid gap-4">
          {errors.message && <Alert>{errors.message}</Alert>}
          <LimitFields value={text} onChange={setText} />
          <ul className="text-sm text-muted grid gap-1 list-disc pl-5">
            <li>A quotation they accept above a limit waits for approval.</li>
            <li>A cart order above a limit is refused.</li>
            <li>For an approver or admin, the per-order limit is also the most they can approve.</li>
          </ul>
          <Button loading={busy} onClick={save} className="justify-self-start">Save limit</Button>
        </div>
      </Modal>
    </>
  );
}
