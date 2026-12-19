'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import Link from 'next/link';
import { Landmark, LogOut, ShieldCheck, Users } from 'lucide-react';
import { api, patch, put, post } from '@/lib/api';
import { PostalFields, type Postal } from '@/components/business-fields';
import { formatDateTime } from '@/lib/format';
import { useActiveStore, useStoreCan } from '@/components/store-base';
import { Alert, Badge, Button, Checkbox, ConfirmButton, Field, Input, PageHeader, Spinner, Textarea, useFormErrors } from '@/components/ui';

type Store = { name: string; description: string; legalName: string; gstin: string | null; contactPhone: string; pickupAddress: Postal; codEnabled: boolean; handlingDays: number; role: string; payoutHoldUntil: string | null; payoutAccount: { accountHolder: string; accountLast4: string; ifsc: string; bankName: string | null; verified: boolean } | null };

/** Staff can leave the store they were invited to. */
function LeaveStore() {
  const router = useRouter();
  const qc = useQueryClient();
  return (
    <section className="card card-pad flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="text-lg">Leave this store</h2><p className="text-sm text-muted">You’ll lose access to its products, orders and quotations. The owner can invite you again.</p></div>
      <ConfirmButton variant="outline" danger title="Leave this store?" confirmLabel="Leave"
        onConfirm={async () => { await post('/seller/leave'); toast.success('You left the store'); await qc.invalidateQueries(); router.push('/account'); }}>
        <LogOut size={15} />Leave
      </ConfirmButton>
    </section>
  );
}

