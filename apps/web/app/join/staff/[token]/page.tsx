'use client';
// The page a staff invitation email links to (/join/staff/<token>). Accepting gives the account its staff roles, but never
// opens the console by itself: the person then signs in with their password and the code emailed to them.
import { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Clock3, LogIn, LogOut, MailCheck, ShieldCheck, XCircle } from 'lucide-react';
import { api, post, ApiError } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { AuthShell } from '@/components/auth-shell';
import { JoinAccountForm } from '@/components/join-account-form';
import { Alert, Badge, Button, ConfirmButton, Spinner, useFormErrors } from '@/components/ui';

type Invitation = {
  roles: { id: string; name: string; description: string }[]; can: string[]; invitedBy: string; email: string; expiresAt: string;
  hasAccount: boolean; signedInAs: { email: string; matches: boolean } | null;
};

export default function StaffJoinPage() {
  const { token } = useParams<{ token: string }>();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<'joined' | 'declined' | null>(null);
  const errors = useFormErrors();
  const query = useQuery({ queryKey: ['staff-invitation', token], queryFn: () => api<{ invitation: Invitation }>(`/staff-invitations/${token}`), retry: false, refetchOnWindowFocus: false });

  if (done === 'joined') {
    return (
      <AuthShell title="You’re on the team" subtitle="One last step: sign in.">
        <div className="grid gap-4">
          <p className="text-[15px] text-muted">Sign in with your email and password. We’ll email you a 6-digit code, as at every staff sign-in, and the staff console opens.</p>
          <Link href="/login?portal=staff" className="btn btn-primary btn-lg justify-self-start"><LogIn size={16} />Sign in to the staff console</Link>
        </div>
      </AuthShell>
    );
  }
  if (done === 'declined') return <AuthShell title="Invitation declined"><p className="text-[15px] text-muted">We let the person who invited you know. Nothing else changes.</p></AuthShell>;
  if (query.isLoading) return <Spinner />;
  if (query.error) {
    const e = query.error;
    return (
      <AuthShell title={e instanceof ApiError && e.status === 410 ? 'This invitation has expired' : e instanceof ApiError && e.status === 404 ? 'This link doesn’t work' : 'We couldn’t open this invitation'}>
        <div className="grid gap-4"><p className="text-[15px] text-muted">{e.message}</p><Link href="/login?portal=staff" className="btn btn-outline justify-self-start">Staff sign in</Link></div>
      </AuthShell>
    );
  }
  const inv = query.data!.invitation;
  // Accepting ends every session of the account, so nothing loaded for it may stay.
  const joined = () => { setDone('joined'); qc.setQueryData(['me'], null); };
  const accept = async () => {
    setBusy(true); errors.clear();
    try { await post(`/staff-invitations/${token}/accept`); joined(); } catch (e) { errors.set(e); setBusy(false); }
  };
  const signOut = async () => { await post('/auth/logout'); qc.setQueryData(['me'], null); await query.refetch(); };

  return (
    <AuthShell wide title="Join the IBazzzar team" subtitle={<>{inv.invitedBy} invited you to work at IBazzzar.</>}>
      <div className="grid gap-6">
        <section className="rounded-2xl border border-line bg-cream/60 p-4 grid gap-3">
          <div className="grid gap-2">{inv.roles.map((r) => <p key={r.id} className="text-[15px]"><Badge tone="gold">{r.name}</Badge> <span className="text-sm text-muted">{r.description}</span></p>)}</div>
          {inv.can.length > 0 && (
            <details className="text-sm"><summary className="link cursor-pointer">Everything you’ll be able to do ({inv.can.length})</summary>
              <ul className="grid gap-1 mt-2">{inv.can.map((c) => <li key={c} className="flex gap-2"><CheckCircle2 size={16} className="text-forest shrink-0 mt-0.5" />{c}</li>)}</ul>
            </details>
          )}
          <p className="text-xs text-muted flex flex-wrap gap-x-4 gap-y-1"><span className="flex items-center gap-1"><MailCheck size={14} />For {inv.email}</span><span className="flex items-center gap-1"><Clock3 size={14} />Works until {formatDateTime(inv.expiresAt)}</span></p>
        </section>

        {errors.message && <Alert>{errors.message}</Alert>}

        {inv.signedInAs?.matches ? (
          <div className="grid gap-2">
            <Button size="lg" className="justify-self-start" loading={busy} onClick={accept}>Accept and join</Button>
            <p className="text-sm text-muted">You’ll be signed out everywhere, then sign in again as staff.</p>
          </div>
        ) : inv.signedInAs ? (
          <div className="grid gap-3">
            <Alert tone="warning" title="You’re signed in to a different account">You’re signed in as <strong>{inv.signedInAs.email}</strong>, but this invitation is for <strong>{inv.email}</strong>. Sign out, then accept with the right account.</Alert>
            <Button variant="outline" className="justify-self-start" onClick={signOut}><LogOut size={16} />Sign out</Button>
          </div>
        ) : inv.hasAccount ? (
          <div className="grid gap-3">
            <p className="text-[15px]"><strong>{inv.email}</strong> already has an IBazzzar account. Sign in to accept. If you never set a password (you ordered as a guest), choose “Forgot password” on the sign-in page first.</p>
            <Link href={`/login?next=${encodeURIComponent(`/join/staff/${token}`)}`} className="btn btn-primary btn-lg justify-self-start"><LogIn size={16} />Sign in to accept</Link>
          </div>
        ) : (
          <JoinAccountForm email={inv.email} submitLabel="Create account and join" onSubmit={async (body) => { await post(`/staff-invitations/${token}/join`, body); joined(); }} />
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
          <p className="text-sm text-muted flex items-center gap-1.5"><ShieldCheck size={15} className="text-forest" />Don’t forward this link. It’s only for you.</p>
          <ConfirmButton variant="ghost" title="Turn down this invitation?" body={`${inv.invitedBy} will be told.`} confirmLabel="Decline" onConfirm={async () => { await post(`/staff-invitations/${token}/decline`); setDone('declined'); }}><XCircle size={15} />Not for me</ConfirmButton>
        </div>
      </div>
    </AuthShell>
  );
}
