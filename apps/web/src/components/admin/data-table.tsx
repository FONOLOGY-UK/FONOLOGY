'use client';

import { memo, useDeferredValue, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type Row,
  type SortingState,
  type Updater,
} from '@tanstack/react-table';
import { AlertTriangle, ArrowUpDown, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/shared/empty-state';
import { cn } from '@/lib/utils';
import { useShopSelection } from '@/lib/stores/shop.store';

/** The page sizes a list can offer; 0 = All. */
const PAGE_SIZES = [10, 25, 50, 100, 0];
/** "All", as a number the table's paging arithmetic can use. */
const ALL_ROWS = 1_000_000;

/**
 * THE admin table. Every list in the back office renders through this one
 * component so loading skeletons, error+retry, empty states, search, sort and
 * pagination behave identically everywhere (item 7 requirement). Dense but
 * readable: 13px rows, uppercase micro-headers, tabular numerals.
 *
 * Press "/" to jump to the search box.
 */
export function DataTable<TData>({
  data,
  columns,
  isLoading,
  isError,
  errorMessage,
  onRetry,
  searchable = true,
  searchPlaceholder = 'Search…',
  globalFilterFn,
  empty,
  toolbar,
  pageSize: pageSizeProp = 10,
  onPageSizeChange,
  onRowClick,
  rowClassName,
  search,
  onSearchChange,
  resetKey,
  server,
}: {
  data: TData[] | undefined;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  columns: ColumnDef<TData, any>[];
  isLoading: boolean;
  isError: boolean;
  errorMessage?: string;
  onRetry?: () => void;
  searchable?: boolean;
  searchPlaceholder?: string;
  /** Row-level predicate for the search box (default: JSON text match). */
  globalFilterFn?: (row: TData, query: string) => boolean;
  empty: { title: string; description?: string; action?: ReactNode };
  /** Filter chips etc., rendered beside the search box. */
  toolbar?: ReactNode;
  /** Rows per page; 0 = all of them. */
  pageSize?: number;
  /** Pass it to offer the "Per page" choice in the footer; the caller remembers the answer. */
  onPageSizeChange?: (pageSize: number) => void;
  onRowClick?: (row: TData) => void;
  rowClassName?: (row: TData) => string | undefined;
  /**
   * Optional controlled search. Omit both and the table owns its own search
   * state exactly as before — every existing caller is unaffected. Pass both
   * to drive the box from outside, which is how a barcode scan filters the
   * table to the scanned product.
   */
  search?: string;
  onSearchChange?: (value: string) => void;
  /** Which list is showing (a tab, a category). When it changes the table goes back to page 1. */
  resetKey?: string;
  /**
   * Server paging: the rows in `data` are ONE page of a longer list the server holds. The table
   * stops filtering and paging them itself — search and filters are the caller's to send to the
   * API — and the footer pages by asking for another page. `total` is the size of the whole
   * filtered list.
   */
  server?: { total: number; pageIndex: number; onPageChange: (pageIndex: number) => void };
}) {
  const [sorting, setSorting] = useState<SortingState>([]);
  const [internalFilter, setInternalFilter] = useState('');
  const pageSize = pageSizeProp || ALL_ROWS;
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize });
  const searchRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const shopSelection = useShopSelection((s) => s.selected);

  // Controlled when the caller supplies both props, uncontrolled otherwise.
  const isControlled = search !== undefined && onSearchChange !== undefined;
  const typedFilter = isControlled ? search : internalFilter;
  // The box shows each letter at once and the list catches up after it: with "All" chosen there can
  // be thousands of rows, and typing must not wait for them.
  const globalFilter = useDeferredValue(typedFilter);
  const setGlobalFilter = isControlled ? onSearchChange : setInternalFilter;

  // "/" focuses search — unless the user is already typing somewhere.
  useEffect(() => {
    if (!searchable) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/') return;
      const target = e.target as HTMLElement;
      if (target.closest('input, textarea, select, [contenteditable="true"]')) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [searchable]);

  // Bug fix (inventory +/- pagination reset): TanStack Table's
  // autoResetPageIndex defaults to true, which snaps pageIndex back to 0 the
  // instant the `data` array gets a new reference — exactly what every
  // optimistic mutation does (useAdjustStock's setQueryData runs a fresh
  // .map()). That made a single +/- click on page 2/3 kick the admin back to
  // page 1. Pagination is now controlled state we own, reset only when the
  // thing the user actually expects a reset from (the search query) changes
  // — not on every data update.
  const table = useReactTable({
    data: data ?? [],
    columns,
    state: {
      sorting,
      globalFilter,
      pagination: { pageIndex: server ? server.pageIndex : pagination.pageIndex, pageSize },
    },
    manualPagination: !!server,
    manualFiltering: !!server,
    pageCount: server ? Math.max(1, Math.ceil(server.total / pageSize)) : undefined,
    onSortingChange: setSorting,
    onPaginationChange: setPagination,
    autoResetPageIndex: false,
    // TanStack hands back either a value or an updater function; the
    // controlled callback only takes a value, so resolve it here.
    onGlobalFilterChange: (updater: Updater<string>) =>
      setGlobalFilter(typeof updater === 'function' ? updater(typedFilter) : updater),
    globalFilterFn: (row: Row<TData>, _columnId, value: string) => {
      const query = value.trim().toLowerCase();
      if (!query) return true;
      if (globalFilterFn) return globalFilterFn(row.original, query);
      return JSON.stringify(row.original).toLowerCase().includes(query);
    },
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
  });

  // The one place we DO want a reset: a new search narrows/widens the result
  // set, so staying on page 3 of a 1-row result would just show "no rows".
  useEffect(() => {
    setPagination((p) => (p.pageIndex === 0 ? p : { ...p, pageIndex: 0 }));
    if (server && server.pageIndex !== 0) server.onPageChange(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [globalFilter]);

  // Switching shop (top-left "Viewing"), tab, category or page size is a different list: start it on page 1.
  // The first run is skipped so a page opened mid-list is not touched.
  const listKey = `${shopSelection ?? ''}|${resetKey ?? ''}|${pageSize}`;
  const lastList = useRef(listKey);
  useEffect(() => {
    if (lastList.current === listKey) return;
    lastList.current = listKey;
    setPagination((p) => (p.pageIndex === 0 ? p : { ...p, pageIndex: 0 }));
    if (server && server.pageIndex !== 0) server.onPageChange(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listKey]);

  // A new page starts at the top of the screen, not where the last one was scrolled to. The window
  // scrolls in admin; any scrolling box around the table (the till) goes back to its top too.
  const toTop = () => {
    for (let el = rootRef.current?.parentElement; el; el = el.parentElement) {
      if (el.scrollTop > 0 && /(auto|scroll)/.test(getComputedStyle(el).overflowY))
        el.scrollTop = 0;
    }
    window.scrollTo({ top: 0 });
  };
  const goToPage = (next: number) => {
    if (server) server.onPageChange(next);
    else table.setPageIndex(next);
    toTop();
  };

  const rows = table.getRowModel().rows;
  const filteredCount = server ? server.total : table.getFilteredRowModel().rows.length;
  const pageIndex = server ? server.pageIndex : table.getState().pagination.pageIndex;
  const rangeStart = filteredCount === 0 ? 0 : pageIndex * pageSize + 1;
  const rangeEnd = Math.min(filteredCount, (pageIndex + 1) * pageSize);

  return (
    <div ref={rootRef} className="bg-card border-line rounded-lg border">
      {(searchable || toolbar) && (
        <div className="border-line flex flex-wrap items-center gap-2 border-b p-3">
          {searchable && (
            <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
              <Search
                className="text-muted pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2"
                aria-hidden="true"
              />
              <Input
                ref={searchRef}
                value={typedFilter}
                onChange={(e) => setGlobalFilter(e.target.value)}
                placeholder={searchPlaceholder}
                className="h-9 pl-9"
                aria-label={searchPlaceholder}
              />
              {/* BUG-15-followup #5: the "/" hint badge is gone — the shortcut
                  itself (the keydown handler above) is unchanged and still
                  focuses this box. */}
            </div>
          )}
          {toolbar}
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead>
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id} className="border-line border-b">
                {headerGroup.headers.map((header) => {
                  const sortable = header.column.getCanSort();
                  const dir = header.column.getIsSorted();
                  return (
                    <th
                      key={header.id}
                      className="text-muted px-2 py-2.5 text-left text-[11px] font-bold uppercase tracking-[0.1em]"
                    >
                      {header.isPlaceholder ? null : sortable ? (
                        <button
                          className={cn(
                            'hover:text-ink inline-flex items-center gap-1 transition-colors',
                            dir && 'text-ink',
                          )}
                          onClick={header.column.getToggleSortingHandler()}
                          title="Sort"
                        >
                          {flexRender(header.column.columnDef.header, header.getContext())}
                          <ArrowUpDown
                            className={cn('size-3', dir ? 'opacity-100' : 'opacity-40')}
                            aria-hidden="true"
                          />
                          {dir ? (
                            <span className="sr-only">
                              sorted {dir === 'asc' ? 'ascending' : 'descending'}
                            </span>
                          ) : null}
                        </button>
                      ) : (
                        flexRender(header.column.columnDef.header, header.getContext())
                      )}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {isLoading ? (
              Array.from({ length: 6 }).map((_, i) => (
                <tr key={i} className="border-line border-b last:border-0">
                  {columns.map((_col, j) => (
                    <td key={j} className="px-2 py-3">
                      <Skeleton className="h-4 w-full max-w-[120px]" />
                    </td>
                  ))}
                </tr>
              ))
            ) : isError ? (
              <tr>
                <td colSpan={columns.length}>
                  <div className="flex flex-col items-center gap-3 px-4 py-12 text-center">
                    <AlertTriangle className="text-red-deep size-6" aria-hidden="true" />
                    <p className="text-ink text-sm font-semibold">
                      {errorMessage ?? 'This list didn’t load.'}
                    </p>
                    {onRetry ? (
                      <Button variant="outline" size="sm" onClick={onRetry}>
                        Try again
                      </Button>
                    ) : null}
                  </div>
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length}>
                  {globalFilter ? (
                    <EmptyState
                      title="No matches"
                      description={`Nothing matches “${globalFilter}”. Try a different search.`}
                      className="py-12"
                    />
                  ) : (
                    <EmptyState
                      title={empty.title}
                      description={empty.description}
                      action={empty.action}
                      className="py-12"
                    />
                  )}
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <BodyRow
                  key={row.id}
                  row={row}
                  original={row.original}
                  columns={columns}
                  onRowClick={onRowClick}
                  className={rowClassName?.(row.original)}
                />
              ))
            )}
          </tbody>
        </table>
      </div>

      {!isLoading &&
      !isError &&
      (filteredCount > pageSize || (onPageSizeChange && filteredCount > 0)) ? (
        <div className="border-line flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2">
          <p className="text-muted tabular text-xs">
            {rangeStart}–{rangeEnd} of {filteredCount}
          </p>
          <div className="flex items-center gap-1">
            {onPageSizeChange ? (
              <label className="text-muted mr-2 flex items-center gap-2 text-xs">
                Per page
                <span className="w-20">
                  <Select
                    className="text-ink h-8 text-xs"
                    value={pageSizeProp}
                    onChange={(e) => onPageSizeChange(Number(e.target.value))}
                  >
                    {PAGE_SIZES.map((size) => (
                      <option key={size} value={size}>
                        {size || 'All'}
                      </option>
                    ))}
                  </Select>
                </span>
              </label>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              className="h-8 px-2"
              onClick={() => goToPage(pageIndex - 1)}
              disabled={server ? pageIndex <= 0 : !table.getCanPreviousPage()}
              aria-label="Previous page"
            >
              <ChevronLeft className="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 px-2"
              onClick={() => goToPage(pageIndex + 1)}
              disabled={server ? rangeEnd >= filteredCount : !table.getCanNextPage()}
              aria-label="Next page"
            >
              <ChevronRight className="size-4" />
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** One row, drawn again only when its own data (or the columns) changed. */
const BodyRow = memo(
  function BodyRow<TData>({ row, original, onRowClick, className }: BodyRowProps<TData>) {
    return (
      <tr
        className={cn(
          'border-line border-b transition-colors last:border-0',
          onRowClick && 'hover:bg-paper-2/40 cursor-pointer',
          className,
        )}
        onClick={onRowClick ? () => onRowClick(original) : undefined}
      >
        {row.getVisibleCells().map((cell) => (
          <td key={cell.id} className="px-2 py-2.5 align-middle [overflow-wrap:break-word]">
            {flexRender(cell.column.columnDef.cell, cell.getContext())}
          </td>
        ))}
      </tr>
    );
  },
  (a, b) =>
    a.original === b.original &&
    a.columns === b.columns &&
    a.onRowClick === b.onRowClick &&
    a.className === b.className,
) as <TData>(props: BodyRowProps<TData>) => ReactNode;

interface BodyRowProps<TData> {
  row: Row<TData>;
  original: TData;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  columns: ColumnDef<TData, any>[];
  onRowClick?: (row: TData) => void;
  className?: string;
}
