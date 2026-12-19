'use client';
import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowRight, Download, History } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { Badge, Button, Empty, ErrorState, Field, Input, Pagination, Select, Spinner } from '@/components/ui';

type Entry = { id: string; at: string; person: string | null; group: string; text: string; detail: string | null; changes: { label: string; from: string | null; to: string }[] };
type Log = { entries: Entry[]; total: number; page: number; pages: number; people: { id: string; name: string; left: boolean }[]; groups: { value: string; label: string }[] };
type Filters = { person: string; group: string; from: string; to: string };
const NONE: Filters = { person: '', group: '', from: '', to: '' };

/** The team activity log, for the team's owner: who did what and when, with the value before and after. */
export function TeamActivity({ area, person = '' }: { area: 'seller' | 'business'; person?: string }) {
  const [f, setF] = useState<Filters>({ ...NONE, person });
  const [page, setPage] = useState(1);
  const [saving, setSaving] = useState(false);
  const query = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const wrongDates = !!f.from && !!f.to && f.from > f.to;
  const log = useQuery({ queryKey: [`${area}-activity`, query, page], queryFn: () => api<Log>(`/${area}/activity?page=${page}${query ? `&${query}` : ''}`), placeholderData: keepPreviousData, enabled: !wrongDates, staleTime: 0 });
  const set = (next: Partial<Filters>) => { setF({ ...f, ...next }); setPage(1); };
  const download = async () => {
    setSaving(true);
    try {
      const csv = await api<string>(`/${area}/activity?format=csv${query ? `&${query}` : ''}`);
      const url = URL.createObjectURL(new Blob([`\uFEFF${csv.replace(/^\uFEFF/, '')}`], { type: 'text/csv;charset=utf-8' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: `team-activity-${new Date().toISOString().slice(0, 10)}.csv` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) { toast.error((e as Error).message); } finally { setSaving(false); }
  };
  if (log.error && !log.data) return <ErrorState error={log.error} onRetry={log.refetch} />;
  if (!log.data) return <Spinner />;
  const d = log.data;
  const groupName = (g: string) => d.groups.find((x) => x.value === g)?.label ?? g;
  const filtered = !!query;
  return (
    <div className="grid gap-5 max-w-4xl">
      <section className="card card-pad grid gap-4" aria-label="Filter the activity log">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Person"><Select value={f.person} onChange={(e) => set({ person: e.target.value })}><option value="">Everyone</option>{d.people.map((p) => <option key={p.id} value={p.id}>{p.name}{p.left ? ' (left the team)' : ''}</option>)}</Select></Field>
          <Field label="Activity"><Select value={f.group} onChange={(e) => set({ group: e.target.value })}><option value="">All activity</option>{d.groups.map((g) => <option key={g.value} value={g.value}>{g.label}</option>)}</Select></Field>
          <Field label="From"><Input type="date" value={f.from} max={f.to || undefined} onChange={(e) => set({ from: e.target.value })} /></Field>
          <Field label="To" error={wrongDates ? 'Choose a date after “From”' : undefined}><Input type="date" value={f.to} min={f.from || undefined} onChange={(e) => set({ to: e.target.value })} /></Field>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted" aria-live="polite">{d.total.toLocaleString('en-IN')} {d.total === 1 ? 'entry' : 'entries'}{filtered && <button type="button" className="link ml-3" onClick={() => set(NONE)}>Clear filters</button>}</p>
          <Button variant="outline" size="sm" loading={saving} disabled={!d.total || wrongDates} onClick={download}><Download size={15} />Download (CSV)</Button>
        </div>
      </section>
      {d.entries.length ? (
        <section className="card" aria-label="Activity">
          <ul className="divide-y divide-line">
            {d.entries.map((e) => (
              <li key={e.id} className="px-5 py-4 grid gap-1.5">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <p className="min-w-0 break-words"><strong>{e.person ?? 'Invited person'}</strong> <span className="text-muted">·</span> {e.text}</p>
                  <time dateTime={e.at} className="text-xs text-muted whitespace-nowrap">{formatDateTime(e.at)}</time>
                </div>
                {e.changes.map((c, i) => (
                  <p key={i} className="text-sm flex flex-wrap items-center gap-x-1.5 min-w-0">
                    <span className="text-muted">{c.label}:</span>
                    {c.from !== null && <><span className="line-through text-muted break-words min-w-0"><span className="sr-only">was </span>{c.from}</span><ArrowRight size={13} className="text-muted shrink-0" aria-label="now" /></>}
                    <span className="font-medium break-words min-w-0">{c.to}</span>
                  </p>
                ))}
                {e.detail && <p className="text-sm text-muted break-words">{e.detail}</p>}
                <Badge tone="neutral" className="justify-self-start">{groupName(e.group)}</Badge>
              </li>
            ))}
          </ul>
        </section>
      ) : <div className="card"><Empty icon={<History size={26} />} title={filtered ? 'Nothing matches these filters' : 'Nothing here yet'} body={filtered ? 'Try another person, kind of activity or dates.' : 'What you and your team do from now on is listed here.'} /></div>}
      <Pagination page={d.page} pages={d.pages} onChange={setPage} />
      <p className="text-xs text-muted">{area === 'seller' ? 'Only the owner and co-owners can see this log' : 'Only you, the owner, can see this log'}, and nobody can edit it. Changes made by IBazzzar’s own staff aren’t listed here.</p>
    </div>
  );
}
