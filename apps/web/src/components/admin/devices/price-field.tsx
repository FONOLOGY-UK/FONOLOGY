'use client';

import { useEffect, useRef, useState } from 'react';
import { Link2, X } from 'lucide-react';
import { usePriceProducts } from '@/lib/data/hooks';
import type { PriceProduct } from '@/lib/data/types';
import { formatGBP } from '@/lib/data/types';
import { Input } from '@/components/ui/input';
import { StatusChip } from '@/components/admin/status-chip';
import { cn } from '@/lib/utils';

/**
 * One repair price on the Device Models form (Dec 2026 #12). One box, two ways to fill it:
 *
 *   * an amount ("89.99") is the price, as it always was;
 *   * a name or a barcode searches Inventory as it is typed, pasted or scanned. Picking a product
 *     links the price to it: from then on the repair costs whatever that product sells for (the
 *     highest of the shops' prices), including after later changes in Inventory.
 *
 * Six digits or more is a barcode, never an amount.
 */
export interface PriceCell {
  text: string;
  product: PriceProduct | null;
}

export const EMPTY_CELL: PriceCell = { text: '', product: null };

/** The typed amount in pounds, or null when the text is not one. */
export function typedPounds(text: string): number | null {
  return /^\d{1,5}(\.\d{1,2})?$/.test(text.trim()) ? Number(text.trim()) : null;
}

/** What to search for, or '' while the text is an amount (or still being typed as one). */
function searchText(text: string): string {
  const t = text.trim();
  return t.length < 2 || /^\d{1,5}(\.\d*)?$/.test(t) ? '' : t;
}

