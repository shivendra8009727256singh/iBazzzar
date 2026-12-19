'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { UserPlus, Layers, Pencil, LogOut, Pause, Play } from 'lucide-react';
import { HandOver } from '@/components/ownership';
import { TeamActivity } from '@/components/team-activity';
import { EditLimits, LimitFields, limitText, NO_LIMITS, toLimits, type Limits, type LimitText } from '@/components/spend-limits';
import { PendingInvites, type PendingInvite } from '@/components/team-invitations';
import { api, post, patch, del } from '@/lib/api';
import { formatDate, formatMoney, lastActive, rupeesToPaise } from '@/lib/format';
import { useSession } from '@/components/providers';
import { Alert, Badge, Button, ConfirmButton, Field, Input, PageHeader, Select, Spinner, Tabs, useFormErrors } from '@/components/ui';

type Overview = { role: string; permissions: string[]; organization: { approvalThresholdPaise: number }; members: ({ id: string; name: string; email: string; role: string; since: string; departmentId: string | null; lastActiveAt: string | null; pausedAt: string | null } & Limits)[] };
type Dept = { id: string; name: string; monthlyBudgetPaise: number; members: number; spentThisMonthPaise: number };
const ROLE_HELP: Record<string, string> = {
  OWNER: 'Everything; can approve anything', ADMIN: 'Buys, approves and manages the team', APPROVER: 'Buys and approves others’ purchase orders', BUYER: 'Requests quotes and places orders', FINANCE: 'Sees orders, dues and spending; can’t buy',
};
const ROLE_NAME: Record<string, string> = { OWNER: 'Owner', ADMIN: 'Admin', APPROVER: 'Approver', BUYER: 'Buyer', FINANCE: 'Finance' };
/** The roles a person may give: only the owner can make an Admin. */
const rolesFor = (owner: boolean) => ['BUYER', 'APPROVER', 'FINANCE', ...(owner ? ['ADMIN'] : [])];

