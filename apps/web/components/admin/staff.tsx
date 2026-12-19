'use client';
// Staff list with roles, and invitations to join the staff. Only the Admin can open it (staff.manage).
import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { UserPlus } from 'lucide-react';
import { api, del, post, put } from '@/lib/api';
import { formatDate, formatDateTime, label, lastActive } from '@/lib/format';
import { Avatar } from '../profile-photo';
import { Alert, Badge, Button, Checkbox, ConfirmButton, Field, Input, Modal, StatusBadge, useFormErrors } from '../ui';
import { Loadable } from './kit';

type Role = { id: string; label: string; description: string };
type StaffMember = { id: string; name: string; email: string; status: string; avatarUrl: string | null; roles: string[]; since: string; lastActiveAt: string | null };
type Invite = { id: string; email: string; roles: string[]; sentAt: string; expiresAt: string; sends: number };
type Data = { staff: StaffMember[]; invitations: Invite[]; roles: Role[] };

function RolePicker({ roles, value, onChange }: { roles: Role[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <fieldset className="grid gap-2"><legend className="label mb-1">Roles</legend>
      {roles.map((r) => <Checkbox key={r.id} label={r.label} hint={r.description} checked={value.includes(r.id)} onChange={(e) => onChange(e.target.checked ? [...value, r.id] : value.filter((x) => x !== r.id))} />)}
    </fieldset>
  );
}

function InviteStaff({ roles, onSent }: { roles: Role[]; onSent: () => void }) {
  const [email, setEmail] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors();
  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); errors.clear();
    try { await post('/admin/staff/invitations', { email, roles: chosen }); toast.success(`Invitation sent to ${email}`); setEmail(''); setChosen([]); onSent(); } catch (err) { errors.set(err); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={send} className="card card-pad grid gap-4 max-w-2xl" noValidate>
      <h2 className="text-lg flex items-center gap-2"><UserPlus size={18} />Invite someone to the staff</h2>
      {errors.message && <Alert>{errors.message}</Alert>}
      <Field label="Their email" error={errors.field('email')}><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" /></Field>
      <RolePicker roles={roles} value={chosen} onChange={setChosen} />
      <p className="hint">They get a link that works for 3 days, only for this email. After accepting, they sign in with their password and an emailed code. Nobody can be made Admin this way.</p>
      <Button loading={busy} disabled={!email.includes('@') || !chosen.length} className="justify-self-start">Send invitation</Button>
    </form>
  );
}

function ChangeRoles({ person, roles, onSaved }: { person: StaffMember; roles: Role[]; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<string[]>(person.roles);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors();
  const save = async () => {
    setBusy(true); errors.clear();
    try { await put(`/admin/users/${person.id}/roles`, { roles: chosen }); toast.success(`${person.name}’s roles changed. They have to sign in again.`); setOpen(false); onSaved(); } catch (e) { errors.set(e); } finally { setBusy(false); }
  };
  return (
    <>
      <Button size="sm" variant="ghost" aria-label={`Change the roles of ${person.name}`} onClick={() => { setChosen(person.roles); errors.clear(); setOpen(true); }}>Change roles</Button>
      <Modal open={open} onOpenChange={setOpen} title={`Roles of ${person.name}`} description="They’re signed out, told about the change, and sign in again with the new roles.">
        <div className="grid gap-4">
          {errors.message && <Alert>{errors.message}</Alert>}
          <RolePicker roles={roles} value={chosen} onChange={setChosen} />
          {!chosen.length && <p className="text-sm text-muted">Choose at least one role. To end their access, use “Remove”.</p>}
          <Button loading={busy} disabled={!chosen.length} onClick={save} className="justify-self-start">Save roles</Button>
        </div>
      </Modal>
    </>
  );
}

export function StaffPeople() {
  const query = useQuery({ queryKey: ['admin', 'staff'], queryFn: () => api<Data>('/admin/staff') });
  const refetch = () => { query.refetch(); };
  return (
    <Loadable query={query}>{(d) => {
      const name = (r: string) => d.roles.find((x) => x.id === r)?.label ?? label(r);
      return (
        <div className="grid gap-6">
          <section className="card" aria-label="Staff">
            <ul className="divide-y divide-line">
              {d.staff.map((s) => {
                const admin = s.roles.includes('ADMIN');
                return (
                  <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-4">
                    <span className="flex items-center gap-3 min-w-0 flex-1 basis-64">
                      <Avatar name={s.name} url={s.avatarUrl} className="size-10 bg-emerald text-gold-light text-xs" />
                      <span className="min-w-0">
                        <Link href={`/admin/customers?open=${s.id}`} className="font-semibold block truncate hover:underline">{s.name}</Link>
                        <span className="block text-xs text-muted truncate">{s.email}</span>
                        <span className="block text-xs text-muted">On the staff since {formatDate(s.since)} · {s.lastActiveAt ? lastActive(s.lastActiveAt) : 'Hasn’t signed in yet'}</span>
                      </span>
                    </span>
                    <span className="flex flex-wrap items-center gap-2">
                      {s.status !== 'ACTIVE' && <StatusBadge status={s.status} />}
                      {s.roles.map((r) => <Badge key={r} tone="gold">{name(r)}</Badge>)}
                      {!admin && <ChangeRoles person={s} roles={d.roles} onSaved={refetch} />}
                      {!admin && <ConfirmButton variant="ghost" danger title={`Remove ${s.name} from the staff?`} body="They’re signed out now and can’t open the console again. Their own IBazzzar account stays, and they’re told." confirmLabel="Remove" onConfirm={async () => { await put(`/admin/users/${s.id}/roles`, { roles: [] }); toast.success(`${s.name} is no longer on the staff`); refetch(); }}>Remove</ConfirmButton>}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
          {d.invitations.length > 0 && (
            <section className="card card-pad grid gap-3" aria-label="Invitations waiting">
              <h2 className="text-lg">Waiting for a reply</h2>
              <ul className="grid gap-2">
                {d.invitations.map((i) => (
                  <li key={i.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-line px-3 py-2 text-sm">
                    <span className="flex flex-wrap items-center gap-1.5 flex-1 min-w-[200px]"><strong className="break-all">{i.email}</strong>{i.roles.map((r) => <Badge key={r} tone="neutral">{name(r)}</Badge>)}</span>
                    <span className="text-xs text-muted">Works until {formatDateTime(i.expiresAt)}</span>
                    <Button size="sm" variant="ghost" onClick={async () => { try { await post(`/admin/staff/invitations/${i.id}/resend`); toast.success(`A new link was sent to ${i.email}. The old link no longer works.`); refetch(); } catch (e) { toast.error((e as Error).message); } }}>Send again</Button>
                    <ConfirmButton variant="ghost" danger title={`Withdraw the invitation to ${i.email}?`} body="The link stops working." confirmLabel="Withdraw" onConfirm={async () => { await del(`/admin/staff/invitations/${i.id}`); toast.success('Invitation withdrawn'); refetch(); }}>Withdraw</ConfirmButton>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <InviteStaff roles={d.roles} onSent={refetch} />
        </div>
      );
    }}</Loadable>
  );
}
