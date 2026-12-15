'use client';

import { create } from 'zustand';

/**
 * "All shops" lets the owner edit, but a change must land in ONE named shop. The API client calls
 * `askWhichShop()` before it sends any change made from the admin panel while "All shops" is shown;
 * the pop-up (components/admin/shop-confirm-dialog.tsx) asks which shop and says it back, and the
 * answer is the `?shop=` the request carries. The API then checks the row really belongs to it.
 *
 * One save can send several requests in a row, so a confirmed shop is reused for a few seconds
 * rather than asking three times for one click; after that every change asks again.
 */
const REUSE_MS = 10_000;

interface PendingAsk {
  resolve: (shopId: string) => void;
  reject: (reason: Error) => void;
}

interface ShopConfirmState {
  pending: PendingAsk | null;
  confirmed: { shopId: string; at: number } | null;
  open: (ask: PendingAsk) => void;
  answer: (shopId: string | null) => void;
}

export const useShopConfirm = create<ShopConfirmState>()((set, get) => ({
  pending: null,
  confirmed: null,
  open: (pending) => set({ pending }),
  answer: (shopId) => {
    const { pending } = get();
    if (!pending) return;
    if (shopId) {
      set({ pending: null, confirmed: { shopId, at: Date.now() } });
      pending.resolve(shopId);
    } else {
      set({ pending: null });
      pending.reject(new Error('Cancelled — nothing was changed.'));
    }
  },
}));

let waiting: Promise<string> | null = null;

/** The shop the next change goes to: the one just confirmed, or ask. */
export function askWhichShop(): Promise<string> {
  const { confirmed } = useShopConfirm.getState();
  if (confirmed && Date.now() - confirmed.at < REUSE_MS) return Promise.resolve(confirmed.shopId);
  // Requests fired together share one question.
  if (waiting) return waiting;
  waiting = new Promise<string>((resolve, reject) => {
    useShopConfirm.getState().open({ resolve, reject });
  }).finally(() => {
    waiting = null;
  });
  return waiting;
}
