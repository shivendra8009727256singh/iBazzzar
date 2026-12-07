'use client';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Copy, Download, KeyRound, Mail, ShieldCheck, Smartphone } from 'lucide-react';
import { ApiError, api, post } from '@/lib/api';
import type { User } from '@/lib/types';
import { formatDate } from '@/lib/format';
import { Alert, Badge, Button, Checkbox, Field, Input, useFormErrors } from './ui';

const digitsOnly = (v: string) => v.replace(/\D/g, '').slice(0, 6);

/** What the password step answers when a code is needed. */
export type SignInChallenge = { challenge: string; method: 'email' | 'app'; sentTo?: string; expiresInMinutes?: number; resendInSeconds?: number };

/**
 * Second step of signing in: the 6-digit code emailed to the Admin and staff, or the authenticator-app code (or a
 * recovery code) for accounts that turned the app on. Calls onRestart when the attempt has expired or used up its tries,
 * so the page can ask for the password again.
 */
export function TwoStepCodeForm({ challenge: ch, onDone, onRestart }: { challenge: SignInChallenge; onDone: (user: User) => void; onRestart: (message: string) => void }) {
  const byEmail = ch.method === 'email';
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState(ch.sentTo);
  const [wait, setWait] = useState(ch.resendInSeconds ?? 60);
  const [resending, setResending] = useState(false);
  const errors = useFormErrors();
  useEffect(() => {
    if (!byEmail || wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [byEmail, wait]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); errors.clear();
    try {
      const { user } = await post<{ user: User }>('/auth/two-step/verify', recovery ? { challenge: ch.challenge, recoveryCode: code } : { challenge: ch.challenge, code });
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
        {byEmail ? <Mail size={18} className="mt-0.5 shrink-0 text-forest" /> : <Smartphone size={18} className="mt-0.5 shrink-0 text-forest" />}
        <p>
          {byEmail
            ? <>We’ve emailed a 6-digit code to <strong className="break-all">{sentTo}</strong>. It works for {ch.expiresInMinutes ?? 10} minutes. Check your spam folder if you don’t see it.</>
            : recovery ? 'Enter one of the recovery codes you saved when you turned on two-step sign-in. Each code works once.' : 'Open your authenticator app and enter the 6-digit code for IBazzzar.'}
        </p>
      </div>
      {errors.message && <Alert>{errors.message}</Alert>}
      <Field label={byEmail ? 'Code from your email' : recovery ? 'Recovery code' : 'Code from your app'} error={errors.field('code')}>
        {recovery
          ? <Input autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="abcd-efgh" value={code} onChange={(e) => setCode(e.target.value.slice(0, 20))} autoFocus />
          : <Input inputMode="numeric" autoComplete="one-time-code" placeholder="123456" className="text-center text-xl tracking-[0.4em] tabular-nums" value={code} onChange={(e) => setCode(digitsOnly(e.target.value))} autoFocus />}
      </Field>
      <Button size="lg" loading={busy} disabled={recovery ? code.trim().length < 8 : code.length !== 6}>Verify and sign in</Button>
      {byEmail ? (
        <p className="text-sm text-muted">
          Didn’t get it?{' '}
          {wait > 0
            ? <span>You can ask for a new code in <strong className="tabular-nums text-ink">{wait}s</strong>.</span>
            : <button type="button" className="link" disabled={resending} onClick={resend}>{resending ? 'Sending…' : 'Send a new code'}</button>}
        </p>
      ) : (
        <button type="button" className="link text-sm justify-self-start" onClick={() => { setRecovery(!recovery); setCode(''); errors.clear(); }}>
          {recovery ? 'Use the code from my app instead' : 'Lost your phone? Use a recovery code'}
        </button>
      )}
    </form>
  );
}

/** Shows new recovery codes once, with copy and download. `onDone` runs after the person confirms they saved them. */
export function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  const text = `IBazzzar recovery codes — each works once\n\n${codes.join('\n')}\n`;
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: 'ibazzzar-recovery-codes.txt' });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="grid gap-3">
      <Alert tone="warning" title="Save your recovery codes now">If you lose your phone, these are the only way into your account. They won’t be shown again.</Alert>
      <ol className="grid grid-cols-2 gap-2 rounded-xl border border-line bg-cream/60 p-4 font-mono text-[15px] tabular-nums">
        {codes.map((c) => <li key={c} className="text-center">{c}</li>)}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => navigator.clipboard?.writeText(text).then(() => toast.success('Copied'))}><Copy size={15} />Copy</Button>
        <Button type="button" size="sm" variant="outline" onClick={download}><Download size={15} />Download</Button>
      </div>
      <Checkbox checked={saved} onChange={(e) => setSaved(e.target.checked)} label="I have saved these codes somewhere safe" />
      <Button className="justify-self-start" disabled={!saved} onClick={onDone}>Done</Button>
    </div>
  );
}

