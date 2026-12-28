'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { dataAdapter } from '../adapters';
import type {
  AnalyticsQuery,
  CashEntryInput,
  DayCloseInput,
  RefundInput,
  TradeInPayoutInput,
  TransactionsQuery,
} from '../types';
import { formatGBP } from '../types';
import { toast } from '@/lib/stores/toast.store';
import { queryKeys } from './query-keys';

/** Aggregated business summary for the dashboard/reports. */
export function useAnalytics(query: AnalyticsQuery) {
  return useQuery({
    queryKey: queryKeys.analytics(query),
    queryFn: () => dataAdapter.getAnalytics(query),
    placeholderData: (previous) => previous, // range changes keep the old chart up
  });
}

/** What sold in a date range — fetched only while the Sold items pop-up is open. */
export function useSoldItems(query: AnalyticsQuery, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.soldItems(query),
    queryFn: () => dataAdapter.getSoldItems(query),
    enabled,
    placeholderData: (previous) => previous, // changing the dates keeps the old list up
  });
}

/** One till sale or refund in full, fetched when its Details pop-up opens. */
export function useCounterSale(id: string | null) {
  return useQuery({
    queryKey: queryKeys.counterSale(id ?? ''),
    queryFn: () => dataAdapter.getCounterSale(id!),
    enabled: id !== null,
  });
}

/** One repair in full, fetched when its Details pop-up opens. */
export function useRepairDetail(jobId: string | null) {
  return useQuery({
    queryKey: queryKeys.repairDetail(jobId ?? ''),
    queryFn: () => dataAdapter.getRepairDetail(jobId!),
    enabled: jobId !== null,
  });
}

/** Settled payments ledger for a date range, newest first — optionally filtered by staff/tender. */
export function useTransactions(query: TransactionsQuery) {
  return useQuery({
    queryKey: queryKeys.transactions(query),
    queryFn: () => dataAdapter.listTransactions(query),
    placeholderData: (previous) => previous,
  });
}

export function useCashEntries() {
  return useQuery({
    queryKey: queryKeys.cashEntries,
    queryFn: () => dataAdapter.listCashEntries(),
  });
}

/** Petty Cash In booked ahead (0128). */
export function useScheduledPettyCash(enabled = true) {
  return useQuery({
    queryKey: queryKeys.scheduledPettyCash,
    queryFn: () => dataAdapter.listScheduledPettyCash(),
    enabled,
  });
}

export function useSchedulePettyCash() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { date: string; amount: number; note: string }) =>
      dataAdapter.schedulePettyCash(input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.scheduledPettyCash });
      toast('Petty cash scheduled');
    },
    onError: (error) => toast(error.message || 'Could not schedule that — try again.'),
  });
}

export function useCancelScheduledPettyCash() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => dataAdapter.cancelScheduledPettyCash(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.scheduledPettyCash });
      toast('Scheduled petty cash cancelled');
    },
    onError: (error) => toast(error.message || 'Could not cancel that — try again.'),
  });
}

export function useCreateCashEntry() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CashEntryInput) => dataAdapter.createCashEntry(input),
    onSuccess: (entry) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.cashEntries });
      toast(entry.kind === 'float-open' ? 'Opening float recorded' : 'Cash entry recorded');
    },
    onError: (error) => toast(error.message || 'Could not record that — try again.'),
  });
}

/**
 * The shop's trading day, from the server. Never `new Date()` — the browser
 * clock can be past midnight, or in another timezone, while the shop day is
 * still yesterday.
 */
export function useShopDay() {
  return useQuery({
    queryKey: queryKeys.shopDay,
    queryFn: () => dataAdapter.getShopDay(),
    staleTime: 5 * 60 * 1000,
  });
}

/**
 * Today's petty cash (client changes, Oct 2026 #7). Keyed under the cash entries, so recording an
 * entry or closing the day refreshes it too.
 */
export function usePettyCash(enabled = true) {
  return useQuery({
    queryKey: [...queryKeys.cashEntries, 'petty-cash'],
    queryFn: () => dataAdapter.getPettyCash(),
    enabled,
  });
}

/**
 * What each card machine should show today (0132), for the End of Day form. Always fetched fresh: the
 * server refuses a close made against an old figure.
 */
export function useCardMachinesToday(enabled = true) {
  return useQuery({
    queryKey: [...queryKeys.dayCloses, 'card-machines'],
    queryFn: () => dataAdapter.getCardMachinesToday(),
    enabled,
    staleTime: 0,
  });
}

/**
 * Close today's till. No toast on error: "already closed" is a normal thing
 * to hit (someone else closed it, or the page was left open), and the screen
 * says so in place rather than firing an alert at the operator.
 */
export function useCreateDayClose() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: DayCloseInput) => dataAdapter.createDayClose(input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.dayCloses });
      queryClient.invalidateQueries({ queryKey: queryKeys.cashEntries });
    },
  });
}

/** Errors here carry the business reason (unknown ref, over-amount, window). */
export function useCreateRefund() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: RefundInput) => dataAdapter.createRefund(input),
    onSuccess: (refund) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.refunds });
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
      // Restocking put items back on the shelf — the stock table is now stale.
      if (refund.restock) {
        queryClient.invalidateQueries({ queryKey: queryKeys.adminProducts.all });
      }
      toast(`Return recorded${refund.reference ? ` for ${refund.reference}` : ''}`);
    },
  });
}

/* ---- trade-ins / buy-ins -------------------------------------------------- */

/** Records money paid out for a device bought in — deducted from revenue. */
export function useCreateTradeInPayout() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: TradeInPayoutInput) => dataAdapter.createTradeInPayout(input),
    onSuccess: (payout) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.tradeInPayouts });
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
      queryClient.invalidateQueries({ queryKey: queryKeys.todaySummary });
      toast(`${formatGBP(payout.amount)} paid out · ${payout.reference}`);
    },
    onError: (error) => toast(error.message || 'Could not record that — try again.'),
  });
}
