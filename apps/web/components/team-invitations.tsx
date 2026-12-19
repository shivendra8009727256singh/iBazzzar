'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Building2, MailPlus, PauseCircle, Store, Clock3 } from 'lucide-react';
import { api, post, del } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { Alert, Badge, Button, ConfirmButton } from './ui';
import type { PausedTeam } from '@/lib/types';

/** Teams whose owner has paused this person: they keep their place, but can't open the team until resumed. */
export function PausedTeams({ teams }: { teams?: PausedTeam[] }) {
  if (!teams?.length) return null;
  return (
    <Alert tone="warning" title={teams.length === 1 ? 'Your team access is paused' : 'Some of your team access is paused'}>
      <span className="grid gap-1">
        {teams.map((t) => <span key={`${t.kind}:${t.id}`}><PauseCircle size={15} className="inline mr-1.5 -mt-0.5" />The owner of <strong>{t.name}</strong> paused your access on {formatDate(t.since)}.</span>)}
        <span>Your own account works as usual. Ask the owner when you need access again.</span>
      </span>
    </Alert>
  );
}

type MyInvitation = { id: string; kind: 'business' | 'store'; team: string; role: string; invitedBy: string; expiresAt: string };
export type PendingInvite = { id: string; email: string; role: string; sentAt: string; expiresAt: string; sends?: number };

const ROLE_TEXT: Record<string, string> = { BUYER: 'buyer', APPROVER: 'approver', FINANCE: 'finance', ADMIN: 'admin', STAFF: 'store staff' };

/** Invitations addressed to the signed-in person, with Accept / Decline. Renders nothing when there are none. */
export function MyInvitations() {
  const qc = useQueryClient();
  const { data, refetch } = useQuery({ queryKey: ['my-invitations'], queryFn: () => api<{ invitations: MyInvitation[]; emailConfirmed: boolean }>('/account/invitations') });
  if (!data?.invitations.length) return null;
  const answer = async (inv: MyInvitation, action: 'accept' | 'decline') => {
    try {
      await post(`/account/invitations/${inv.id}/${action}`);
      toast.success(action === 'accept' ? `You joined ${inv.team}` : 'Invitation declined');
      // The answered invitation leaves the list at once; the rest refreshes in the background.
      qc.setQueryData<{ invitations: MyInvitation[]; emailConfirmed: boolean }>(['my-invitations'], (d) => d && { ...d, invitations: d.invitations.filter((i) => i.id !== inv.id) });
      // Joining changes which business and store workspaces this account can open.
      await qc.invalidateQueries();
      refetch();
    } catch (e) { toast.error((e as Error).message); }
  };
  return (
    <section id="invitations" className="rounded-3xl bg-white border border-gold/50 shadow-card p-4 md:p-6 scroll-mt-28">
      <h2 className="text-xl md:text-2xl mb-1 flex items-center gap-2"><MailPlus size={20} className="text-gold-ink" />Team invitations</h2>
      <p className="text-sm text-muted mb-4">You join a team only if you accept. Decline anything you don’t recognise.</p>
      {!data.emailConfirmed && <Alert tone="warning">Confirm your email address first (use the link we sent you), then accept.</Alert>}
      <ul className="grid gap-3 mt-3">
        {data.invitations.map((inv) => {
          const Icon = inv.kind === 'business' ? Building2 : Store;
          return (
            <li key={inv.id} className="flex flex-wrap items-center gap-3 rounded-2xl border border-line p-3 md:p-4">
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-mint text-forest"><Icon size={18} /></span>
              <div className="flex-1 min-w-[200px]">
                <p className="font-semibold">{inv.team}</p>
                <p className="text-sm text-muted">{inv.invitedBy} invited you as <strong>{ROLE_TEXT[inv.role] ?? inv.role.toLowerCase()}</strong> · {inv.kind === 'business' ? 'business account' : 'seller store'}</p>
                <p className="text-xs text-muted flex items-center gap-1 mt-0.5"><Clock3 size={12} />Expires {formatDate(inv.expiresAt)}</p>
              </div>
              <div className="flex gap-2">
                <Button size="sm" disabled={!data.emailConfirmed} onClick={() => answer(inv, 'accept')}>Accept</Button>
                <Button size="sm" variant="ghost" onClick={() => answer(inv, 'decline')}>Decline</Button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** A team owner's invitations that are still waiting, with Send again and Withdraw. */
export function PendingInvites({ invites, revokePath, resendPath, onChange }: { invites: PendingInvite[] | undefined; revokePath: (id: string) => string; resendPath?: (id: string) => string; onChange: () => void }) {
  if (!invites?.length) return null;
  return (
    <div className="grid gap-2">
      <p className="text-sm font-semibold">Waiting for a reply</p>
      <ul className="grid gap-2">
        {invites.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-line px-3 py-2 text-sm">
            <span className="flex-1 min-w-[180px] truncate"><strong>{i.email}</strong> <Badge tone="neutral" className="ml-1">{ROLE_TEXT[i.role] ?? i.role.toLowerCase()}</Badge></span>
            <span className="text-xs text-muted">Sent {formatDate(i.sentAt)} · link works until {formatDate(i.expiresAt)}</span>
            {resendPath && <Button size="sm" variant="ghost" onClick={async () => { try { await post(resendPath(i.id)); toast.success(`A new link was sent to ${i.email}. The old link no longer works.`); onChange(); } catch (e) { toast.error((e as Error).message); } }}>Send again</Button>}
            <ConfirmButton variant="ghost" danger title={`Withdraw the invitation to ${i.email}?`} confirmLabel="Withdraw"
              onConfirm={async () => { await del(revokePath(i.id)); toast.success('Invitation withdrawn'); onChange(); }}>Withdraw</ConfirmButton>
          </li>
        ))}
      </ul>
    </div>
  );
}