/** Setting it up: scan the QR code (or type the key), confirm a code, then save the recovery codes. */
export function TwoStepSetup({ onEnabled }: { onEnabled: () => void }) {
  const [setup, setSetup] = useState<{ secret: string; qrSvg: string } | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors();
  const start = async () => {
    setBusy(true); errors.clear();
    try { setSetup(await post<{ secret: string; qrSvg: string }>('/auth/two-step/setup')); } catch (e) { errors.set(e); } finally { setBusy(false); }
  };
  const confirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); errors.clear();
    try { setCodes((await post<{ recoveryCodes: string[] }>('/auth/two-step/enable', { code })).recoveryCodes); } catch (err) { errors.set(err); setCode(''); } finally { setBusy(false); }
  };
  if (codes) return <RecoveryCodes codes={codes} onDone={onEnabled} />;
  if (!setup) {
    return (
      <div className="grid gap-3">
        {errors.message && <Alert>{errors.message}</Alert>}
        <p className="text-sm text-muted">You’ll need an authenticator app on your phone, such as Google Authenticator, Microsoft Authenticator or Authy.</p>
        <Button className="justify-self-start" loading={busy} onClick={start}><ShieldCheck size={16} />Set up two-step sign-in</Button>
      </div>
    );
  }
  return (
    <form onSubmit={confirm} className="grid gap-4" noValidate>
      {errors.message && <Alert>{errors.message}</Alert>}
      <div className="grid gap-4 sm:grid-cols-[180px_1fr] items-start">
        {/* The QR image is drawn by our own API; shown as an image so no markup is inserted into the page. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`data:image/svg+xml;utf8,${encodeURIComponent(setup.qrSvg)}`} alt="QR code for your authenticator app" width={180} height={180} className="rounded-xl border border-line bg-white p-2" />
        <div className="grid gap-2 text-sm">
          <p><strong>1.</strong> In your authenticator app, add an account and scan this QR code.</p>
          <p className="text-muted">Can’t scan? Enter this key instead:</p>
          <code className="select-all break-all rounded-lg bg-cream px-3 py-2 font-mono text-[13px] tracking-wider">{setup.secret.match(/.{1,4}/g)?.join(' ')}</code>
          <p><strong>2.</strong> Enter the 6-digit code the app shows.</p>
        </div>
      </div>
      <Field label="Code from your app" error={errors.field('code')}>
        <Input inputMode="numeric" autoComplete="one-time-code" placeholder="123456" className="max-w-[200px] text-center text-xl tracking-[0.4em] tabular-nums" value={code} onChange={(e) => setCode(digitsOnly(e.target.value))} />
      </Field>
      <Button className="justify-self-start" loading={busy} disabled={code.length !== 6}>Turn on two-step sign-in</Button>
    </form>
  );
}

type Status = { enabled: boolean; enabledAt: string | null; required: boolean; emailCodes?: boolean; recoveryCodesLeft: number };

/** Profile & security section: status, set up, new recovery codes, turn off (not for staff, who must keep it). */
export function TwoStepSection() {
  const { data, refetch } = useQuery({ queryKey: ['two-step'], queryFn: () => api<Status>('/auth/two-step') });
  const [mode, setMode] = useState<'idle' | 'setup' | 'renew' | 'off'>('idle');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors();
  if (!data) return null;
  // Staff and the Admin: a code by email at every sign-in, nothing to set up.
  if (data.emailCodes) return (
    <section id="two-step" className="card card-pad grid gap-3 max-w-2xl scroll-mt-32">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg flex items-center gap-2"><KeyRound size={18} />Two-step sign-in</h2>
        <Badge tone="success">On · email code</Badge>
      </div>
      <p className="text-sm text-muted">Your account has staff access, so every sign-in needs your password and a 6-digit code we email to you. There’s nothing to set up.</p>
    </section>
  );
  const reset = () => { setMode('idle'); setCode(''); setPassword(''); setCodes(null); errors.clear(); refetch(); };
  const renew = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); errors.clear();
    try { setCodes((await post<{ recoveryCodes: string[] }>('/auth/two-step/recovery-codes', { code })).recoveryCodes); } catch (err) { errors.set(err); } finally { setBusy(false); }
  };
  const turnOff = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); errors.clear();
    try { await post('/auth/two-step/disable', { password, code }); toast.success('Two-step sign-in is off'); reset(); } catch (err) { errors.set(err); } finally { setBusy(false); }
  };
  return (
    <section id="two-step" className="card card-pad grid gap-4 max-w-2xl scroll-mt-32">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg flex items-center gap-2"><KeyRound size={18} />Two-step sign-in</h2>
        {data.enabled ? <Badge tone="success">On</Badge> : <Badge tone={data.required ? 'danger' : 'neutral'}>{data.required ? 'Required for staff' : 'Off'}</Badge>}
      </div>
      <p className="text-sm text-muted">After your password, you also enter a code from an authenticator app on your phone, so a stolen password alone can’t open your account.{data.required && ' Staff accounts must use it.'}</p>
      {errors.message && mode !== 'setup' && <Alert>{errors.message}</Alert>}
      {!data.enabled && (mode === 'setup' ? <TwoStepSetup onEnabled={() => { toast.success('Two-step sign-in is on'); reset(); }} /> : <Button className="justify-self-start" onClick={() => setMode('setup')}><ShieldCheck size={16} />Turn on</Button>)}
      {data.enabled && mode === 'idle' && (
        <>
          <p className="text-sm">On since {formatDate(data.enabledAt)} · <strong>{data.recoveryCodesLeft}</strong> recovery code{data.recoveryCodesLeft === 1 ? '' : 's'} left</p>
          {data.recoveryCodesLeft <= 3 && <Alert tone="warning">You’re running low on recovery codes. Make new ones.</Alert>}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => setMode('renew')}>New recovery codes</Button>
            {!data.required && <Button size="sm" variant="ghost" onClick={() => setMode('off')}>Turn off</Button>}
          </div>
        </>
      )}
      {mode === 'renew' && (codes ? <RecoveryCodes codes={codes} onDone={reset} /> : (
        <form onSubmit={renew} className="flex flex-wrap items-end gap-2">
          <Field label="Code from your app" error={errors.field('code')}><Input inputMode="numeric" autoComplete="one-time-code" className="max-w-[160px] text-center tracking-[0.3em]" value={code} onChange={(e) => setCode(digitsOnly(e.target.value))} /></Field>
          <Button loading={busy} disabled={code.length !== 6}>Make new codes</Button><Button type="button" variant="ghost" onClick={reset}>Cancel</Button>
        </form>
      ))}
      {mode === 'off' && (
        <form onSubmit={turnOff} className="grid gap-3 sm:grid-cols-[1fr_160px] items-end">
          <Field label="Password" error={errors.field('password')}><Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          <Field label="Code from your app" error={errors.field('code')}><Input inputMode="numeric" autoComplete="one-time-code" className="text-center tracking-[0.3em]" value={code} onChange={(e) => setCode(digitsOnly(e.target.value))} /></Field>
          <div className="flex gap-2 sm:col-span-2"><Button variant="outline" loading={busy} disabled={!password || code.length !== 6}>Turn off two-step sign-in</Button><Button type="button" variant="ghost" onClick={reset}>Cancel</Button></div>
        </form>
      )}
    </section>
  );
}
