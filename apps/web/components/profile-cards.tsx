'use client';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { patch, post } from '@/lib/api';
import type { User } from '@/lib/types';
import { Alert, Button, Checkbox, Field, Input, useFormErrors } from './ui';

/** Name (and, for shoppers, email offers). Email and mobile are shown but changed through support. */
export function ProfileDetailsCard({ user, marketing: showMarketing = true }: { user: User; marketing?: boolean }) {
  const qc = useQueryClient();
  const [name, setName] = useState<string | null>(null);
  const [marketing, setMarketing] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors();
  const save = async () => {
    setBusy(true); errors.clear();
    try {
      await patch('/auth/profile', { name: (name ?? user.name).trim(), ...(showMarketing ? { marketingOptIn: marketing ?? user.marketingOptIn } : {}) });
      await qc.invalidateQueries({ queryKey: ['me'] });
      setName(null);
      toast.success('Profile updated');
    } catch (e) { errors.set(e); } finally { setBusy(false); }
  };
  return (
    <section className="card card-pad grid gap-4 max-w-2xl">
      <h2 className="text-lg">Your details</h2>
      {errors.message && <Alert>{errors.message}</Alert>}
      <Field label="Full name" error={errors.field('name')}><Input autoComplete="name" value={name ?? user.name} onChange={(e) => setName(e.target.value)} /></Field>
      <div className="grid sm:grid-cols-2 gap-4">
        <Field label="Email" hint={user.emailVerifiedAt ? 'Confirmed' : 'Not yet confirmed'}><Input value={user.email} disabled /></Field>
        <Field label="Mobile"><Input value={user.phone ?? ''} disabled /></Field>
      </div>
      {showMarketing && <Checkbox checked={marketing ?? user.marketingOptIn} onChange={(e) => setMarketing(e.target.checked)} label="Email me offers and new arrivals" />}
      <Button className="justify-self-start" loading={busy} onClick={save}>Save changes</Button>
    </section>
  );
}

export function ChangePasswordCard() {
  const qc = useQueryClient();
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '' });
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors();
  const change = async () => {
    setBusy(true); errors.clear();
    try { const r = await post<{ message: string }>('/auth/password', pw); toast.success(r.message); setPw({ currentPassword: '', newPassword: '' }); qc.invalidateQueries({ queryKey: ['sessions'] }); } catch (e) { errors.set(e); } finally { setBusy(false); }
  };
  return (
    <section className="card card-pad grid gap-4 max-w-2xl">
      <h2 className="text-lg">Change password</h2>
      {errors.message && <Alert>{errors.message}</Alert>}
      <Field label="Current password" error={errors.field('currentPassword')}><Input type="password" autoComplete="current-password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} /></Field>
      <Field label="New password" error={errors.field('newPassword')} hint="At least 12 characters. Other devices will be signed out."><Input type="password" autoComplete="new-password" value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} /></Field>
      <Button className="justify-self-start" loading={busy} onClick={change}>Update password</Button>
    </section>
  );
}
