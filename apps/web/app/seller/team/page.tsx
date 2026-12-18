'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { KeyRound, Plus, RotateCcw, ShieldCheck, Trash2, UserPlus, Users } from 'lucide-react';
import { api, del, patch, post } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { Avatar } from '@/components/profile-photo';
import { PendingInvites, type PendingInvite } from '@/components/team-invitations';
import { Alert, Badge, Button, Checkbox, ConfirmButton, Field, Input, Modal, PageHeader, Select, Spinner, Tabs, useFormErrors } from '@/components/ui';

type Member = { id: string; name: string; email: string; avatarUrl: string | null; role: 'OWNER' | 'STAFF'; roleId: string | null; roleName: string | null; since: string };
type RoleOption = { id: string; name: string; builtIn: boolean };
type Permission = { key: string; group: string; label: string; needs?: string[] };
type Role = { id: string; key: string | null; name: string; builtIn: boolean; description: string | null; permissions: string[]; customised: boolean; members: number };

/** Adds what each chosen permission needs (editing products needs seeing them), like the server does. */
function withNeeds(chosen: string[], all: Permission[]) {
  const set = new Set(chosen);
  for (const p of all) if (set.has(p.key)) for (const n of p.needs ?? []) set.add(n);
  return all.map((p) => p.key).filter((k) => set.has(k));
}

/** Ticks for every permission, grouped. A permission another ticked one needs is locked on. */
function PermissionPicker({ value, onChange, permissions }: { value: string[]; onChange: (v: string[]) => void; permissions: Permission[] }) {
  const groups = [...new Set(permissions.map((p) => p.group))];
  const neededBy = (key: string) => permissions.filter((p) => value.includes(p.key) && p.needs?.includes(key)).map((p) => p.label.toLowerCase());
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {groups.map((g) => (
        <fieldset key={g} className="rounded-xl border border-line p-3">
          <legend className="px-1 text-sm font-semibold">{g}</legend>
          <div className="grid gap-2">
            {permissions.filter((p) => p.group === g).map((p) => {
              const locked = neededBy(p.key);
              return (
                <Checkbox key={p.key} label={p.label} checked={value.includes(p.key)} disabled={locked.length > 0}
                  hint={locked.length ? `Needed to ${locked[0]}` : undefined}
                  onChange={(e) => onChange(withNeeds(e.target.checked ? [...value, p.key] : value.filter((k) => k !== p.key), permissions))} />
              );
            })}
          </div>
        </fieldset>
      ))}
    </div>
  );
}

function RoleCard({ role, permissions, onChanged }: { role: Role; permissions: Permission[]; onChanged: () => void }) {
  const [draft, setDraft] = useState<string[] | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors();
  const value = draft ?? role.permissions;
  const dirty = (draft && draft.join() !== role.permissions.join()) || (name !== null && name.trim() !== role.name);
  const save = async () => {
    setBusy(true); errors.clear();
    try {
      await patch(`/seller/roles/${role.id}`, { permissions: value, ...(name !== null && !role.builtIn ? { name } : {}) });
      toast.success(`${name ?? role.name} saved${role.members ? `. ${role.members === 1 ? 'The person' : `The ${role.members} people`} with this role ${role.members === 1 ? 'was' : 'were'} told.` : ''}`);
      setDraft(null); setName(null); onChanged();
    } catch (e) { errors.set(e); } finally { setBusy(false); }
  };
  return (
    <article className="card card-pad grid gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-lg flex items-center gap-2">{role.name}{role.builtIn ? <Badge tone="neutral">Built-in</Badge> : <Badge tone="info">Custom</Badge>}{role.customised && <Badge tone="gold">Changed</Badge>}</h3>
          <p className="text-sm text-muted">{role.description ?? 'Your own role.'} · {role.members} {role.members === 1 ? 'person' : 'people'}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {role.customised && <ConfirmButton variant="ghost" title={`Put ${role.name} back to how it started?`} confirmLabel="Reset" onConfirm={async () => { await patch(`/seller/roles/${role.id}`, { reset: true }); setDraft(null); onChanged(); }}><RotateCcw size={14} />Reset</ConfirmButton>}
          {!role.builtIn && <ConfirmButton variant="ghost" danger title={`Delete the ${role.name} role?`} body={role.members ? 'Give the people with this role another role first.' : undefined} confirmLabel="Delete" onConfirm={async () => { await del(`/seller/roles/${role.id}`); toast.success('Role deleted'); onChanged(); }}><Trash2 size={14} />Delete</ConfirmButton>}
        </div>
      </div>
      {errors.message && <Alert>{errors.message}</Alert>}
      {!role.builtIn && <Field label="Role name" error={errors.field('name')} className="max-w-sm"><Input value={name ?? role.name} maxLength={40} onChange={(e) => setName(e.target.value)} /></Field>}
      <PermissionPicker value={value} onChange={setDraft} permissions={permissions} />
      {dirty && <div className="flex gap-2"><Button loading={busy} onClick={save}>Save changes</Button><Button variant="ghost" onClick={() => { setDraft(null); setName(null); errors.clear(); }}>Undo</Button></div>}
    </article>
  );
}

