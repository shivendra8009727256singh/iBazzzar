'use client';
import { use } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PurchaseOrderView, type PoDocument } from '@/components/purchase-order-view';
import { Spinner, ErrorState } from '@/components/ui';
import { useStoreBase } from '@/components/store-base';

export default function SellerPurchaseOrderDocumentPage({ params }: { params: Promise<{ id: string }> }) {
  const b = useStoreBase();
  const { id } = use(params);
  const { data, error, refetch } = useQuery({ queryKey: [b, 'seller-po-document', id], queryFn: () => api<{ document: PoDocument }>(`${b}/purchase-orders/${id}`) });
  return (
    <div>
      <Link href={`${b}/purchase-orders`} className="link text-sm print:hidden">← Purchase orders</Link>
      <div className="mt-3">{error ? <ErrorState error={error} onRetry={refetch} /> : data ? <PurchaseOrderView doc={data.document} /> : <Spinner />}</div>
    </div>
  );
}
