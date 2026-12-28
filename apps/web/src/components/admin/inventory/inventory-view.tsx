'use client';

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import type { ColumnDef } from '@tanstack/react-table';
import {
  AlertTriangle,
  Check,
  Minus,
  Pencil,
  Plus,
  Printer,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import {
  useAdjustStock,
  useAdminCategories,
  useAdminProducts,
  useDeleteProduct,
  useDiscardUnsavedCopy,
  useEnqueuePrintJob,
  useInventorySummary,
  useRestoreProduct,
  useMarkProductReviewed,
  useMarkProductsReviewed,
  useLookupBarcode,
  useSession,
  useSetOwnInventoryPageSize,
} from '@/lib/data/hooks';
import { useBarcodeScan } from '@/lib/scanner/use-barcode-scan';
import { can } from '@/lib/permissions.config';
import { useStaffPermissions, useStaffRole } from '@/components/shared/can';
import { scanFailSound, scanOkSound } from '@/lib/scanner/scan-sound';
import type { AdminProduct } from '@/lib/data/types';
import { PRODUCT_ART } from '@/components/storefront/art';
import { formatGBP, productIsLowStock, unitMargin } from '@/lib/data/types';
import { branchIds, flattenTree, indentedLabel, pathTo } from '@/lib/category-tree';
import {
  ALL_SUPPLIERS,
  isLocalBuyIn,
  matchesSupplier,
  supplierFromValue,
  supplierNames,
  supplierValue,
  type SupplierFilter,
} from '@/lib/supplier-filter';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Select } from '@/components/ui/select';
import { toast } from '@/lib/stores/toast.store';
import { DataTable } from '@/components/admin/data-table';
import { PageHeader } from '@/components/admin/page-header';
import { RowActionsMenu, type RowAction } from '@/components/admin/row-actions-menu';
import { StatTile } from '@/components/admin/stat-tile';
import { StatusChip } from '@/components/admin/status-chip';
import { cn } from '@/lib/utils';
// Loaded on first open: the dialog (and the image cropper it pulls in) is a large chunk that most
// visits to this screen never need.
const MasterPickerDialog = dynamic(
  () => import('./master-picker-dialog').then((m) => m.MasterPickerDialog),
  { ssr: false },
);
const StockTakeDialog = dynamic(
  () => import('./stock-take-dialog').then((m) => m.StockTakeDialog),
  {
    ssr: false,
  },
);
const ProductDialog = dynamic(() => import('./product-dialog').then((m) => m.ProductDialog), {
  ssr: false,
});

/**
 * Inventory (item 7): the real stock truth — counts, cost, margin, supplier.
 * The storefront only ever shows the three-state status; the numbers live
 * here. Low-stock rows glow amber at each product's own alert threshold.
 *
 * `hideCosts` (item 8): the employee panel reuses this module without the
 * cost/margin columns — permission `costs.view` in permissions.config.ts.
 */

/** What the search box matches: anything in the row (name, supplier, barcode, category…). */
const rowMatchesSearch = (p: AdminProduct, query: string) =>
  JSON.stringify(p).toLowerCase().includes(query);

/** Until someone picks their own (0134). */
const DEFAULT_PAGE_SIZE = 25;

const isUnreviewed = (p: AdminProduct) => p.needsReview === true && p.isActive !== false;

type StockFilter = 'all' | 'low' | 'out' | 'retired' | 'unreviewed';

/**
 * `initialFilter` is passed in by the page rather than read here with
 * `useSearchParams()`.
 *
 * That hook suspends so the component can bail out of prerendering, and on a
 * prerendered route the subtree never resumed — a direct load or refresh of
 * /admin/inventory sat on skeletons forever, and because the suspension
 * happened on the FIRST hook, `useAdminProducts()` below never ran, so no
 * request was ever made. In-app navigation worked, which is why it went
 * unnoticed. The page is a server component and already has the search
 * params; handing them down as a prop means nothing suspends at all.
 */
