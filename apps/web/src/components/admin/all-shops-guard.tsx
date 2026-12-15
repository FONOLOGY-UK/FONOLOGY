'use client';

import { useEffect } from 'react';
import { useSession, useShops } from '@/lib/data/hooks';
import { useAllShopsViewOnly, useShopSelection } from '@/lib/stores/shop.store';

/**
 * "All shops" lets the owner change things, but every change asks which shop it is for first
 * (shop-confirm-dialog.tsx, driven from the API client in http.adapter.ts) and the API checks that
 * the row belongs to that shop. This component only works out whether "All shops" is on and shows
 * the notice.
 */

export function AllShopsViewOnlyGuard() {
  const { data: session } = useSession();
  const selected = useShopSelection((s) => s.selected);
  const staff = session?.kind === 'staff' ? session : null;
  const seesMany = staff !== null && staff.staffRole !== 'employee';
  const { data: shops } = useShops({ enabled: seesMany });
  const setOn = useAllShopsViewOnly((s) => s.set);

  // The EFFECTIVE choice, the same rule as the shop switcher: a remembered shop that has closed
  // falls back to the default, and someone with no shop of their own defaults to All shops.
  const known = selected === 'all' || (shops ?? []).some((s) => s.id === selected);
  const effective = (known ? selected : null) ?? staff?.shopId ?? 'all';
  const on = seesMany && (shops?.length ?? 0) >= 2 && effective === 'all';

  useEffect(() => {
    setOn(on);
    return () => setOn(false);
  }, [on, setOn]);

  if (!on) return null;
  return (
    <div
      role="status"
      className="border-warning/40 bg-warning/10 text-ink rounded-ui mb-4 border px-4 py-2.5 text-sm"
    >
      <strong>All shops.</strong> Every change asks which shop it is for before anything is saved.
    </div>
  );
}
