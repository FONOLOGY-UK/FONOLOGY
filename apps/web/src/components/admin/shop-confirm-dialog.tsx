'use client';

import { useEffect, useState } from 'react';
import { useShops } from '@/lib/data/hooks';
import { useShopConfirm } from '@/lib/stores/shop-confirm.store';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

/**
 * The pop-up every change made from "All shops" goes through: pick the shop, read it back, confirm.
 * Nothing is saved until the owner presses the button that names the shop.
 */
export function ShopConfirmDialog() {
  const pending = useShopConfirm((s) => s.pending);
  const answer = useShopConfirm((s) => s.answer);
  const { data: shops } = useShops();
  const [shopId, setShopId] = useState('');
  const active = (shops ?? []).filter((s) => s.isActive);
  const chosen = active.find((s) => s.id === shopId);

  useEffect(() => {
    if (pending) setShopId('');
  }, [pending]);

  return (
    <Dialog open={pending !== null} onOpenChange={(open) => !open && answer(null)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Which shop is this change for?</DialogTitle>
          <DialogDescription>
            You are viewing all shops. Every change is made in one shop.
          </DialogDescription>
        </DialogHeader>
        <label className="block text-sm font-medium">
          Shop
          <select
            className="border-line bg-card rounded-ui mt-1 block w-full border px-3 py-2 text-sm"
            value={shopId}
            onChange={(e) => setShopId(e.target.value)}
          >
            <option value="">Choose a shop…</option>
            {active.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        {chosen ? (
          <p role="status" className="text-sm">
            This change is going to be made in <strong>{chosen.name}</strong>.
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={() => answer(null)}>
            Cancel
          </Button>
          <Button disabled={!chosen} onClick={() => answer(shopId)}>
            {chosen ? `Make the change in ${chosen.name}` : 'Make the change'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
