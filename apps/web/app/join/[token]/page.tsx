'use client';
// The page an invitation email links to (/join/<token>). Someone new creates their account here and joins in one step;
// someone with an account signs in and joins; a different signed-in account is asked to sign out first.
import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Clock3, LogIn, LogOut, MailCheck, ShieldCheck, XCircle } from 'lucide-react';
import { api, post, ApiError } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { AuthShell } from '@/components/auth-shell';
import { Alert, Badge, Button, Checkbox, ConfirmButton, Field, Input, Spinner, useFormErrors } from '@/components/ui';

type Invitation = {
  state: 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'REVOKED' | 'EXPIRED';
  kind: 'store' | 'business'; team: string; role: string; can: string[]; invitedBy: string; email: string; expiresAt: string;
  hasAccount: boolean; signedInAs: { email: string; matches: boolean } | null; alreadyMember: boolean;
};

const hubOf = (kind: Invitation['kind']) => (kind === 'store' ? '/seller' : '/business');

function Ended({ title, body, action }: { title: string; body: string; action?: React.ReactNode }) {
  return (
    <AuthShell title={title}>
      <div className="grid gap-4"><p className="text-[15px] text-muted">{body}</p>{action ?? <Link href="/" className="btn btn-outline justify-self-start">Go to IBazzzar</Link>}</div>
    </AuthShell>
  );
}

/** Someone new: their details (the email is fixed), then the account is created and they join at once. */
function NewAccountForm({ token, inv, onJoined }: { token: string; inv: Invitation; onJoined: () => void }) {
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
      await post(`/invitations/${token}/join`, body);
      onJoined();
    } catch (err) { errors.set(err); setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="grid gap-4" noValidate>
      <h2 className="text-lg">Create your account to join</h2>
      {errors.message && <Alert>{errors.message}</Alert>}
      <Field label="Email" hint="The invitation was sent here, so there’s nothing to confirm."><Input value={inv.email} readOnly disabled /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Full name" required error={errors.field('name')}><Input autoComplete="name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Mobile number" required error={errors.field('phone')}><Input inputMode="numeric" autoComplete="tel-national" maxLength={10} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value.replace(/\D/g, '') })} /></Field>
        <Field label="Password" required error={errors.field('password')} hint="At least 12 characters. A short phrase works well."><Input type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
        <Field label="Confirm password" required error={f.confirm && f.confirm !== f.password ? 'The passwords don’t match' : undefined}><Input type="password" autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></Field>
      </div>
      <Checkbox checked={f.acceptTerms} onChange={(e) => setF({ ...f, acceptTerms: e.target.checked })} error={errors.field('acceptTerms')} label={<>I accept the <Link href="/pages/terms" className="link" target="_blank">Terms of Use</Link> and <Link href="/pages/privacy" className="link" target="_blank">Privacy Policy</Link>.</>} />
      <Checkbox checked={f.marketingOptIn} onChange={(e) => setF({ ...f, marketingOptIn: e.target.checked })} label="Send me offers and new arrivals by email (optional)" />
      <Button size="lg" loading={busy}>Create account and join {inv.team}</Button>
    </form>
  );
}