export function PriceField({
  id,
  cell,
  placeholder,
  onChange,
}: {
  id: string;
  cell: PriceCell;
  placeholder: string;
  onChange: (cell: PriceCell) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  /** The arrow keys were used, so Enter means the highlighted row even for a barcode. */
  const [moved, setMoved] = useState(false);
  const [query, setQuery] = useState('');
  /** Enter arrived before the results did, as it does from a scanner: pick when they land. */
  const [enterFor, setEnterFor] = useState('');
  const [refocus, setRefocus] = useState(false);

  const wanted = searchText(cell.text);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(wanted), wanted ? 200 : 0);
    return () => clearTimeout(timer);
  }, [wanted]);

  const search = usePriceProducts(query);
  const results = wanted && query === wanted ? search.data : undefined;

  const pick = (product: PriceProduct) => {
    setOpen(false);
    setEnterFor('');
    onChange({ text: '', product });
  };

  useEffect(() => setHighlight(0), [query]);

  useEffect(() => {
    if (!enterFor || !results || enterFor !== wanted) return;
    setEnterFor('');
    const only = onlyExact(results);
    if (only) pick(only);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enterFor, results, wanted]);

  useEffect(() => {
    if (!refocus || cell.product) return;
    setRefocus(false);
    inputRef.current?.focus();
  }, [refocus, cell.product]);

  if (cell.product) {
    const p = cell.product;
    const differs = new Set(p.shops.map((s) => s.price)).size > 1;
    return (
      <div
        role="group"
        aria-label={`Price from Inventory: ${p.name}`}
        className="border-input rounded-ui bg-paper-2/40 flex items-start gap-2 border px-3 py-2"
      >
        <div className="min-w-0 flex-1">
          <p className="text-ink tabular text-sm font-bold">
            {p.price === null ? 'No price' : formatGBP(p.price, { alwaysShowPennies: true })}
          </p>
          <p className="text-muted flex items-start gap-1 text-xs [overflow-wrap:anywhere]">
            <Link2 className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
            <span className="line-clamp-3" title={p.name}>
              {p.name}
            </span>
          </p>
          {differs ? <p className="text-muted text-xs">{shopPrices(p)}</p> : null}
          {p.retired ? (
            <div className="mt-1" title="Retired in Inventory. Its price keeps working here.">
              <StatusChip tone="warning">Retired</StatusChip>
            </div>
          ) : null}
        </div>
        <button
          type="button"
          className="text-muted hover:text-ink -mr-1 shrink-0 p-1"
          aria-label={`Unlink ${p.name}`}
          title="Unlink: keeps this price as a typed one"
          onClick={() => {
            setRefocus(true);
            onChange({ text: p.price === null ? '' : (p.price / 100).toFixed(2), product: null });
          }}
        >
          <X className="size-4" />
        </button>
      </div>
    );
  }

  const showing = open && wanted !== '';
  const usable = (results ?? []).filter((r) => r.price !== null);

  return (
    <div>
      <Input
        ref={inputRef}
        id={id}
        className="tabular"
        role="combobox"
        aria-expanded={showing}
        aria-controls={`${id}-results`}
        aria-autocomplete="list"
        autoComplete="off"
        placeholder={placeholder}
        value={cell.text}
        onFocus={(e) => {
          setOpen(true);
          e.target.select();
        }}
        onBlur={() => setOpen(false)}
        onChange={(e) => {
          setOpen(true);
          setEnterFor('');
          setHighlight(0);
          setMoved(false);
          onChange({ text: e.target.value, product: null });
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (!wanted) return;
            if (!results) return setEnterFor(wanted);
            const choice = /^\d+$/.test(wanted) && !moved ? onlyExact(results) : usable[highlight];
            if (choice) pick(choice);
          } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            if (!showing || usable.length === 0) return;
            e.preventDefault();
            setMoved(true);
            const step = e.key === 'ArrowDown' ? 1 : -1;
            setHighlight((h) => (h + step + usable.length) % usable.length);
          } else if (e.key === 'Escape' && showing) {
            // Closes the list, not the whole form.
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
          }
        }}
      />
      {showing ? (
        // As wide as the whole row of prices (its nearest positioned ancestor), so names fit.
        <div
          id={`${id}-results`}
          role="listbox"
          aria-label="Matching products"
          className="border-line bg-card absolute inset-x-0 z-20 mt-1 max-h-64 overflow-y-auto rounded-md border py-1 shadow-lg"
          onMouseDown={(e) => e.preventDefault()}
        >
          {search.isError ? (
            <p className="text-red-deep px-3 py-2 text-xs">The search didn’t load. Try again.</p>
          ) : !results ? (
            <p className="text-muted px-3 py-2 text-xs">Searching…</p>
          ) : results.length === 0 ? (
            <p className="text-muted px-3 py-2 text-xs">
              Nothing in Inventory matches “{wanted}”. You can also type an amount, like 89.99.
            </p>
          ) : (
            results.map((r) => {
              const index = usable.indexOf(r);
              return (
                <button
                  key={`${r.productId}:${r.variantId ?? ''}`}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={index === highlight}
                  disabled={index < 0}
                  onClick={() => pick(r)}
                  onMouseEnter={() => (index < 0 ? undefined : setHighlight(index))}
                  className={cn(
                    'flex w-full items-start justify-between gap-3 px-3 py-2 text-left text-sm disabled:opacity-60',
                    index >= 0 && index === highlight && 'bg-paper-2',
                  )}
                >
                  <span className="min-w-0">
                    <span className="text-ink block [overflow-wrap:anywhere]">{r.name}</span>
                    <span className="text-muted block text-xs [overflow-wrap:anywhere]">
                      {[r.barcode, shopPrices(r)].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <span className="tabular shrink-0 font-bold">
                    {r.price === null
                      ? 'No price yet'
                      : formatGBP(r.price, { alwaysShowPennies: true })}
                  </span>
                </button>
              );
            })
          )}
        </div>
      ) : null}
    </div>
  );
}

/** The one product carrying exactly this barcode; null when none does, or two do. */
function onlyExact(results: PriceProduct[]): PriceProduct | null {
  const exact = results.filter((r) => r.exact);
  return exact.length === 1 && exact[0]!.price !== null ? exact[0]! : null;
}

function shopPrices(p: PriceProduct): string {
  return p.shops
    .map((s) => `${s.name} ${formatGBP(s.price, { alwaysShowPennies: true })}`)
    .join(', ');
}
