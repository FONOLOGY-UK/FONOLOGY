'use client';

import { useMemo, useState } from 'react';
import { useBarcodeMatches, useJoinBarcodeMatches } from '@/lib/data/hooks';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/admin/page-header';
import { PageLoading } from '@/components/admin/page-loading';

/**
 * Same manufacturer barcode in more than one shop (Chunk 3, Dec 2026). The list is read-only until
 * someone ticks rows and presses Join: the products behind a barcode then become one website
 * listing. Shop-made barcodes (13 digits starting 29) never appear: they only mean something
 * inside one shop.
 */
export function BarcodeMatchesView() {
  const matches = useBarcodeMatches();
  const join = useJoinBarcodeMatches();
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const groups = useMemo(() => matches.data ?? [], [matches.data]);
  const waiting = useMemo(() => groups.filter((g) => !g.joined), [groups]);
  const allTicked = waiting.length > 0 && waiting.every((g) => ticked.has(g.barcode));

  function toggle(barcode: string) {
    setTicked((prev) => {
      const next = new Set(prev);
      if (next.has(barcode)) next.delete(barcode);
      else next.add(barcode);
      return next;
    });
  }

  return (
    <div>
      <PageHeader
        eyebrow="Catalogue"
        title="Matching barcodes"
        description="Products in different shops that share a manufacturer barcode. Joining shows them as one product on the website; each shop keeps its own price and stock."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              disabled={waiting.length === 0}
              onClick={() =>
                setTicked(allTicked ? new Set() : new Set(waiting.map((g) => g.barcode)))
              }
            >
              {allTicked ? 'Clear ticks' : 'Select all'}
            </Button>
            <Button
              disabled={ticked.size === 0 || join.isPending}
              onClick={() => join.mutate([...ticked], { onSuccess: () => setTicked(new Set()) })}
            >
              {join.isPending
                ? 'Joining…'
                : `Join ${ticked.size || ''} selected`.replace('  ', ' ')}
            </Button>
          </div>
        }
      />
      {matches.isLoading ? (
        <PageLoading />
      ) : matches.isError ? (
        <p className="text-danger">Could not load the matches. Try again.</p>
      ) : groups.length === 0 ? (
        <p className="text-muted">No barcode is held by more than one shop yet.</p>
      ) : (
        <ul className="space-y-3">
          {groups.map((g) => (
            <li key={g.barcode} className="border-border rounded-lg border bg-white p-4">
              <div className="flex flex-wrap items-center gap-3">
                {g.joined ? (
                  <span className="bg-surface text-muted rounded px-2 py-0.5 text-xs font-medium">
                    Already joined
                  </span>
                ) : (
                  <input
                    type="checkbox"
                    aria-label={`Join ${g.barcode}`}
                    checked={ticked.has(g.barcode)}
                    onChange={() => toggle(g.barcode)}
                  />
                )}
                <span className="tabular font-mono text-sm font-semibold">{g.barcode}</span>
              </div>
              <ul className="mt-2 space-y-1 text-sm">
                {g.members.map((m) => (
                  <li key={m.productId} className="flex flex-wrap gap-x-3">
                    <span className="text-muted w-28 shrink-0">{m.shopName}</span>
                    <span className="min-w-0 break-words">{m.name}</span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
