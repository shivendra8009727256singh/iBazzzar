'use client';
// Handing a store or business account to a new owner: the owner's side (team pages) and the side of the person it is
// offered to (My account).
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Crown } from 'lucide-react';
import { api, del, post } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { Alert, Button, ConfirmButton, Field, Input, Modal, Select, useFormErrors } from '@/components/ui';

type Transfer = { id: string; status: 'CODE_SENT' | 'WAITING'; expiresAt: string; to: { name: string; email: string } };
type Person = { id: string; name: string; email: string };

/** For the owner: choose the new owner, confirm with password and emailed code, then wait for their answer. */
export function HandOver({ area, people }: { area: 'seller' | 'business'; people: Person[] }) {
  const query = useQuery({ queryKey: [`${area}-ownership`], queryFn: () => api<{ transfer: Transfer | null }>(`/${area}/ownership`) });
  const [open, setOpen] = useState(false);
  const [userId, setUserId] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors();
  const t = query.data?.transfer;
  const store = area === 'seller';
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); errors.clear(); try { await fn(); await query.refetch(); } catch (e) { errors.set(e); } finally { setBusy(false); } };
  const start = () => run(async () => { await post(`/${area}/ownership`, { userId, password }); setPassword(''); setCode(''); });
  const confirm = () => run(async () => { await post(`/${area}/ownership/${t!.id}/confirm`, { code }); setOpen(false); setCode(''); toast.success(`${t!.to.name} has been asked to accept`); });
  const cancel = async () => { await del(`/${area}/ownership/${t!.id}`); setOpen(false); await query.refetch(); toast.success('Handover cancelled'); };
  if (!query.data) return null;
  return (
    <section className="card card-pad grid gap-3 max-w-2xl" aria-label="Hand over ownership">
      <h2 className="text-lg flex items-center gap-2"><Crown size={18} />Hand over ownership</h2>
      {t?.status === 'WAITING' ? (
        <>
          <Alert tone="info" title={`Waiting for ${t.to.name} to accept`}>{t.to.email} can accept until {formatDateTime(t.expiresAt)}. You are the owner until then.</Alert>
          <ConfirmButton variant="outline" title="Cancel the handover?" body="You stay the owner." confirmLabel="Cancel handover" onConfirm={cancel}>Cancel handover</ConfirmButton>
        </>
      ) : (
        <>
          <p className="text-sm text-muted">Make someone on your team the owner. You’ll become {store ? 'a Manager of the store' : 'an Admin of the account'}, and only they can undo it.{store && ' Payouts stop for 48 hours and the bank account has to be verified again.'}</p>
          {people.length ? <Button variant="outline" className="justify-self-start" onClick={() => { errors.clear(); setOpen(true); }}>{t ? 'Enter the code' : 'Choose a new owner'}</Button>
            : <p className="text-sm">Invite them to the team first.</p>}
        </>
      )}
      <Modal open={open && t?.status !== 'WAITING'} onOpenChange={setOpen} title="Hand over ownership" description={t ? `We emailed you a 6-digit code to make ${t.to.name} the owner.` : 'They have to accept before anything changes.'}>
        <form className="grid gap-4" noValidate onSubmit={(e) => { e.preventDefault(); if (t) confirm(); else start(); }}>
          {errors.message && <Alert>{errors.message}</Alert>}
          {t ? (
            <>
              <Field label="Code from your email" error={errors.field('code')}><Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></Field>
              <div className="flex flex-wrap gap-2"><Button loading={busy} disabled={code.length !== 6}>Confirm</Button><Button type="button" variant="ghost" onClick={() => run(cancel)}>Start again</Button></div>
            </>
          ) : (
            <>
              <Field label="New owner"><Select value={userId} onChange={(e) => setUserId(e.target.value)}><option value="">Choose…</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.email})</option>)}</Select></Field>
              <Field label="Your password" error={errors.field('password')}><Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
              <Button loading={busy} disabled={!userId || !password} className="justify-self-start">Email me a code</Button>
            </>
          )}
        </form>
      </Modal>
    </section>
  );
}

type Offer = { id: string; kind: 'store' | 'business'; team: string; from: string; expiresAt: string };

