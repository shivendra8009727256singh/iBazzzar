'use client';
import { useState } from 'react';
import Link from 'next/link';
import { Alert, Button, Checkbox, Field, Input, useFormErrors } from '@/components/ui';

export type JoinDetails = { name: string; phone: string; password: string; acceptTerms: boolean; marketingOptIn: boolean };

/**
 * Creating an account from an invitation link: the email is the invitation's, so it can't be changed. `onSubmit` creates
 * the account and moves on; an error it throws is shown on the form.
 */
export function JoinAccountForm({ email, submitLabel, offers = false, onSubmit }: { email: string; submitLabel: string; offers?: boolean; onSubmit: (body: JoinDetails) => Promise<void> }) {
  const [f, setF] = useState({ name: '', phone: '', password: '', confirm: '', acceptTerms: false, marketingOptIn: false });
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    errors.clear();
    if (f.password !== f.confirm) { errors.set(new Error('The passwords don’t match')); return; }
    setBusy(true);
    try {
      const { confirm: _c, ...body } = f;
      await onSubmit(body);
    } catch (err) { errors.set(err); setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="grid gap-4" noValidate>
      <h2 className="text-lg">Create your account to join</h2>
      {errors.message && <Alert>{errors.message}</Alert>}
      <Field label="Email" hint="The invitation was sent here, so there’s nothing to confirm."><Input value={email} readOnly disabled /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Full name" required error={errors.field('name')}><Input autoComplete="name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Mobile number" required error={errors.field('phone')}><Input inputMode="numeric" autoComplete="tel-national" maxLength={10} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value.replace(/\D/g, '') })} /></Field>
        <Field label="Password" required error={errors.field('password')} hint="At least 12 characters. A short phrase works well."><Input type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
        <Field label="Confirm password" required error={f.confirm && f.confirm !== f.password ? 'The passwords don’t match' : undefined}><Input type="password" autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></Field>
      </div>
      <Checkbox checked={f.acceptTerms} onChange={(e) => setF({ ...f, acceptTerms: e.target.checked })} error={errors.field('acceptTerms')} label={<>I accept the <Link href="/pages/terms" className="link" target="_blank">Terms of Use</Link> and <Link href="/pages/privacy" className="link" target="_blank">Privacy Policy</Link>.</>} />
      {offers && <Checkbox checked={f.marketingOptIn} onChange={(e) => setF({ ...f, marketingOptIn: e.target.checked })} label="Send me offers and new arrivals by email (optional)" />}
      <Button size="lg" loading={busy}>{submitLabel}</Button>
    </form>
  );
}