export function InventoryView({
  hideCosts: hideCostsProp = false,
  initialFilter = 'all',
}: { hideCosts?: boolean; initialFilter?: StockFilter } = {}) {
  // The server only sends cost prices to people holding costs.view, so hide the columns for
  // anyone without it as well as where the page asks for it (the employee panel).
  const role = useStaffRole('employee');
  const permissions = useStaffPermissions();
  const hideCosts = hideCostsProp || !can(role, 'costs.view', permissions);
  const { data: products, isPending, isError, refetch } = useAdminProducts();
  // 0079 — whole-catalogue totals, this tab only. Deliberately its own query
  // rather than derived from `products` above: product_variants isn't in
  // that list at all (see the hook's own comment), so summing here would
  // silently under-count every variant-enabled product.
  const { data: inventorySummary, isPending: summaryPending } = useInventorySummary();
  const { mutate: adjustStock } = useAdjustStock();
  const deleteProduct = useDeleteProduct();
  const { mutate: restoreProduct, isPending: restoring } = useRestoreProduct();
  const { mutate: markReviewed, isPending: marking } = useMarkProductReviewed();
  const markManyReviewed = useMarkProductsReviewed();
  const discardCopy = useDiscardUnsavedCopy();
  const { data: categories } = useAdminCategories();
  const { mutate: enqueuePrint, isPending: printing } = useEnqueuePrintJob();

  const [filter, setFilter] = useState<StockFilter>(initialFilter);
  const [categoryId, setCategoryId] = useState('');
  const [supplier, setSupplier] = useState<SupplierFilter>(ALL_SUPPLIERS);
  const [stockTakeOpen, setStockTakeOpen] = useState(false);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<AdminProduct | null>(null);
  // A single master-list add whose pop-up has not been saved yet. Saving keeps it; closing the
  // pop-up without saving takes it back.
  const freshCopy = useRef<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [masterOpen, setMasterOpen] = useState(false);
  // Stays mounted after the first open, so closing it keeps its exit animation.
  const [dialogMounted, setDialogMounted] = useState(false);
  useEffect(() => {
    if (dialogOpen) setDialogMounted(true);
  }, [dialogOpen]);
  const [deleting, setDeleting] = useState<AdminProduct | null>(null);

  /* ---- barcode scanning ---------------------------------------------------
     Here a scan filters the table to the scanned product rather than adding
     it to anything — same capture mechanism, different destination. */
  const [search, setSearch] = useState('');
  // Rows per page belong to the person, not the PC (Dec 2026 #11): saved on their account. The
  // choice shows at once, and only for whoever made it, as the till's PIN swaps people in place.
  const { data: session } = useSession();
  const savePageSize = useSetOwnInventoryPageSize();
  const [chosenSize, setChosenSize] = useState<{ by: string; size: number } | null>(null);
  const me = session?.id ?? '';
  const pageSize =
    (chosenSize?.by === me ? chosenSize.size : session?.inventoryPageSize) ?? DEFAULT_PAGE_SIZE;
  const choosePageSize = (size: number) => {
    setChosenSize({ by: me, size });
    savePageSize.mutate(size, {
      onError: () => toast('Your page size was not saved. Choose it again.'),
    });
  };
  const [scanResult, setScanResult] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);

  const lookupBarcode = useLookupBarcode();
  const lookupRef = useRef(lookupBarcode.mutateAsync);
  lookupRef.current = lookupBarcode.mutateAsync;

  const onScan = useCallback(async (code: string) => {
    const barcode = code.trim();
    if (!barcode) return;
    try {
      const product = await lookupRef.current(barcode);
      if (!product) {
        // Leave the table alone on a miss: filtering to a barcode that
        // matches nothing would empty the screen and read as "the inventory
        // is gone" rather than "that code is unknown".
        setScanResult({ tone: 'bad', text: `No product has barcode ${barcode}` });
        scanFailSound();
        return;
      }
      // Filter by name, not barcode — a product whose barcode is missing from
      // the row's rendered text would otherwise filter to nothing despite
      // having just been found.
      setSearch(product.name);
      setScanResult({ tone: 'ok', text: `Found ${product.name}` });
      scanOkSound();
    } catch {
      setScanResult({ tone: 'bad', text: `Couldn’t look up ${barcode} — check the connection` });
      scanFailSound();
    }
  }, []);

  // Off while the product or delete dialog is open — the hook also refuses
  // while any dialog is up, this makes the intent explicit at the call site.
  useBarcodeScan((code) => void onScan(code), {
    enabled: !dialogOpen && deleting === null,
  });

  useEffect(() => {
    if (scanResult?.tone !== 'ok') return;
    const timer = setTimeout(() => setScanResult(null), 2600);
    return () => clearTimeout(timer);
  }, [scanResult]);

  /**
   * "Delete" on a product DEACTIVATES it (`is_active: false`) — it never
   * hard-deletes, because a product with sale history can't be removed and
   * an owner-managed catalogue shouldn't lose rows silently. See the DELETE
   * route in admin.routes.ts.
   *
   * This list showed retired products identically to live ones, so deleting
   * something appeared to do nothing: it vanished from the storefront (which
   * filters on is_active) while sitting unchanged in the till's inventory.
   * Reported during Step 4 click-testing as "it said deleted but I can still
   * see it".
   *
   * So retired rows now leave the working views entirely and get their own
   * chip. They stay reachable — retiring is reversible by editing the
   * product — but "All" means all the stock you can actually sell.
   *
   * `isActive` is optional in the schema, so
   * only an explicit `false` counts as retired.
   */
  const isRetired = (p: AdminProduct) => p.isActive === false;

  // Bulk-added from the master list and not yet ticked off (0129): live for sale, but kept out of
  // the working views until staff have checked them, so they cannot be missed.
  // The category and supplier filters apply to every tab, counts included.
  const categoryTree = useMemo(() => flattenTree(categories ?? []), [categories]);
  const suppliers = useMemo(() => supplierNames(products ?? []), [products]);
  const hasLocalBuyIns = useMemo(() => (products ?? []).some(isLocalBuyIn), [products]);
  const narrowed = useMemo(() => {
    if (!products) return products;
    const branch = categoryId ? branchIds(categories ?? [], categoryId) : null;
    return products.filter(
      (p) =>
        (!branch || (p.categoryId != null && branch.has(p.categoryId))) &&
        matchesSupplier(p, supplier),
    );
  }, [products, categories, categoryId, supplier]);
  const isNarrowed = categoryId !== '' || supplier.kind !== 'all';
  const live = useMemo(
    () => narrowed?.filter((p) => !isRetired(p) && !isUnreviewed(p)),
    [narrowed],
  );

  const lowCount = live?.filter((p) => productIsLowStock(p)).length ?? 0;
  const outCount = live?.filter((p) => p.stockQty === 0).length ?? 0;
  const retiredCount = narrowed?.filter(isRetired).length ?? 0;
  const unreviewedCount = narrowed?.filter(isUnreviewed).length ?? 0;
  // The list follows the box a moment later (see DataTable), so typing never waits for it.
  const listSearch = useDeferredValue(search);
  const searching = listSearch.trim() !== '';

  const filtered = useMemo(() => {
    if (!narrowed || !live) return undefined;
    if (filter === 'low') return live.filter((p) => productIsLowStock(p));
    if (filter === 'out') return live.filter((p) => p.stockQty === 0);
    if (filter === 'retired') return narrowed.filter(isRetired);
    if (filter === 'unreviewed') return narrowed.filter(isUnreviewed);
    // A search under All covers Unreviewed too, so a product waiting there is never "missing".
    return searching ? narrowed.filter((p) => !isRetired(p)) : live;
  }, [narrowed, live, filter, searching]);

  // Everything the Unreviewed tab shows, on every page of it — what "Select all" covers. Uses the
  // table's own match so the two always agree.
  const unreviewedShown = useMemo(() => {
    if (filter !== 'unreviewed' || !filtered) return [];
    const query = listSearch.trim().toLowerCase();
    return query ? filtered.filter((p) => rowMatchesSearch(p, query)) : filtered;
  }, [filter, filtered, listSearch]);
  // Ticks only count while their product is on show, so nothing moves that staff cannot see.
  const tickedShown = useMemo(
    () => unreviewedShown.filter((p) => ticked.has(p.id)),
    [unreviewedShown, ticked],
  );
  const allTicked = unreviewedShown.length > 0 && tickedShown.length === unreviewedShown.length;

  const columns = useMemo<ColumnDef<AdminProduct>[]>(
    () => [
      ...(filter === 'unreviewed'
        ? ([
            {
              id: 'tick',
              header: '',
              enableSorting: false,
              cell: ({ row }) => (
                <input
                  type="checkbox"
                  className="-ml-1 -mr-3 block size-4 cursor-pointer"
                  checked={ticked.has(row.original.id)}
                  onChange={() =>
                    setTicked((prev) => {
                      const next = new Set(prev);
                      if (next.has(row.original.id)) next.delete(row.original.id);
                      else next.add(row.original.id);
                      return next;
                    })
                  }
                  aria-label={`Select ${row.original.name}`}
                />
              ),
            },
          ] satisfies ColumnDef<AdminProduct>[])
        : []),
      {
        accessorKey: 'name',
        header: 'Product',
        cell: ({ row }) => {
          const p = row.original;
          return (
            <div className="flex items-center gap-2.5">
              <span
                className="admin-art bg-paper-2/60 size-9 shrink-0 rounded-md p-1"
                dangerouslySetInnerHTML={{ __html: PRODUCT_ART[p.art] ?? '' }}
                aria-hidden="true"
              />
              <div>
                <p className="text-ink font-semibold">
                  {p.name}
                  {isRetired(p) ? (
                    <StatusChip tone="neutral" className="ml-1.5">
                      Retired
                    </StatusChip>
                  ) : null}
                  {filter === 'all' && isUnreviewed(p) ? (
                    <StatusChip tone="warning" className="ml-1.5">
                      Unreviewed
                    </StatusChip>
                  ) : null}
                  {p.masterProductId == null ? (
                    <StatusChip tone="neutral" className="ml-1.5">
                      Till only
                    </StatusChip>
                  ) : null}
                </p>
                <p className="text-muted text-xs">{p.sub}</p>
              </div>
            </div>
          );
        },
      },
      {
        accessorKey: 'category',
        header: 'Category',
        cell: ({ row }) => {
          const p = row.original;
          return (
            <span className="capitalize">
              {p.category === 'plates' ? 'Plates' : p.category}
              {p.kind === 'vape' ? (
                <span className="text-muted ml-1 text-[10px] font-bold uppercase">in-store</span>
              ) : null}
            </span>
          );
        },
      },
      {
        accessorKey: 'price',
        header: 'Price',
        cell: ({ getValue }) => <span className="tabular">{formatGBP(getValue<number>())}</span>,
      },
      ...(hideCosts
        ? []
        : ([
            {
              accessorKey: 'costPrice',
              header: 'Cost',
              // A variation product has no cost of its own — each variation does.
              cell: ({ row, getValue }) =>
                row.original.hasVariants ? (
                  <span className="text-muted text-xs">Varies</span>
                ) : (
                  <span className="tabular text-muted">{formatGBP(getValue<number>())}</span>
                ),
            },
            {
              id: 'margin',
              header: 'Margin',
              accessorFn: (p) => (p.hasVariants ? -1 : unitMargin(p.price, p.costPrice)),
              cell: ({ row, getValue }) =>
                row.original.hasVariants ? (
                  <span className="text-muted text-xs">—</span>
                ) : (
                  <span className="tabular">{Math.round(getValue<number>() * 100)}%</span>
                ),
            },
          ] satisfies ColumnDef<AdminProduct>[])),
      {
        accessorKey: 'stockQty',
        header: 'Stock',
        cell: ({ row }) => {
          const p = row.original;
          // A variation product's stock is its variations' total: counted (and changed) per
          // variation in the product's own screen, never with +/- on the placeholder.
          if (p.hasVariants) {
            return (
              <span className="tabular text-[13px] font-bold">
                {p.stockQty}
                <span className="text-muted ml-1.5 text-[11px] font-medium">
                  across {p.variationCount ?? 0} variation{p.variationCount === 1 ? '' : 's'}
                </span>
                {/* Each variation needs its own barcode to scan at the till — set in Edit. */}
                {p.variationsWithoutBarcode ? (
                  <span className="text-red-deep block text-[11px] font-semibold">
                    {p.variationsWithoutBarcode} without a barcode
                  </span>
                ) : null}
              </span>
            );
          }
          return (
            <div
              className="border-line bg-paper inline-flex items-center rounded-md border"
              onClick={(e) => e.stopPropagation()}
            >
              <StepButton
                label={`One less ${p.name}`}
                disabled={p.stockQty === 0}
                onClick={() => adjustStock({ id: p.id, delta: -1 })}
              >
                <Minus className="size-3.5" aria-hidden="true" />
              </StepButton>
              <span
                className={cn(
                  'tabular min-w-[34px] px-1 text-center text-[13px] font-bold',
                  p.stockQty === 0
                    ? 'text-red-deep'
                    : productIsLowStock(p)
                      ? 'text-warning'
                      : 'text-ink',
                )}
              >
                {p.stockQty}
              </span>
              <StepButton
                label={`One more ${p.name}`}
                onClick={() => adjustStock({ id: p.id, delta: 1 })}
              >
                <Plus className="size-3.5" aria-hidden="true" />
              </StepButton>
            </div>
          );
        },
      },
      {
        id: 'status',
        header: 'Status',
        accessorFn: (p) => p.stockStatus,
        cell: ({ row }) => {
          const p = row.original;
          if (p.stockQty === 0 && p.stockStatus === 'restocking') {
            return <StatusChip tone="accent">Restocking</StatusChip>;
          }
          if (p.stockQty === 0) return <StatusChip tone="danger">Out</StatusChip>;
          if (productIsLowStock(p)) {
            return <StatusChip tone="warning">Low</StatusChip>;
          }
          return <StatusChip tone="success">In stock</StatusChip>;
        },
      },
      {
        accessorKey: 'supplier',
        header: 'Supplier',
        cell: ({ row }) => {
          const p = row.original;
          // No supplier and no signed form means nobody has filled it in, not a local purchase.
          if (isLocalBuyIn(p)) {
            return (
              <StatusChip tone="neutral" className="normal-case">
                Local buy-in
              </StatusChip>
            );
          }
          return <span className="text-muted">{p.supplier ?? 'Not set'}</span>;
        },
      },
      {
        id: 'actions',
        header: '',
        enableSorting: false,
        cell: ({ row }) => {
          const p = row.original;
          // Round 5 #11: this used to be up to three individual icon
          // buttons crammed into one cell (shelf label, only offered when
          // the product actually has a barcode — the label's whole job is
          // to be scannable at the till, and one with no symbol on it is a
          // price tag that makes staff type the name in by hand, the API
          // refuses it too; Edit; Restore-or-Delete). One 3-dot menu now.
          const actions: RowAction[] = [];
          if (p.barcode) {
            actions.push({
              label: 'Print shelf label',
              icon: <Printer />,
              disabled: printing,
              onClick: () =>
                enqueuePrint({
                  kind: 'shelf_label',
                  entityId: p.id,
                  dedupeKey: `shelf-label-${p.id}-${Date.now()}`,
                }),
            });
          }
          actions.push({
            label: 'Edit',
            icon: <Pencil />,
            onClick: () => {
              setEditing(p);
              setDialogOpen(true);
            },
          });
          // Round 4 #BUG-10: a retired product gets Restore instead of
          // Delete — Delete on an already-retired row was a confusing
          // no-op (it just re-sets is_active: false, which is already
          // true), and there was no way at all to bring one back.
          if (isRetired(p)) {
            actions.push({
              label: 'Restore',
              icon: <RotateCcw />,
              disabled: restoring,
              onClick: () => restoreProduct(p.id),
            });
          } else {
            actions.push({
              label: 'Delete',
              icon: <Trash2 />,
              tone: 'danger',
              onClick: () => setDeleting(p),
            });
          }
          return (
            <div
              className="flex items-center justify-end gap-1"
              onClick={(e) => e.stopPropagation()}
            >
              {p.needsReview ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={marking}
                  onClick={() => markReviewed(p.id)}
                  aria-label={`Mark ${p.name} as reviewed`}
                  title="Mark as reviewed — moves it into Inventory"
                >
                  <Check className="size-4" aria-hidden="true" />
                </Button>
              ) : null}
              <RowActionsMenu actions={actions} srLabel={`Actions for ${p.name}`} />
            </div>
          );
        },
      },
    ],
    [
      adjustStock,
      enqueuePrint,
      printing,
      filter,
      hideCosts,
      markReviewed,
      marking,
      restoreProduct,
      restoring,
      ticked,
    ],
  );

  return (
    <div>
      <PageHeader
        eyebrow="Catalogue"
        title="Inventory"
        description="Counts and costs live here — customers only ever see in stock / out of stock. Each product carries its own low-stock alert."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setStockTakeOpen(true)}>
              <Printer aria-hidden="true" />
              Stock Take
            </Button>
            <Button variant="outline" onClick={() => setMasterOpen(true)}>
              Add from master list
            </Button>
            <Button
              onClick={() => {
                setEditing(null);
                setDialogOpen(true);
              }}
            >
              <Plus aria-hidden="true" />
              Add product
            </Button>
          </div>
        }
      />

      {/* 0079 — total stock and total inventory value, this tab only. Cost
        basis (not retail), whole catalogue (not the active filter/search),
        every unit on hand counted including retired lines and in_store_only
        stock — see inventory_summary()'s own comment for the exact rule and
        why it deliberately differs from the low/out counts above.

        The value tile is behind `hideCosts`: it is a cost figure, and the
        employee panel reuses this module precisely to keep cost out of
        sight (permission `costs.view`). A whole-catalogue total is if
        anything the most sensitive cost number on the screen — hiding the
        Cost column while printing the sum of it would defeat the point.
        The unit count carries no cost and stays for everyone. */}
      <div className={cn('mb-6 grid gap-3', hideCosts ? 'sm:grid-cols-1' : 'sm:grid-cols-2')}>
        <StatTile
          label="Total stock"
          value={inventorySummary ? inventorySummary.totalStock.toLocaleString('en-GB') : '—'}
          sub={
            inventorySummary && inventorySummary.retiredStock > 0
              ? `units on hand, whole catalogue — ${inventorySummary.retiredStock.toLocaleString('en-GB')} on retired lines`
              : 'units on hand, whole catalogue'
          }
          isLoading={summaryPending}
        />
        {hideCosts ? null : (
          <StatTile
            label="Inventory value"
            value={inventorySummary ? formatGBP(inventorySummary.totalValuePence) : '—'}
            sub={
              inventorySummary && inventorySummary.retiredValuePence > 0
                ? `at cost, whole catalogue — ${formatGBP(inventorySummary.retiredValuePence)} on retired lines`
                : 'at cost, whole catalogue'
            }
            isLoading={summaryPending}
          />
        )}
      </div>

      {scanResult ? (
        <div
          role="status"
          aria-live="polite"
          className={cn(
            'mb-3 flex items-center gap-2 rounded-md border px-3 py-2.5 text-sm font-semibold',
            scanResult.tone === 'ok'
              ? 'border-green-600/30 bg-green-50 text-green-900'
              : 'border-red-deep/30 text-red-deep bg-red-50',
          )}
        >
          {scanResult.tone === 'ok' ? (
            <Check className="size-4 shrink-0" aria-hidden="true" />
          ) : (
            <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
          )}
          <span className="min-w-0 flex-1">{scanResult.text}</span>
          <button
            type="button"
            onClick={() => setScanResult(null)}
            className="text-muted hover:text-ink p-0.5"
            aria-label="Dismiss scan message"
          >
            <X className="size-4" />
          </button>
        </div>
      ) : null}

      <DataTable
        data={filtered}
        columns={columns}
        isLoading={isPending}
        isError={isError}
        errorMessage="The inventory didn’t load."
        onRetry={() => refetch()}
        search={search}
        onSearchChange={setSearch}
        globalFilterFn={rowMatchesSearch}
        resetKey={`${filter}:${categoryId}:${supplierValue(supplier)}`}
        searchPlaceholder="Search product, supplier, barcode…"
        pageSize={pageSize}
        onPageSizeChange={choosePageSize}
        empty={{
          title: filter === 'all' && !isNarrowed ? 'No products yet' : 'Nothing here',
          description: isNarrowed
            ? 'Nothing on this tab matches the category and supplier chosen.'
            : filter === 'all'
              ? 'Add the first product to stock the shop.'
              : filter === 'low'
                ? 'Nothing is running low. Nice.'
                : filter === 'out'
                  ? 'Nothing is out of stock.'
                  : filter === 'unreviewed'
                    ? 'Nothing is waiting for review.'
                    : 'Nothing has been retired.',
        }}
        toolbar={
          <>
            <div className="w-56 max-w-full">
              <Select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                aria-label="Filter by category"
                className="h-9"
              >
                <option value="">All categories</option>
                {categoryTree.map(({ category, depth }) => (
                  <option key={category.id} value={category.id}>
                    {indentedLabel(category.label, depth)}
                  </option>
                ))}
              </Select>
            </div>
            <div className="w-56 max-w-full">
              <Select
                value={supplierValue(supplier)}
                onChange={(e) => setSupplier(supplierFromValue(e.target.value))}
                aria-label="Filter by supplier"
                className="h-9"
              >
                <option value="">All suppliers</option>
                <option value="none">No supplier set</option>
                {hasLocalBuyIns ? <option value="local">Local buy-in</option> : null}
                {suppliers.map((name) => (
                  <option key={name} value={supplierValue({ kind: 'name', name })}>
                    {name}
                  </option>
                ))}
              </Select>
            </div>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Stock filter">
              <FilterChip active={filter === 'all'} onClick={() => setFilter('all')}>
                All {live ? `· ${live.length}` : ''}
              </FilterChip>
              <FilterChip
                active={filter === 'low'}
                onClick={() => setFilter('low')}
                warn={lowCount > 0}
              >
                Low {lowCount > 0 ? `· ${lowCount}` : ''}
              </FilterChip>
              <FilterChip
                active={filter === 'out'}
                onClick={() => setFilter('out')}
                warn={outCount > 0}
              >
                Out {outCount > 0 ? `· ${outCount}` : ''}
              </FilterChip>
              {/* Master-list products added several at a time wait here until ticked off (0129). */}
              {unreviewedCount > 0 || filter === 'unreviewed' ? (
                <FilterChip
                  active={filter === 'unreviewed'}
                  onClick={() => setFilter('unreviewed')}
                  warn={unreviewedCount > 0}
                >
                  Unreviewed {unreviewedCount > 0 ? `· ${unreviewedCount}` : ''}
                </FilterChip>
              ) : null}
              {/* Only worth showing once something has actually been retired. */}
              {retiredCount > 0 || filter === 'retired' ? (
                <FilterChip active={filter === 'retired'} onClick={() => setFilter('retired')}>
                  Retired · {retiredCount}
                </FilterChip>
              ) : null}
            </div>
            {filter === 'unreviewed' && unreviewedShown.length > 0 ? (
              <div className="flex basis-full flex-wrap items-center gap-3">
                <label className="text-ink flex cursor-pointer items-center gap-2 text-sm font-semibold">
                  <input
                    type="checkbox"
                    className="size-4 cursor-pointer"
                    checked={allTicked}
                    ref={(el) => {
                      if (el) el.indeterminate = !allTicked && tickedShown.length > 0;
                    }}
                    onChange={() =>
                      setTicked(allTicked ? new Set() : new Set(unreviewedShown.map((p) => p.id)))
                    }
                  />
                  Select all ({unreviewedShown.length})
                </label>
                <Button
                  size="sm"
                  disabled={tickedShown.length === 0 || markManyReviewed.isPending}
                  onClick={() =>
                    markManyReviewed.mutate(
                      tickedShown.map((p) => p.id),
                      { onSuccess: () => setTicked(new Set()) },
                    )
                  }
                >
                  {markManyReviewed.isPending
                    ? 'Moving…'
                    : tickedShown.length > 0
                      ? `Move ${tickedShown.length} to Inventory`
                      : 'Move to Inventory'}
                </Button>
              </div>
            ) : null}
          </>
        }
        rowClassName={(p) =>
          p.stockQty === 0 ? 'bg-red-tint/30' : productIsLowStock(p) ? 'bg-warning/5' : undefined
        }
      />

      {stockTakeOpen ? (
        <StockTakeDialog
          open={stockTakeOpen}
          onOpenChange={setStockTakeOpen}
          categoryId={categoryId}
          categoryLabel={
            categoryId
              ? pathTo(categories ?? [], categoryId)
                  .map((c) => c.label)
                  .join(' › ')
              : null
          }
          supplier={supplier}
        />
      ) : null}
      {masterOpen ? (
        <MasterPickerDialog
          open={masterOpen}
          onOpenChange={setMasterOpen}
          onAdded={(product) => {
            freshCopy.current = product.id;
            setEditing(product);
            setDialogOpen(true);
          }}
        />
      ) : null}

      {dialogOpen || dialogMounted ? (
        <ProductDialog
          open={dialogOpen}
          onOpenChange={(open) => {
            setDialogOpen(open);
            if (open || !freshCopy.current) return;
            discardCopy.mutate(freshCopy.current);
            freshCopy.current = null;
          }}
          onSaved={() => {
            if (!freshCopy.current) return;
            markReviewed(freshCopy.current);
            freshCopy.current = null;
          }}
          product={editing}
        />
      ) : null}

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => (open ? undefined : setDeleting(null))}
        title="Delete this product?"
        description={
          deleting
            ? `${deleting.name} comes off the shop and the admin catalogue. This can't be undone here.`
            : undefined
        }
        confirmLabel="Delete product"
        destructive
        loading={deleteProduct.isPending}
        onConfirm={() => {
          if (!deleting) return;
          deleteProduct.mutate(deleting.id, { onSuccess: () => setDeleting(null) });
        }}
      />
    </div>
  );
}

function StepButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className="text-muted hover:text-ink px-1.5 py-1.5 transition-colors duration-150 disabled:opacity-30"
    >
      {children}
    </button>
  );
}

function FilterChip({
  active,
  warn,
  onClick,
  children,
}: {
  active: boolean;
  warn?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'tabular rounded-md px-2.5 py-1.5 text-xs font-bold transition-colors duration-150',
        active
          ? 'bg-ink text-bone'
          : warn
            ? 'bg-warning/10 text-warning hover:text-ink'
            : 'bg-paper-2 text-muted hover:text-ink',
      )}
    >
      {children}
    </button>
  );
}
