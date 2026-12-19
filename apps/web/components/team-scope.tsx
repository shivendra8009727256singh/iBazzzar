'use client';
import { Fragment, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

// How the query keys of each hub's data start.
const KEYS = { seller: /^(\/seller|seller|po-document)/, business: /^(business|rfq|po-document)/ };

/**
 * Shows a hub's page for one team at a time. When the team changes (switched here, in another tab, or access was paused),
 * everything loaded for the old one is dropped and the page starts fresh, so a form filled for one store can never be
 * saved to another.
 */
export function TeamScope({ id, area, children }: { id: string | null; area: 'seller' | 'business'; children: React.ReactNode }) {
  const qc = useQueryClient();
  const [shown, setShown] = useState(id);
  useEffect(() => {
    if (shown === id) return;
    qc.removeQueries({ predicate: (q) => KEYS[area].test(String(q.queryKey[0])) });
    setShown(id);
  }, [id, shown, area, qc]);
  return shown === id ? <Fragment key={id ?? 'none'}>{children}</Fragment> : null;
}
