'use client';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { KeyRound, Mail } from 'lucide-react';
import { ApiError, post } from '@/lib/api';
import type { User } from '@/lib/types';
import { Alert, Badge, Button, Field, Input, useFormErrors } from './ui';

const digitsOnly = (v: string) => v.replace(/\D/g, '').slice(0, 6);

/** What the password step answers: every sign-in then needs the 6-digit code emailed to the account. */
export type SignInChallenge = { challenge: string; sentTo?: string; expiresInMinutes?: number; resendInSeconds?: number };

/**
 * Second step of signing in: the 6-digit code emailed to the account, with "send a new code" after a short wait.
 * Calls onRestart when the attempt has expired or used up its tries, so the page can ask for the password again.
 */
export function TwoStepCodeForm({ challenge: ch, onDone, onRestart }: { challenge: SignInChallenge; onDone: (user: User) => void; onRestart: (message: string) => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState(ch.sentTo);
  const [wait, setWait] = useState(ch.resendInSeconds ?? 60);
  const [resending, setResending] = useState(false);
  const errors = useFormErrors();
  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); errors.clear();
    try {
      const { user } = await post<{ user: User }>('/auth/two-step/verify', { challenge: ch.challenge, code });
      onDone(user);
    } catch (err) {
      setBusy(false);
      if (err instanceof ApiError && err.fields.challenge === 'restart') return onRestart(err.message);
      errors.set(err);
      setCode('');
    }
  };
  const resend = async () => {
    setResending(true); errors.clear();
    try {
      const r = await post<{ sentTo: string; resendInSeconds: number }>('/auth/two-step/resend', { challenge: ch.challenge });
      setSentTo(r.sentTo); setWait(r.resendInSeconds); setCode('');
      toast.success('A new code is on its way. The old one no longer works.');
    } catch (err) {
      if (err instanceof ApiError && err.fields.challenge === 'restart') return onRestart(err.message);
      if (err instanceof ApiError && err.fields.resendInSeconds) setWait(Number(err.fields.resendInSeconds));
      errors.set(err);
    } finally { setResending(false); }
  };
  return (
    <form onSubmit={submit} className="grid gap-4" noValidate>
      <div className="flex items-start gap-3 rounded-xl bg-mint/60 p-3 text-sm">
        <Mail size={18} className="mt-0.5 shrink-0 text-forest" />
        <p>We’ve emailed a 6-digit code to <strong className="break-all">{sentTo}</strong>. It works for {ch.expiresInMinutes ?? 10} minutes. Check your spam folder if you don’t see it.</p>
      </div>
      {errors.message && <Alert>{errors.message}</Alert>}
      <Field label="Code from your email" error={errors.field('code')}>
        <Input inputMode="numeric" autoComplete="one-time-code" placeholder="123456" className="text-center text-xl tracking-[0.4em] tabular-nums" value={code} onChange={(e) => setCode(digitsOnly(e.target.value))} autoFocus />
      </Field>
      <Button size="lg" loading={busy} disabled={code.length !== 6}>Verify and sign in</Button>
      <p className="text-sm text-muted">
        Didn’t get it?{' '}
        {wait > 0
          ? <span>You can ask for a new code in <strong className="tabular-nums text-ink">{wait}s</strong>.</span>
          : <button type="button" className="link" disabled={resending} onClick={resend}>{resending ? 'Sending…' : 'Send a new code'}</button>}
      </p>
    </form>
  );
}

/** Profile & security: every sign-in is protected by a code sent to the account's email. Nothing to set up. */
export function SignInProtection({ email }: { email: string }) {
  return (
    <section id="two-step" className="card card-pad grid gap-3 max-w-2xl scroll-mt-32">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg flex items-center gap-2"><KeyRound size={18} />Two-step sign-in</h2>
        <Badge tone="success">On · email code</Badge>
      </div>
      <p className="text-sm text-muted">Every sign-in needs your password and a 6-digit code we email to <strong className="text-ink break-all">{email}</strong>, so a stolen password alone can’t open your account. Keep your email account secure too.</p>
    </section>
  );
}
