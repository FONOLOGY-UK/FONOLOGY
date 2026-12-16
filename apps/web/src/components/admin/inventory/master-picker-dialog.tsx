'use client';

import { useDeferredValue, useMemo, useState } from 'react';
import { Check, Search } from 'lucide-react';
import {
  useAdminCategories,
  useCopyManyMasterProducts,
  useCopyMasterProduct,
  useMasterProducts,
} from '@/lib/data/hooks';
import type { AdminProduct } from '@/lib/data/types';
import { flattenTree, indentedLabel } from '@/lib/category-tree';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusChip } from '@/components/admin/status-chip';

/** How many the API sends when no category is chosen (a chosen category comes whole). */
const UNFILTERED_LIMIT = 100;
/** How many it sends of one category, those this shop lacks first. Also the most one add can take. */
const CATEGORY_LIMIT = 1000;

/**
 * "Add Product from Master List": pull a product another shop already stocks into THIS shop.
 *
 * The master list is the set of products shops share. Adding one copies its name, photos,
 * description and variants into your shop's inventory with no stock and no cost of your own —
 * you set your own price, receive your own stock, and the website then sells both shops'
 * copies as one listing. You only ever see the product itself here, never another shop's
 * price, cost or stock.
 */
export function MasterPickerDialog({
  open,
  onOpenChange,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Called with the copy of a single add, so the caller can open it to set a price and stock. It
   * only counts as added once that pop-up is saved; the caller takes it back otherwise.
   */
  onAdded: (product: AdminProduct) => void;
}) {
  const [search, setSearch] = useState('');
  const deferred = useDeferredValue(search.trim());
  const [categoryId, setCategoryId] = useState('');
  const { data: categories } = useAdminCategories();
  const categoryTree = useMemo(() => flattenTree(categories ?? []), [categories]);
  const { data, isPending, isError } = useMasterProducts(
    { search: deferred, categoryId: categoryId || undefined },
    open,
  );
  const copy = useCopyMasterProduct();
  const copyMany = useCopyManyMasterProducts();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const busy = copy.isPending || copyMany.isPending;

  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // "Select all" covers what is listed and not in this shop yet. Ticks made under another
  // category or search stay, and are counted at the bottom.
  const addable = (data ?? []).filter((item) => !item.inMyShop);
  const listedTicked = addable.filter((item) => picked.has(item.id)).length;
  const allTicked = addable.length > 0 && listedTicked === addable.length;
  const toggleAll = () =>
    setPicked((prev) => {
      const next = new Set(prev);
      for (const item of addable) {
        if (allTicked) next.delete(item.id);
        else next.add(item.id);
      }
      return next;
    });

  /** One tick opens the edit pop-up as a single add does; two or more are added straight away. */
  const addPicked = () => {
    const ids = [...picked];
    if (ids.length === 1) {
      copy.mutate(ids[0]!, {
        onSuccess: (product) => {
          onOpenChange(false);
          onAdded(product);
        },
      });
    } else if (ids.length > 1) {
      copyMany.mutate(ids, {
        onSuccess: () => {
          setPicked(new Set());
          onOpenChange(false);
        },
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(960px,94vw)] sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>Add from the master list</DialogTitle>
          <DialogDescription>
            Products other shops already stock. Adding one opens it with no stock, so you can set
            your own price and count. It is only added when you press Save. Cost and supplier start
            as the first shop has them.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_240px]">
          <div className="relative">
            <Search
              className="text-muted pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2"
              aria-hidden="true"
            />
            <Input
              autoFocus
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by name or barcode, or scan…"
              aria-label="Search the master list"
              className="pl-9"
            />
          </div>
          <Select
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            aria-label="Filter the master list by category"
          >
            <option value="">All categories</option>
            {categoryTree.map(({ category, depth }) => (
              <option key={category.id} value={category.id}>
                {indentedLabel(category.label, depth)}
              </option>
            ))}
          </Select>
        </div>

        {addable.length > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-ink flex cursor-pointer items-center gap-2 pl-2.5 text-sm font-semibold">
              <input
                type="checkbox"
                className="size-4 cursor-pointer"
                checked={allTicked}
                ref={(el) => {
                  if (el) el.indeterminate = !allTicked && listedTicked > 0;
                }}
                onChange={toggleAll}
              />
              Select all ({addable.length})
            </label>
            {!categoryId && data && data.length >= UNFILTERED_LIMIT ? (
              <p className="text-muted text-xs">
                Showing the first {UNFILTERED_LIMIT}. Choose a category to see all of it.
              </p>
            ) : null}
            {categoryId && addable.length >= CATEGORY_LIMIT ? (
              <p className="text-muted text-xs">
                Showing {CATEGORY_LIMIT} at a time. Add these, then open this again for the rest.
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="max-h-[360px] overflow-y-auto">
          {isError ? (
            <p className="text-red text-sm font-semibold">The master list didn’t load.</p>
          ) : isPending ? (
            <div className="grid gap-2">
              <Skeleton className="h-14" />
              <Skeleton className="h-14" />
              <Skeleton className="h-14" />
            </div>
          ) : data.length === 0 ? (
            <p className="text-muted py-6 text-center text-sm">
              {deferred
                ? `Nothing on the master list matches “${deferred}”.`
                : categoryId
                  ? 'Nothing on the master list in this category.'
                  : 'The master list is empty.'}
            </p>
          ) : (
            <ul className="grid grid-cols-[minmax(0,1fr)] gap-2">
              {data.map((item) => (
                <li
                  key={item.id}
                  className="border-line flex items-center justify-between gap-3 rounded-md border p-2.5"
                >
                  {item.inMyShop ? (
                    <span className="size-4 shrink-0" aria-hidden="true" />
                  ) : (
                    <input
                      type="checkbox"
                      className="size-4 shrink-0 cursor-pointer"
                      checked={picked.has(item.id)}
                      onChange={() => toggle(item.id)}
                      aria-label={`Select ${item.name}`}
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="text-ink truncate text-sm font-semibold">{item.name}</p>
                    <p className="text-muted truncate text-xs">
                      {[item.sub, item.barcode].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  {item.inMyShop ? (
                    <StatusChip tone="success">
                      <Check className="mr-1 inline size-3" aria-hidden="true" />
                      In your shop
                    </StatusChip>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        copy.mutate(item.id, {
                          onSuccess: (product) => {
                            onOpenChange(false);
                            onAdded(product);
                          },
                        })
                      }
                    >
                      Add
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        <DialogFooter className="items-center sm:justify-between">
          <p className="text-muted text-xs">
            {picked.size === 0
              ? 'Tick products, or Select all, to add several at once. They go live and wait in Unreviewed.'
              : picked.size === 1
                ? '1 selected — opens the product. It is added when you press Save.'
                : `${picked.size} selected — added straight away, live for sale, under Unreviewed.`}
          </p>
          <Button disabled={picked.size === 0 || busy} onClick={addPicked}>
            {copyMany.isPending
              ? 'Adding…'
              : picked.size > 1
                ? `Add ${picked.size} products`
                : 'Add selected'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
