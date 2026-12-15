import type { Metadata } from 'next';
import { BarcodeMatchesView } from '@/components/admin/inventory/barcode-matches-view';
import { RouteGuard } from '@/components/pos/route-guard';

export const metadata: Metadata = { title: 'Matching barcodes' };

/** Same manufacturer barcode in more than one shop: look, then join into one website listing. */
export default function AdminBarcodeMatchesPage() {
  return (
    <RouteGuard permission="inventory.manage">
      <BarcodeMatchesView />
    </RouteGuard>
  );
}