function Departments({ owner, onChange }: { owner: boolean; onChange: () => void }) {
  const { data, refetch } = useQuery({ queryKey: ['business-departments'], queryFn: () => api<{ departments: Dept[] }>('/business/departments') });
  const [form, setForm] = useState({ name: '', budget: '' });
  const [edit, setEdit] = useState<{ id: string; name: string; budget: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors();
  const add = async () => {
    setBusy(true); errors.clear();
    try { await post('/business/departments', { name: form.name, monthlyBudgetPaise: rupeesToPaise(form.budget || '0') }); toast.success('Department added'); setForm({ name: '', budget: '' }); refetch(); onChange(); } catch (e) { errors.set(e); } finally { setBusy(false); }
  };
  const save = async () => {
    if (!edit) return;
    try { await patch(`/business/departments/${edit.id}`, { name: edit.name, monthlyBudgetPaise: rupeesToPaise(edit.budget || '0') }); toast.success('Saved'); setEdit(null); refetch(); } catch (e) { toast.error((e as Error).message); }
  };
  return (
    <section id="departments" className="card scroll-mt-28">
      <header className="flex flex-wrap items-center justify-between gap-2 p-5 border-b border-line">
        <div><h2 className="text-lg flex items-center gap-2"><Layers size={18} />Departments & budgets</h2><p className="text-sm text-muted">Orders are booked to the buyer’s department. A monthly budget warns before an order goes over it.</p></div>
      </header>
      {data?.departments.length ? (
        <ul className="divide-y divide-line">
          {data.departments.map((d) => (
            <li key={d.id} className="p-4 flex flex-wrap items-center gap-3">
              {edit?.id === d.id ? (
                <div className="flex flex-wrap items-end gap-2 flex-1">
                  <Field label="Name"><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
                  <Field label="Monthly budget (₹, 0 = none)"><Input inputMode="numeric" value={edit.budget} onChange={(e) => setEdit({ ...edit, budget: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
                  <Button size="sm" onClick={save}>Save</Button><Button size="sm" variant="ghost" onClick={() => setEdit(null)}>Cancel</Button>
                </div>
              ) : (
                <>
                  <div className="flex-1 min-w-[180px]">
                    <p className="font-semibold">{d.name}</p>
                    <p className="text-xs text-muted">{d.members} member{d.members === 1 ? '' : 's'} · spent {formatMoney(d.spentThisMonthPaise)} this month{d.monthlyBudgetPaise ? ` of ${formatMoney(d.monthlyBudgetPaise)}` : ''}</p>
                    {d.monthlyBudgetPaise > 0 && <span className="mt-1.5 block h-1.5 max-w-xs rounded-full bg-line/60 overflow-hidden"><span className={d.spentThisMonthPaise > d.monthlyBudgetPaise ? 'block h-full bg-danger' : 'block h-full bg-forest'} style={{ width: `${Math.min(100, (d.spentThisMonthPaise / d.monthlyBudgetPaise) * 100)}%` }} /></span>}
                  </div>
                  {owner && <div className="flex gap-1">
                    <Button size="sm" variant="ghost" onClick={() => setEdit({ id: d.id, name: d.name, budget: d.monthlyBudgetPaise ? String(d.monthlyBudgetPaise / 100) : '' })}><Pencil size={14} />Edit</Button>
                    <ConfirmButton variant="ghost" danger title={`Remove ${d.name}?`} body="Members and past orders stay; they just won’t have a department." confirmLabel="Remove" onConfirm={async () => { await del(`/business/departments/${d.id}`); refetch(); onChange(); }}>Remove</ConfirmButton>
                  </div>}
                </>
              )}
            </li>
          ))}
        </ul>
      ) : <p className="p-5 text-sm text-muted">No departments yet.</p>}
      {owner && (
        <div className="p-5 border-t border-line grid gap-3">
          {errors.message && <Alert>{errors.message}</Alert>}
          <div className="grid gap-3 sm:grid-cols-[1fr_200px_auto] items-end">
            <Field label="New department" error={errors.field('name')}><Input placeholder="e.g. Facilities" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
            <Field label="Monthly budget (₹, optional)" error={errors.field('monthlyBudgetPaise')}><Input inputMode="numeric" value={form.budget} onChange={(e) => setForm({ ...form, budget: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
            <Button loading={busy} onClick={add} disabled={form.name.trim().length < 2}>Add</Button>
          </div>
        </div>
      )}
    </section>
  );
}

export default function TeamPage() {
  const { user } = useSession();
  const { data, refetch } = useQuery({ queryKey: ['business-overview'], queryFn: () => api<Overview>('/business/overview') });
  const { data: depts, refetch: refetchDepts } = useQuery({ queryKey: ['business-departments'], queryFn: () => api<{ departments: Dept[] }>('/business/departments') });
  const isOwner = data?.role === 'OWNER';
  const manages = !!data?.permissions.includes('team.manage');
  const { data: pending, refetch: refetchInvites } = useQuery({ queryKey: ['business-invitations'], queryFn: () => api<{ invitations: PendingInvite[] }>('/business/invitations'), enabled: manages });
  const [invite, setInvite] = useState({ email: '', role: 'BUYER' });
  const [inviteLimits, setInviteLimits] = useState<LimitText>(NO_LIMITS);
  const [limit, setLimit] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [tab, setTab] = useState<'team' | 'activity'>('team');
  const errors = useFormErrors();
  const router = useRouter();
  const qc = useQueryClient();
  if (!data) return <Spinner />;
  const owner = isOwner;
  const add = async () => {
    setBusy('add'); errors.clear();
    try { await post('/business/members', { ...invite, ...(invite.role === 'FINANCE' ? {} : toLimits(inviteLimits)) }); toast.success(`Invitation sent to ${invite.email}`); setInvite({ email: '', role: 'BUYER' }); setInviteLimits(NO_LIMITS); refetchInvites(); } catch (e) { errors.set(e); } finally { setBusy(null); }
  };
  const leave = async () => {
    await post('/business/leave');
    toast.success('You left this business account');
    await qc.invalidateQueries();
    router.push('/account');
  };
  const saveLimit = async () => {
    setBusy('limit');
    try { await patch('/business/settings', { approvalThresholdPaise: rupeesToPaise(limit ?? '0') }); toast.success('Approval limit saved'); refetch(); setLimit(null); } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  };
  return (
    <>
      <PageHeader title="Team & settings" description="Roles control who can request, approve and order." />
      {owner && <Tabs value={tab} onChange={setTab} items={[{ value: 'team', label: 'Team & settings' }, { value: 'activity', label: 'Activity log' }]} />}
      {owner && tab === 'activity' ? <TeamActivity area="business" /> : <div className="grid gap-5">
        <section className="card">
          <div className="table-wrap border-0"><table className="table"><thead><tr><th>Member</th><th>Role</th><th>Department</th><th>Since</th>{manages && <th />}</tr></thead>
            <tbody>{data.members.map((m) => {
              // An Admin looks after everyone except the owner and other Admins.
              const mine = manages && m.role !== 'OWNER' && (owner || m.role !== 'ADMIN') && m.id !== user?.id;
              return (
              <tr key={m.id}>
                <td>
                  <p className="font-semibold">{m.name}{m.id === user?.id && <Badge tone="neutral" className="ml-2">You</Badge>}{m.pausedAt && <Badge tone="warning" className="ml-2">Paused</Badge>}</p>
                  <p className="text-xs text-muted">{m.email}</p>
                  {manages && m.role !== 'OWNER' && <p className="text-xs text-muted">{m.lastActiveAt ? lastActive(m.lastActiveAt) : 'Hasn’t opened the account yet'}</p>}
                </td>
                <td>
                  {mine ? (
                    <select aria-label={`Role for ${m.name}`} className="input min-h-[36px] py-1 w-auto" value={m.role}
                      onChange={async (e) => { try { await patch(`/business/members/${m.id}`, { role: e.target.value }); toast.success(`${m.name}’s role changed`); } catch (err) { toast.error((err as Error).message); } refetch(); }}>
                      {rolesFor(owner).map((r) => <option key={r} value={r}>{ROLE_NAME[r]}</option>)}
                    </select>
                  ) : <Badge tone={m.role === 'OWNER' ? 'gold' : 'default'}>{ROLE_NAME[m.role]}</Badge>}
                  <p className="text-xs text-muted mt-1">{ROLE_HELP[m.role]}</p>
                  {m.role !== 'OWNER' && m.role !== 'FINANCE' && m.orderLimitPaise !== undefined && <p className="text-xs mt-1">{limitText(m)}{mine && <> · <EditLimits member={m} onSaved={refetch} /></>}</p>}
                </td>
                <td>{(mine || (manages && m.id === user?.id) || (owner && m.role === 'OWNER')) && depts?.departments.length ? (
                  <select aria-label={`Department for ${m.name}`} className="input min-h-[36px] py-1 w-auto" value={m.departmentId ?? ''} onChange={async (e) => { await patch(`/business/members/${m.id}/department`, { departmentId: e.target.value || null }); refetch(); refetchDepts(); }}>
                    <option value="">—</option>{depts.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                ) : <span className="text-sm">{depts?.departments.find((d) => d.id === m.departmentId)?.name ?? '—'}</span>}</td>
                <td>{formatDate(m.since)}</td>
                {manages && <td>{mine && (
                  <span className="flex flex-wrap gap-1 justify-end">
                    {m.pausedAt
                      ? <ConfirmButton variant="ghost" title={`Resume ${m.name}?`} body="They can open this business account again with their role." confirmLabel="Resume" onConfirm={async () => { await post(`/business/members/${m.id}/resume`); toast.success(`${m.name} can work in the account again`); refetch(); }}><Play size={14} />Resume</ConfirmButton>
                      : <ConfirmButton variant="ghost" title={`Pause ${m.name}?`} body="They can’t open this business account, ask for quotes or order until you resume them. Their role stays, and they’ll be told." confirmLabel="Pause" onConfirm={async () => { await post(`/business/members/${m.id}/pause`); toast.success(`${m.name} is paused`); refetch(); }}><Pause size={14} />Pause</ConfirmButton>}
                    <ConfirmButton variant="ghost" danger title={`Remove ${m.name}?`} body="They lose access at once and are told. Their own IBazzzar account stays." confirmLabel="Remove" onConfirm={async () => { await del(`/business/members/${m.id}`); refetch(); }}>Remove</ConfirmButton>
                  </span>
                )}</td>}
              </tr>
              );
            })}</tbody></table></div>
        </section>
        <Departments owner={manages} onChange={() => { refetch(); refetchDepts(); }} />
        {manages && (
          <section className="card card-pad grid gap-4 max-w-2xl">
            <h2 className="text-lg flex items-center gap-2"><UserPlus size={18} />Invite a colleague</h2>
            {errors.message && <Alert>{errors.message}</Alert>}
            <p className="text-sm text-muted">We email them a join link that works for 7 days. They join only when they open it and say yes: someone new creates their account from the link in one step; someone with an account signs in.</p>
            <div className="grid gap-3 sm:grid-cols-[1fr_200px] items-end">
              <Field label="Their email" error={errors.field('email')}><Input type="email" value={invite.email} onChange={(e) => setInvite({ ...invite, email: e.target.value })} /></Field>
              <Field label="Role"><Select value={invite.role} onChange={(e) => setInvite({ ...invite, role: e.target.value })}>{rolesFor(owner).map((r) => <option key={r} value={r}>{ROLE_NAME[r]}</option>)}</Select></Field>
            </div>
            <p className="hint -mt-1">{ROLE_NAME[invite.role]}: {ROLE_HELP[invite.role].charAt(0).toLowerCase() + ROLE_HELP[invite.role].slice(1)}.</p>
            {invite.role !== 'FINANCE' && <LimitFields value={inviteLimits} onChange={setInviteLimits} />}
            <Button className="justify-self-start" loading={busy === 'add'} onClick={add} disabled={!invite.email.includes('@')}>Send invitation</Button>
            <PendingInvites invites={pending?.invitations} revokePath={(id) => `/business/invitations/${id}`} resendPath={(id) => `/business/invitations/${id}/resend`} onChange={refetchInvites} />
          </section>
        )}
        {!owner && (
          <section className="card card-pad flex flex-wrap items-center justify-between gap-3 max-w-2xl">
            <div><h2 className="text-lg">Leave this business account</h2><p className="text-sm text-muted">You’ll lose access to its requests, purchase orders and orders. The owner can invite you again.</p></div>
            <ConfirmButton variant="outline" danger title="Leave this business account?" body="You’ll stop seeing its requests, purchase orders and orders." confirmLabel="Leave" onConfirm={leave}><LogOut size={15} />Leave</ConfirmButton>
          </section>
        )}
        <section className="card card-pad grid gap-3 max-w-2xl">
          <h2 className="text-lg">Purchase-order approval limit</h2>
          <p className="text-sm text-muted">POs up to this amount are approved automatically, unless they’re above the buyer’s own limit. Set ₹0 to require an approver for every PO. Currently: <strong>{data.organization.approvalThresholdPaise ? formatMoney(data.organization.approvalThresholdPaise) : '₹0 — every PO needs approval'}</strong>.</p>
          {owner && <div className="flex gap-2 items-end"><Field label="Limit (₹)"><Input inputMode="numeric" value={limit ?? String(data.organization.approvalThresholdPaise / 100)} onChange={(e) => setLimit(e.target.value.replace(/[^\d.]/g, ''))} /></Field><Button loading={busy === 'limit'} onClick={saveLimit}>Save</Button></div>}
        </section>
        {owner && <HandOver area="business" people={data.members.filter((m) => m.role !== 'OWNER' && !m.pausedAt)} />}
      </div>}
    </>
  );
}