function AcceptOffer({ offer, onDone }: { offer: Offer; onDone: () => Promise<void> }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors();
  const accept = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); errors.clear();
    try { await post(`/account/ownership/${offer.id}/accept`, { password }); toast.success(`You now own ${offer.team}`); await onDone(); router.push(offer.kind === 'store' ? '/seller/settings' : '/business/team'); } catch (err) { errors.set(err); setBusy(false); }
  };
  return (
    <>
      <Button size="sm" onClick={() => { setPassword(''); errors.clear(); setOpen(true); }}>Accept</Button>
      <Modal open={open} onOpenChange={setOpen} title={`Become the owner of ${offer.team}?`} description="Enter your password to accept.">
        <form className="grid gap-4" noValidate onSubmit={accept}>
          {errors.message && <Alert>{errors.message}</Alert>}
          <p className="text-sm text-muted">{offer.kind === 'store' ? 'You’ll be responsible for its orders, team and payouts. Check the payout bank account straight away: it is still the one the previous owner entered. Payouts start again after 48 hours.' : 'You’ll be responsible for its team, purchases and dues.'}</p>
          <Field label="Your password" error={errors.field('password')}><Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          <Button loading={busy} disabled={!password} className="justify-self-start">Become the owner</Button>
        </form>
      </Modal>
    </>
  );
}

/** For the person a store or business account is offered to. Renders nothing when there is none. */
export function OwnershipOffers() {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['ownership-offers'], queryFn: () => api<{ offers: Offer[] }>('/account/ownership') });
  if (!query.data?.offers.length) return null;
  return (
    <section aria-label="Ownership offers" className="rounded-3xl bg-white border border-gold/50 shadow-card p-4 md:p-6 grid gap-3">
      <h2 className="text-xl flex items-center gap-2"><Crown size={20} className="text-gold-ink" />Become an owner</h2>
      {query.data.offers.map((o) => (
        <div key={o.id} className="flex flex-wrap items-center gap-3 rounded-2xl border border-line p-3 md:p-4">
          <p className="flex-1 min-w-[200px]"><strong>{o.from}</strong> wants to make you the owner of <strong>{o.team}</strong>.<span className="block text-xs text-muted mt-0.5">Answer by {formatDateTime(o.expiresAt)}</span></p>
          <div className="flex gap-2">
            <AcceptOffer offer={o} onDone={() => qc.invalidateQueries()} />
            <ConfirmButton variant="ghost" title="Decline?" body={`${o.from} stays the owner and will be told.`} confirmLabel="Decline" onConfirm={async () => { await post(`/account/ownership/${o.id}/decline`); await query.refetch(); }}>Decline</ConfirmButton>
          </div>
        </div>
      ))}
    </section>
  );
}

/** For the owner, in a member's details: make them a co-owner (with the password), or end it. */
export function CoOwnerControl({ member, onChanged }: { member: { id: string; name: string; coOwner: boolean; roleName: string | null }; onChanged: () => void }) {
  const [asking, setAsking] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors();
  if (member.coOwner) {
    return <ConfirmButton variant="outline" title={`End ${member.name}’s place as co-owner?`} body="They go back to the role they had before." confirmLabel="End it" onConfirm={async () => { await del(`/seller/staff/${member.id}/co-owner`); toast.success(`${member.name} is no longer a co-owner`); onChanged(); }}>End co-owner</ConfirmButton>;
  }
  if (!asking) return <Button variant="outline" size="sm" className="justify-self-start" onClick={() => setAsking(true)}><Crown size={15} />Make co-owner</Button>;
  const make = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); errors.clear();
    try { await post(`/seller/staff/${member.id}/co-owner`, { password }); toast.success(`${member.name} is now a co-owner`); onChanged(); } catch (err) { errors.set(err); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={make} noValidate className="rounded-xl border border-line p-4 grid gap-3">
      <p className="text-sm">A co-owner runs the whole store and its team, and sees its money. They can’t change the bank account, hand the store over, or act on you or another co-owner.</p>
      {errors.message && <Alert>{errors.message}</Alert>}
      <Field label="Your password" error={errors.field('password')}><Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
      <div className="flex gap-2"><Button size="sm" loading={busy} disabled={!password}>Make co-owner</Button><Button size="sm" type="button" variant="ghost" onClick={() => setAsking(false)}>Cancel</Button></div>
    </form>
  );
}
