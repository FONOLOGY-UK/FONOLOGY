'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { dataAdapter } from '../adapters';
import type { PageRequest, TransactionsQuery } from '../types';

/**
 * Paged reads of the long lists. Each key starts with the same word as the list's old
 * "everything" key, so the many places that invalidate `['refunds']` or `['orders']` after a
 * change refresh these pages too. `keepPreviousData` keeps the current page on screen while the
 * next one loads, so paging and typing in the search box don't flash to a skeleton.
 */

export function useTransactionsPage(query: TransactionsQuery & PageRequest & { search?: string }) {
  return useQuery({
    queryKey: ['transactions', 'page', query] as const,
    queryFn: () => dataAdapter.listTransactionsPage(query),
    placeholderData: keepPreviousData,
  });
}

/** The till's Past sales. Keyed under `transactions`, so a new sale or refund refreshes it. */
export function usePastSalesPage(query: PageRequest & { date?: string; search?: string }) {
  return useQuery({
    queryKey: ['transactions', 'past-sales', query] as const,
    queryFn: () => dataAdapter.listPastSales(query),
    placeholderData: keepPreviousData,
  });
}

export function useRefundsPage(request: PageRequest & { search?: string }) {
  return useQuery({
    queryKey: ['refunds', 'page', request] as const,
    queryFn: () => dataAdapter.listRefundsPage(request),
    placeholderData: keepPreviousData,
  });
}

export function useCashEntriesPage(
  request: PageRequest & { date?: string; from?: string; to?: string; search?: string },
  enabled = true,
) {
  return useQuery({
    queryKey: ['cash-entries', 'page', request] as const,
    queryFn: () => dataAdapter.listCashEntriesPage(request),
    enabled,
    placeholderData: keepPreviousData,
  });
}

export function useDayClosesPage(request: PageRequest) {
  return useQuery({
    queryKey: ['day-closes', 'page', request] as const,
    queryFn: () => dataAdapter.listDayClosesPage(request),
    placeholderData: keepPreviousData,
  });
}

export function useOrdersPage(
  query: PageRequest & {
    status?: string[];
    search?: string;
    from?: string;
    to?: string;
    sort?: 'oldest';
  },
  enabled = true,
) {
  return useQuery({
    queryKey: ['orders', 'page', query] as const,
    queryFn: () => dataAdapter.listOrdersPage(query),
    enabled,
    placeholderData: keepPreviousData,
  });
}

export function useBookingsPage(query: PageRequest & { status?: string[]; search?: string }) {
  return useQuery({
    queryKey: ['bookings', 'page', query] as const,
    queryFn: () => dataAdapter.listBookingsPage(query),
    placeholderData: keepPreviousData,
  });
}

/**
 * How many paid online orders are still waiting to be shipped or handed over (paid or ready).
 * Drives the badge on the Online orders tab. Key starts with `orders`, so any order change
 * refreshes it; it also re-checks every minute so a new order shows up without a reload.
 */
export function useUnshippedOrderCount(enabled = true) {
  return useQuery({
    queryKey: ['orders', 'unshipped-count'] as const,
    queryFn: async () => {
      const page = await dataAdapter.listOrdersPage({
        limit: 1,
        offset: 0,
        status: ['paid', 'ready'],
      });
      return page.total;
    },
    enabled,
    refetchInterval: 60_000,
  });
}
