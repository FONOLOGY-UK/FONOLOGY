import type { Metadata } from 'next';
import { RouteGuard } from '@/components/pos/route-guard';
import { PastSalesView } from '@/components/pos/past-sales-view';

export const metadata: Metadata = { title: 'Past sales' };

/** Find an old receipt and print it again. Anyone who can use the till can open it. */
export default function PosPastSalesPage() {
  return (
    <RouteGuard permission="pos.operate">
      <div className="mx-auto w-full max-w-[1200px] px-4 py-6 sm:px-6">
        <PastSalesView />
      </div>
    </RouteGuard>
  );
}
