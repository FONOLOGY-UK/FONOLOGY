'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { dataAdapter } from '../adapters';
import type { AdminShopInput, AnalyticsQuery, Id } from '../types';
import { toast } from '@/lib/stores/toast.store';
import { queryKeys } from './query-keys';

/** The shops this member of staff can see — what the switcher, filters and pickers offer. */
export function useShops(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: queryKeys.shops,
    queryFn: () => dataAdapter.listShops(),
    enabled: options?.enabled ?? true,
    staleTime: 5 * 60 * 1000,
  });
}

/** Owner only: every shop, closed ones included, with details. */
export function useAdminShops() {
  return useQuery({
    queryKey: queryKeys.adminShops,
    queryFn: () => dataAdapter.listAdminShops(),
  });
}

export function useSaveShop() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: AdminShopInput & { id?: Id }) => dataAdapter.saveShop(input),
    onSuccess: (shop, input) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.adminShops });
      queryClient.invalidateQueries({ queryKey: queryKeys.shops });
      toast(input.id ? `${shop.name} saved` : `${shop.name} added`);
    },
    onError: (error) => toast(error.message || 'Could not save the shop — try again.'),
  });
}

/** The master list for the picker. `enabled` keeps it from loading until the dialog is open. */
export function useMasterProducts(
  query: { search?: string; barcode?: string; categoryId?: Id },
  enabled = true,
) {
  return useQuery({
    queryKey: ['master-products', query.search ?? '', query.barcode ?? '', query.categoryId ?? ''],
    queryFn: () => dataAdapter.listMasterProducts(query),
    enabled,
  });
}

/**
 * Copy one master product so its pop-up can be filled in. It only counts as added once that
 * pop-up is saved: closing it unsaved takes the copy back (`useDiscardUnsavedCopy`).
 */
export function useCopyMasterProduct() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (masterId: Id) => dataAdapter.copyMasterProduct(masterId),
    onSuccess: (product) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.adminProducts.all });
      queryClient.invalidateQueries({ queryKey: ['master-products'] });
      toast(`Press Save to add ${product.name} to your shop`);
    },
    onError: (error) => toast(error.message || 'Could not add that product — try again.'),
  });
}

/** Add several master products at once: no pop-up, live for sale, listed under Unreviewed. */
export function useCopyManyMasterProducts() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (masterIds: Id[]) => dataAdapter.copyManyMasterProducts(masterIds),
    onSuccess: ({ added, failed }) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.adminProducts.all });
      queryClient.invalidateQueries({ queryKey: ['master-products'] });
      toast(
        failed.length > 0
          ? `${added} added to Unreviewed, ${failed.length} could not be added: ${failed[0]!.error}`
          : `${added} products added to Unreviewed — check each one and tick it off`,
      );
    },
    onError: (error) => toast(error.message || 'Could not add those products — try again.'),
  });
}

/** The tick on an Unreviewed product. */
export function useMarkProductReviewed() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (productId: Id) => dataAdapter.markProductReviewed(productId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.adminProducts.all });
    },
    onError: (error) => toast(error.message || 'Could not mark that product reviewed.'),
  });
}

/** Move every ticked Unreviewed product into Inventory in one go. */
export function useMarkProductsReviewed() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (productIds: Id[]) => dataAdapter.markProductsReviewed(productIds),
    onSuccess: ({ moved }) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.adminProducts.all });
      toast(moved === 1 ? '1 product moved to Inventory' : `${moved} products moved to Inventory`);
    },
    onError: (error) => toast(error.message || 'Could not move those products — try again.'),
  });
}

/** The pop-up for a single master-list add was closed without saving: take the copy back. */
export function useDiscardUnsavedCopy() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (productId: Id) => dataAdapter.discardUnsavedCopy(productId),
    onSuccess: ({ removed }) => {
      toast(
        removed
          ? 'Not saved, so it was not added'
          : 'Kept in Unreviewed because it already has stock or sales',
      );
    },
    onError: (error) =>
      toast(error.message || 'Could not take that product back — it is in Unreviewed.'),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.adminProducts.all });
      queryClient.invalidateQueries({ queryKey: ['master-products'] });
    },
  });
}

/** The side-by-side shop report for a range. `enabled` keeps employees (who can't) from asking. */
export function useShopComparison(query: AnalyticsQuery, enabled: boolean) {
  return useQuery({
    queryKey: ['shop-comparison', query.from, query.to],
    queryFn: () => dataAdapter.getShopComparison(query),
    enabled,
    placeholderData: (previous) => previous,
  });
}

/** Read-only list of barcodes that two or more shops hold, and whether they are joined yet. */
export function useBarcodeMatches() {
  return useQuery({
    queryKey: ['barcode-matches'],
    queryFn: () => dataAdapter.listBarcodeMatches(),
  });
}

/** Join the ticked barcodes' products into one website listing each. */
export function useJoinBarcodeMatches() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (barcodes: string[]) => dataAdapter.joinBarcodeMatches(barcodes),
    onSuccess: ({ joined, skipped }) => {
      queryClient.invalidateQueries({ queryKey: ['barcode-matches'] });
      queryClient.invalidateQueries({ queryKey: queryKeys.adminProducts.all });
      toast(
        `${joined} joined${skipped.length ? `, ${skipped.length} skipped (${skipped[0]?.reason})` : ''}`,
      );
    },
    onError: (error) => toast(error.message || 'Could not join those — try again.'),
  });
}
