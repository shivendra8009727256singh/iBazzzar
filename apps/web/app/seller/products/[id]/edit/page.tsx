'use client';
import { use, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, patch } from '@/lib/api';
import { label } from '@/lib/format';
import { Alert, Button, Field, Input, PageHeader, Spinner, StatusBadge, Textarea, useFormErrors, ErrorState } from '@/components/ui';
import { ImageUploader } from '@/components/image-uploader';
import { useIsOwnStore, useStoreBase } from '@/components/store-base';

type Content = { id: string; slug: string; name: string; brand: string; category: string; status: string; description: string; highlights: string[]; hsnCode: string | null; images: string[]; attributes: Record<string, string>; moderationNote: string | null };

/** Edit a product page the store created: photos, name, description, highlights, HSN and specifications. */
export default function EditProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const b = useStoreBase();
  const ownStore = useIsOwnStore();
  const router = useRouter();
  const qc = useQueryClient();
  const errors = useFormErrors();
  const { data, error, refetch } = useQuery({ queryKey: [b, 'product-content', id], queryFn: () => api<{ product: Content }>(`${b}/products/${id}`).then((r) => r.product) });
  const [form, setForm] = useState<{ name: string; description: string; highlights: string; hsnCode: string; images: string[]; specs: { k: string; v: string }[] } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (data && !form) {
      const specs = Object.entries(data.attributes).map(([k, v]) => ({ k, v }));
      setForm({ name: data.name, description: data.description, highlights: data.highlights.join('\n'), hsnCode: data.hsnCode ?? '', images: data.images, specs: specs.length ? specs : [{ k: '', v: '' }] });
    }
  }, [data, form]);

  if (error) return <ErrorState error={error} onRetry={refetch} action={<Link href={`${b}/products`} className="btn btn-ghost btn-sm">Back to products</Link>} />;
  if (!data || !form) return <Spinner />;
  const rejected = data.status === 'REJECTED';

  const save = async () => {
    setBusy(true); errors.clear();
    try {
      const r = await patch<{ status: string }>(`${b}/products/${id}`, {
        name: form.name, description: form.description, images: form.images,
        highlights: form.highlights.split('\n').map((h) => h.trim()).filter(Boolean),
        ...(form.hsnCode ? { hsnCode: form.hsnCode } : {}),
        attributes: Object.fromEntries(form.specs.filter((s) => s.k.trim() && s.v.trim()).map((s) => [s.k.trim(), s.v.trim()])),
      });
      qc.invalidateQueries({ queryKey: [b] });
      toast.success(r.status === 'APPROVED' ? 'Saved — the product page is updated.' : 'Sent for review. We’ll notify you when it’s live.');
      router.push(`${b}/products`);
    } catch (e) { errors.set(e); setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Edit product page" description={`${data.brand} · ${data.category}`} />
      <div className="grid gap-5 max-w-3xl">
        <div className="flex flex-wrap items-center gap-2 text-sm"><span className="text-muted">Status:</span><StatusBadge status={data.status} /></div>
        {data.moderationNote && <Alert tone="warning" title={rejected ? 'Rejected by the reviewer' : 'The reviewer asked for changes'}>{data.moderationNote}</Alert>}
        {rejected ? <Alert tone="info">A rejected product can’t be edited. If you can fix the reason given, <Link href={`${b}/products/new`} className="underline font-semibold">add it again as a new product</Link>.</Alert> : (
          <>
            {!ownStore && <Alert tone="info">Saving sends the product page for review. {data.status === 'APPROVED' ? 'Until it’s approved again, the product is hidden from the site.' : 'Your offers on it go back for review too.'}</Alert>}
            {errors.message && <Alert>{errors.message}</Alert>}
            <section className="card card-pad">
              <ImageUploader value={form.images} onChange={(images) => setForm({ ...form, images })} max={4} uploadPath={`${b}/media`} label="Product photos" required
                slots={['Front (cover)', 'Back', 'Side', 'Close-up / detail']} hint={<>Up to <strong>4</strong> of your own photos. The first is the cover shown in search.</>} />
              {errors.field('images') && <p className="error-text mt-2">{errors.field('images')}</p>}
            </section>
            <section className="card card-pad grid gap-4 sm:grid-cols-2">
              <Field label="Product name" required error={errors.field('name')} className="sm:col-span-2"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
              <Field label="HSN code" error={errors.field('hsnCode')} hint="Decides the GST rate on your invoice"><Input inputMode="numeric" value={form.hsnCode} onChange={(e) => setForm({ ...form, hsnCode: e.target.value.replace(/\D/g, '') })} /></Field>
              <Field label="Description" required error={errors.field('description')} className="sm:col-span-2"><Textarea rows={6} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
              <Field label="Key highlights (one per line, optional)" error={errors.field('highlights')} className="sm:col-span-2"><Textarea rows={3} value={form.highlights} onChange={(e) => setForm({ ...form, highlights: e.target.value })} /></Field>
            </section>
            <section className="card card-pad grid gap-3">
              <h2 className="text-lg">Specifications</h2>
              {form.specs.map((s, i) => (
                <div key={i} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] items-end">
                  <Field label="Name"><Input value={s.k} placeholder="e.g. Material" onChange={(e) => setForm({ ...form, specs: form.specs.map((x, j) => (j === i ? { ...x, k: e.target.value } : x)) })} /></Field>
                  <Field label="Value"><Input value={s.v} placeholder="e.g. Cotton" onChange={(e) => setForm({ ...form, specs: form.specs.map((x, j) => (j === i ? { ...x, v: e.target.value } : x)) })} /></Field>
                  <Button size="sm" variant="ghost" onClick={() => setForm({ ...form, specs: form.specs.length > 1 ? form.specs.filter((_, j) => j !== i) : [{ k: '', v: '' }] })}>Remove</Button>
                </div>
              ))}
              <Button size="sm" variant="outline" className="justify-self-start" onClick={() => setForm({ ...form, specs: [...form.specs, { k: '', v: '' }] })}>Add a specification</Button>
            </section>
            <div className="flex flex-wrap gap-3">
              <Button size="lg" loading={busy} onClick={save}>{ownStore ? 'Save changes' : `${data.status === 'APPROVED' ? 'Save and send for review' : 'Send for review'}`}</Button>
              <Link href={`${b}/products`} className="btn btn-ghost btn-lg">Cancel</Link>
            </div>
            <p className="text-xs text-muted">Current status: {label(data.status)}. Price, stock and MOQ are changed from the products list.</p>
          </>
        )}
      </div>
    </>
  );
}