function NewRole({ permissions, onCreated }: { permissions: Permission[]; onCreated: () => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors();
  const create = async () => {
    setBusy(true); errors.clear();
    try { await post('/seller/roles', { name, permissions: chosen }); toast.success(`${name} role created`); setOpen(false); setName(''); setChosen([]); onCreated(); } catch (e) { errors.set(e); } finally { setBusy(false); }
  };
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}><Plus size={16} />New role</Button>
      <Modal open={open} onOpenChange={setOpen} title="New role" description="Name it after the job, then tick what someone in that job may do." wide>
        <div className="grid gap-4">
          {errors.message && <Alert>{errors.message}</Alert>}
          <Field label="Role name" required error={errors.field('name')} className="max-w-sm"><Input value={name} maxLength={40} placeholder="e.g. Senior packer" onChange={(e) => setName(e.target.value)} /></Field>
          <PermissionPicker value={chosen} onChange={setChosen} permissions={permissions} />
          <p className="text-sm text-muted flex items-center gap-1.5"><ShieldCheck size={15} className="text-forest" />The bank account, payouts and the team always stay with you.</p>
          <Button className="justify-self-start" loading={busy} disabled={name.trim().length < 2 || !chosen.length} onClick={create}>Create role</Button>
        </div>
      </Modal>
    </>
  );
}

export default function SellerTeamPage() {
  const [tab, setTab] = useState<'team' | 'roles'>('team');
  const team = useQuery({ queryKey: ['seller-staff'], queryFn: () => api<{ staff: Member[]; invitations: PendingInvite[]; roles: RoleOption[] }>('/seller/staff') });
  const roles = useQuery({ queryKey: ['seller-roles'], queryFn: () => api<{ roles: Role[]; permissions: Permission[] }>('/seller/roles') });
  const [email, setEmail] = useState('');
  const [inviteRole, setInviteRole] = useState('');
  const [busy, setBusy] = useState(false);
  if (!team.data || !roles.data) return <Spinner />;
  const refresh = () => { team.refetch(); roles.refetch(); };
  const roleOptions = team.data.roles;
  const chosenRole = inviteRole || roleOptions.find((r) => r.name === 'Manager')?.id || roleOptions[0]?.id;
  const invite = async () => {
    setBusy(true);
    try { await post('/seller/staff', { email, roleId: chosenRole }); toast.success(`Invitation sent to ${email}`); setEmail(''); team.refetch(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const staffCount = team.data.staff.filter((m) => m.role === 'STAFF').length;

  return (
    <>
      <PageHeader title="Team & roles" description="Invite people to help run the store. Each person’s role decides what they can see and do; you can change it any time and it applies straight away." />
      <Tabs value={tab} onChange={setTab} items={[{ value: 'team', label: 'Team', count: team.data.staff.length }, { value: 'roles', label: 'Roles & permissions', count: roles.data.roles.length }]} />

      {tab === 'team' ? (
        <div className="grid gap-5 max-w-4xl">
          <section className="card card-pad grid gap-4">
            <h2 className="text-lg flex items-center gap-2"><UserPlus size={18} />Invite someone</h2>
            <div className="grid gap-3 sm:grid-cols-[1fr_220px_auto] items-end">
              <Field label="Their email"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" /></Field>
              <Field label="Role"><Select value={chosenRole} onChange={(e) => setInviteRole(e.target.value)}>{roleOptions.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></Field>
              <Button loading={busy} disabled={!email.includes('@')} onClick={invite}>Send invitation</Button>
            </div>
            <p className="hint -mt-1">They get an email with a join link (it works for 7 days). New to IBazzzar? They create their account from the link and join in one step.</p>
            <PendingInvites invites={team.data.invitations} revokePath={(id) => `/seller/invitations/${id}`} resendPath={(id) => `/seller/invitations/${id}/resend`} onChange={team.refetch} />
          </section>

          <section className="card">
            {/* One row per person; on a phone the role and Remove wrap under the name instead of overflowing. */}
            <ul className="divide-y divide-line">
              {team.data.staff.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-4">
                  <span className="flex items-center gap-3 min-w-0 flex-1 basis-60">
                    <Avatar name={m.name} url={m.avatarUrl} className="size-10 bg-emerald text-gold-light text-xs" />
                    <span className="min-w-0"><strong className="block truncate">{m.name}</strong><span className="block text-xs text-muted truncate">{m.email} · joined {formatDate(m.since)}</span></span>
                  </span>
                  <span className="flex items-center gap-2 flex-wrap">
                    {m.role === 'OWNER' ? <Badge tone="gold">Owner</Badge> : (
                      <Select aria-label={`Role for ${m.name}`} className="min-h-[40px] py-1 w-auto max-w-[220px]" value={m.roleId ?? ''}
                        onChange={async (e) => { try { await patch(`/seller/staff/${m.id}`, { roleId: e.target.value }); toast.success(`${m.name}’s role changed`); refresh(); } catch (err) { toast.error((err as Error).message); } }}>
                        {roleOptions.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                      </Select>
                    )}
                    {m.role === 'STAFF' && <ConfirmButton variant="ghost" danger title={`Remove ${m.name}?`} body="They lose access to this store at once. Their own IBazzzar account stays." confirmLabel="Remove" onConfirm={async () => { await del(`/seller/staff/${m.id}`); toast.success(`${m.name} removed`); refresh(); }}>Remove</ConfirmButton>}
                  </span>
                </li>
              ))}
            </ul>
            {!staffCount && <p className="px-5 pb-5 pt-1 text-sm text-muted flex items-center gap-2"><Users size={16} />Just you so far. Invite someone above to share the work.</p>}
          </section>
        </div>
      ) : (
        <div className="grid gap-5 max-w-5xl">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted flex items-center gap-1.5 max-w-2xl"><KeyRound size={15} className="text-forest shrink-0" />Change what a role can do and everyone with that role gets the change straight away. The bank account, payouts and the team are never part of a role.</p>
            <NewRole permissions={roles.data.permissions} onCreated={refresh} />
          </div>
          {roles.data.roles.map((r) => <RoleCard key={`${r.id}:${r.permissions.join()}:${r.name}`} role={r} permissions={roles.data.permissions} onChanged={refresh} />)}
        </div>
      )}
    </>
  );
}
