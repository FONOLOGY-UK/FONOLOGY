'use server';

import { revalidateTag } from 'next/cache';

/**
 * Drop the storefront's cached copy of the shop facts.
 *
 * The public pages (footer, Find us, contact) read address, phone and opening hours through
 * `getShopDetails()`, which holds the answer for an hour (`shop-details` tag). The dashboard talks
 * to the API directly, so without this an owner who has just saved the hours sees the old ones on
 * the website for up to an hour and reasonably concludes the save did not work.
 *
 * Deliberately does nothing else and returns nothing: it is called from a save that has already
 * succeeded, and a failure to clear a cache must never look like a failure to save.
 */
export async function revalidateShopDetails(): Promise<void> {
  revalidateTag('shop-details');
}
