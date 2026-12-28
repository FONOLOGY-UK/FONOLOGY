'use client';

import { useState } from 'react';
import { usePathname } from 'next/navigation';
import { Download, Printer } from 'lucide-react';
import { useSession, useShops, useStockTakePdf } from '@/lib/data/hooks';
import { isoDay } from '@/lib/dates';
import { useAllShopsViewOnly, useShopSelection } from '@/lib/stores/shop.store';
import { supplierLabel, type SupplierFilter } from '@/lib/supplier-filter';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Select } from '@/components/ui/select';

/**
 * Print or save the Stock Take sheet for one shop. It follows the category and supplier chosen on
 * the Inventory screen and says so here, because a sheet that quietly left half the shop out would
 * read as a full count. From All shops it asks which shop first: a count is of one shop's shelves.
 */
export function StockTakeDialog({
  open,
  onOpenChange,
  categoryId,
  categoryLabel,
  supplier,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  categoryId: string;
  categoryLabel: string | null;
  supplier: SupplierFilter;
}) {
  // The till always counts its own shop, whatever the dashboard was last looking at.
  const inAdmin = usePathname().startsWith('/admin');
  const allShops = useAllShopsViewOnly((s) => s.on) && inAdmin;
  const selected = useShopSelection((s) => s.selected);
  const { data: session } = useSession();
  const { data: shops } = useShops();
  const [chosen, setChosen] = useState('');
  const pdf = useStockTakePdf();

  const active = (shops ?? []).filter((s) => s.isActive);
  const own = session?.kind === 'staff' ? (session.shopId ?? null) : null;
  const viewing = inAdmin && active.some((s) => s.id === selected) ? selected : own;
  const shop = active.find((s) => s.id === (allShops ? chosen : viewing));
  const ready = !allShops || chosen !== '';
  const narrowed = categoryId !== '' || supplier.kind !== 'all';

  const make = (tab?: Window | null) =>
    pdf.mutate(
      {
        filter: {
          categoryId: categoryId || undefined,
          supplier,
          shopId: allShops ? chosen : undefined,
        },
        filename: `stock-take-${shop ? `${shop.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-` : ''}${isoDay()}.pdf`,
        tab,
      },
      { onSuccess: () => onOpenChange(false) },
    );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Stock Take</DialogTitle>
          <DialogDescription>
            An A4 sheet to count from: barcode, current stock, selling price and an empty Remarks
            box for every product.
          </DialogDescription>
        </DialogHeader>

        {allShops ? (
          <label className="block text-sm font-medium">
            Shop to count
            <Select
              className="mt-1"
              value={chosen}
              onChange={(e) => setChosen(e.target.value)}
              aria-label="Shop to count"
            >
              <option value="">Choose a shop…</option>
              {active.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </label>
        ) : null}

        <dl className="border-line divide-line rounded-ui divide-y border text-sm">
          {!allShops && shop ? <Row label="Shop" value={shop.name} /> : null}
          <Row label="Category" value={categoryLabel ?? 'All categories'} />
          <Row label="Supplier" value={supplierLabel(supplier)} />
        </dl>
        <p className="text-muted text-sm">
          {narrowed
            ? 'Only the products matching this category and supplier are on the sheet.'
            : 'Every product in the shop is on the sheet. To count part of it, choose a category or supplier on the Inventory page first.'}{' '}
          The tabs and the search box don’t change it, and retired products are left out.
        </p>

        <DialogFooter>
          <Button variant="outline" disabled={!ready || pdf.isPending} onClick={() => make()}>
            <Download aria-hidden="true" />
            Download PDF
          </Button>
          <Button
            disabled={!ready || pdf.isPending}
            onClick={() => make(window.open('', '_blank'))}
          >
            <Printer aria-hidden="true" />
            {pdf.isPending ? 'Making the sheet…' : 'Print'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4 px-3 py-2">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 text-right font-semibold [overflow-wrap:anywhere]">{value}</dd>
    </div>
  );
}