export default function SellerSettingsPage() {
  const { data, refetch } = useQuery({ queryKey: ['seller-overview'], queryFn: () => api<{ store: Store }>('/seller/overview') });
  const owner = data?.store.role === 'OWNER';
  const activeStore = useActiveStore();
  const runsTeam = owner || !!activeStore?.coOwner;
  // The store profile: the owner and roles allowed to change settings. The bank account: the owner alone.
  const canEdit = useStoreCan()('settings.manage');
  const [form, setForm] = useState<Partial<Store> | null>(null);
  const [bank, setBank] = useState({ accountHolder: '', accountNumber: '', confirmAccountNumber: '', ifsc: '', bankName: '', password: '' });
  const [busy, setBusy] = useState<string | null>(null);
  const storeErr = useFormErrors();
  const bankErr = useFormErrors();
  if (!data) return <Spinner />;
  const s = { ...data.store, ...form };
  if (!canEdit) return <><PageHeader title="Store settings" /><div className="grid gap-5 max-w-2xl"><Alert tone="info">Your role doesn’t include changing the store’s settings. Ask the store owner if you need it.</Alert><LeaveStore /></div></>;
  const saveStore = async () => {
    setBusy('store'); storeErr.clear();
    try { await patch('/seller/store', { description: s.description, contactPhone: s.contactPhone, codEnabled: s.codEnabled, handlingDays: Number(s.handlingDays), pickupAddress: s.pickupAddress }); toast.success('Store updated'); setForm(null); refetch(); } catch (e) { storeErr.set(e); } finally { setBusy(null); }
  };
  const saveBank = async () => {
    setBusy('bank'); bankErr.clear();
    try { await put('/seller/payout-account', bank); toast.success('Bank account saved. Finance will verify it before the first payout.'); setBank({ accountHolder: '', accountNumber: '', confirmAccountNumber: '', ifsc: '', bankName: '', password: '' }); refetch(); } catch (e) { bankErr.set(e); } finally { setBusy(null); }
  };
  return (
    <>
      <PageHeader title="Store settings" description={`${data.store.legalName}${data.store.gstin ? ` · GSTIN ${data.store.gstin}` : ' · not GST-registered'}. Contact seller support to change legal or tax details.`} />
      <div className="grid gap-5 max-w-3xl">
        <section className="card card-pad grid gap-4">
          <h2 className="text-lg">Store profile</h2>
          {storeErr.message && <Alert>{storeErr.message}</Alert>}
          <Field label="About your store" error={storeErr.field('description')}><Textarea rows={3} value={s.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Store phone" error={storeErr.field('contactPhone')}><Input inputMode="numeric" maxLength={10} value={s.contactPhone} onChange={(e) => setForm({ ...form, contactPhone: e.target.value.replace(/\D/g, '') })} /></Field>
            <Field label="Handling time (days)" hint="Days to pack and hand over to the courier" error={storeErr.field('handlingDays')}><Input inputMode="numeric" value={String(s.handlingDays)} onChange={(e) => setForm({ ...form, handlingDays: Number(e.target.value.replace(/\D/g, '')) })} /></Field>
          </div>
          <Checkbox checked={!!s.codEnabled} onChange={(e) => setForm({ ...form, codEnabled: e.target.checked })} label="Accept cash on delivery" hint="You can also turn COD off for individual listings" />
          <div><p className="label mb-3">Pickup address</p><PostalFields value={s.pickupAddress as Postal} onChange={(pickupAddress) => setForm({ ...form, pickupAddress })} err={(k) => storeErr.field(`pickupAddress.${k}`)} /></div>
          <Button className="justify-self-start" loading={busy === 'store'} onClick={saveStore}>Save store</Button>
        </section>

        {owner && <section className="card card-pad grid gap-4">
          <h2 className="text-lg flex items-center gap-2"><Landmark size={18} />Payout bank account</h2>
          {data.store.payoutAccount ? (
            <p className="text-[15px]">{data.store.payoutAccount.accountHolder} · ••••{data.store.payoutAccount.accountLast4} · {data.store.payoutAccount.ifsc} {data.store.payoutAccount.verified ? <Badge tone="success">Verified</Badge> : <Badge tone="warning">Awaiting verification</Badge>}</p>
          ) : <Alert tone="warning">No bank account yet. Payouts can’t be made until you add one.</Alert>}
          <p className="text-sm text-muted flex items-center gap-1.5"><ShieldCheck size={15} className="text-forest" />The account number is encrypted. Only the last four digits are ever shown. Changing it needs your password, stops payouts for 48 hours, and the new account has to be verified.</p>
          {data.store.payoutHoldUntil && <Alert tone="info" title="Payouts are waiting">The owner or bank account changed recently, so payouts can be made after {formatDateTime(data.store.payoutHoldUntil)}.</Alert>}
          {bankErr.message && <Alert>{bankErr.message}</Alert>}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Account holder name" error={bankErr.field('accountHolder')}><Input value={bank.accountHolder} onChange={(e) => setBank({ ...bank, accountHolder: e.target.value })} /></Field>
            <Field label="IFSC" error={bankErr.field('ifsc')}><Input className="uppercase" maxLength={11} value={bank.ifsc} onChange={(e) => setBank({ ...bank, ifsc: e.target.value.toUpperCase() })} /></Field>
            <Field label="Account number" error={bankErr.field('accountNumber')}><Input inputMode="numeric" autoComplete="off" value={bank.accountNumber} onChange={(e) => setBank({ ...bank, accountNumber: e.target.value.replace(/\D/g, '') })} /></Field>
            <Field label="Confirm account number" error={bankErr.field('confirmAccountNumber')}><Input inputMode="numeric" autoComplete="off" value={bank.confirmAccountNumber} onChange={(e) => setBank({ ...bank, confirmAccountNumber: e.target.value.replace(/\D/g, '') })} /></Field>
            <Field label="Bank name (optional)"><Input value={bank.bankName} onChange={(e) => setBank({ ...bank, bankName: e.target.value })} /></Field>
            <Field label="Your IBazzzar password" error={bankErr.field('password')}><Input type="password" autoComplete="current-password" value={bank.password} onChange={(e) => setBank({ ...bank, password: e.target.value })} /></Field>
          </div>
          <Button className="justify-self-start" loading={busy === 'bank'} onClick={saveBank}>{data.store.payoutAccount ? 'Replace bank account' : 'Save bank account'}</Button>
        </section>}

        {runsTeam && (
          <section className="card card-pad flex flex-wrap items-center justify-between gap-3">
            <div><h2 className="text-lg flex items-center gap-2"><Users size={18} />Team & roles</h2><p className="text-sm text-muted">Invite people to help run the store and choose what each of them can do.</p></div>
            <Link href="/seller/team" className="btn btn-outline">Manage team</Link>
          </section>
        )}
        {!owner && <LeaveStore />}
      </div>
    </>
  );
}