export default function JoinPage() {
  const { token } = useParams<{ token: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [declined, setDeclined] = useState(false);
  const errors = useFormErrors();
  const query = useQuery({ queryKey: ['invitation', token], queryFn: () => api<{ invitation: Invitation }>(`/invitations/${token}`), retry: false });

  if (query.isLoading) return <Spinner />;
  if (query.error) {
    const notFound = query.error instanceof ApiError && query.error.status === 404;
    return <Ended title={notFound ? 'This link doesn’t work' : 'We couldn’t open this invitation'} body={notFound ? 'The invitation link isn’t valid. It may have been replaced by a newer email, used already, or withdrawn. Ask the person who invited you to send it again.' : query.error.message} />;
  }
  const inv = query.data!.invitation;
  const hub = hubOf(inv.kind);
  const joined = async () => { await qc.invalidateQueries(); router.push(hub); router.refresh(); };

  if (declined) return <Ended title="Invitation declined" body={`We let ${inv.invitedBy} know. Nothing else changes.`} />;
  if (inv.state === 'ACCEPTED') return <Ended title="Already used" body={`This invitation has already been used to join ${inv.team}.`} action={inv.signedInAs?.matches ? <Link href={hub} className="btn btn-primary justify-self-start">Open {inv.team}</Link> : <Link href={`/login?next=${encodeURIComponent(hub)}`} className="btn btn-primary justify-self-start">Sign in</Link>} />;
  if (inv.state === 'EXPIRED') return <Ended title="This invitation has expired" body={`Invitations work for 7 days. Ask ${inv.invitedBy} to send it again from their team page.`} />;
  if (inv.state !== 'PENDING') return <Ended title="This invitation was withdrawn" body={`It was withdrawn or turned down. Ask ${inv.invitedBy} if you still need to join ${inv.team}.`} />;

  const accept = async () => {
    setBusy(true); errors.clear();
    try { await post(`/invitations/${token}/accept`); await joined(); } catch (e) { errors.set(e); setBusy(false); }
  };
  const signOut = async () => { await post('/auth/logout'); qc.clear(); await query.refetch(); };
  const loginHref = `/login?next=${encodeURIComponent(`/join/${token}`)}`;

  return (
    <AuthShell wide title={`Join ${inv.team}`} subtitle={<>{inv.invitedBy} invited you to their {inv.kind === 'store' ? 'store team' : 'business account'} on IBazzzar.</>}>
      <div className="grid gap-6">
        <section className="rounded-2xl border border-line bg-cream/60 p-4 grid gap-3">
          <p className="flex flex-wrap items-center gap-2 text-[15px]">Your role <Badge tone="gold">{inv.role}</Badge></p>
          {inv.can.length > 0 && (
            <div>
              <p className="text-sm font-semibold mb-1.5">As {inv.role} you can:</p>
              <ul className="grid gap-1 text-sm">{inv.can.map((c) => <li key={c} className="flex gap-2"><CheckCircle2 size={16} className="text-forest shrink-0 mt-0.5" />{c}</li>)}</ul>
            </div>
          )}
          <p className="text-xs text-muted flex flex-wrap gap-x-4 gap-y-1"><span className="flex items-center gap-1"><MailCheck size={14} />For {inv.email}</span><span className="flex items-center gap-1"><Clock3 size={14} />Works until {formatDate(inv.expiresAt)}</span></p>
        </section>

        {errors.message && <Alert>{errors.message}</Alert>}

        {inv.alreadyMember ? (
          <div className="grid gap-3"><Alert tone="success">You’re already on this team.</Alert><Link href={hub} className="btn btn-primary justify-self-start">Open {inv.team}</Link></div>
        ) : inv.signedInAs?.matches ? (
          <div className="flex flex-wrap gap-3">
            <Button size="lg" loading={busy} onClick={accept}>Join {inv.team}</Button>
          </div>
        ) : inv.signedInAs ? (
          <div className="grid gap-3">
            <Alert tone="warning" title="You’re signed in to a different account">You’re signed in as <strong>{inv.signedInAs.email}</strong>, but this invitation is for <strong>{inv.email}</strong>. Sign out, then join with the right account.</Alert>
            <Button variant="outline" className="justify-self-start" onClick={signOut}><LogOut size={16} />Sign out</Button>
          </div>
        ) : inv.hasAccount ? (
          <div className="grid gap-3">
            <p className="text-[15px]"><strong>{inv.email}</strong> already has an IBazzzar account. Sign in to join.</p>
            <Link href={loginHref} className="btn btn-primary btn-lg justify-self-start"><LogIn size={16} />Sign in to join</Link>
          </div>
        ) : (
          <NewAccountForm token={token} inv={inv} onJoined={joined} />
        )}

        {!inv.alreadyMember && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
            <p className="text-sm text-muted flex items-center gap-1.5"><ShieldCheck size={15} className="text-forest" />You can leave the team any time. Your own account stays yours.</p>
            <ConfirmButton variant="ghost" title={`Turn down the invitation to ${inv.team}?`} body={`${inv.invitedBy} will be told.`} confirmLabel="Decline"
              onConfirm={async () => { await post(`/invitations/${token}/decline`); setDeclined(true); }}><XCircle size={15} />Not for me</ConfirmButton>
          </div>
        )}
      </div>
    </AuthShell>
  );
}
