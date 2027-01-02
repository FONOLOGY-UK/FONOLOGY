import { db } from '../lib/db.js';
import { agentShopId } from '../middleware/agentAuth.js';
import { createRouter } from '../lib/router.js';
import { hubShopId, readShop } from '../lib/shopScope.js';

/**
 * PUBLIC shop details — the one endpoint on this API with no auth at all.
 *
 * WHY IT EXISTS
 * Every shop fact the customer sees (address, phone, opening hours, the
 * returns window) lives in `shop_settings`, and 0009 states plainly that
 * "every screen, receipt and policy page reads this row". But the only way to
 * read that row was `GET /admin/settings`, which requires `settings.manage` —
 * a MANAGEMENT permission. So:
 *
 *   - the storefront, which has no session at all, could not read any of it,
 *     and carried five separate hardcoded copies instead;
 *   - the TILL could not read it either. Counter staff hold `pos.operate` but
 *     not `settings.manage`, so a receipt reading `settings.returnWindowDays`
 *     silently rendered nothing for exactly the people who print receipts,
 *     while owners saw it working perfectly.
 *
 * WHAT IS AND IS NOT PUBLIC
 * Only facts the shop already prints on its own door and receipts. Explicitly
 * NOT the whole settings row:
 *
 *   floatTarget      — how much cash is in the till each morning. Not public.
 *   idleLockMinutes  — operational, tells an attacker how long an unattended
 *                      screen stays open.
 *   customerEmailTemplates, cardMachineLabels, printerConfig — internal.
 *
 * Adding a field here makes it world-readable with no way to take it back
 * once it is cached. Default to leaving things out.
 */

export const shopRouter = createRouter();

/**
 * A UK number typed the national way ("0141 374 0865") shown the international way
 * ("+44 141 374 0865"), so every shop's number on the website reads the same. Anything that is not a
 * plain national UK number (already +44, or something unexpected) is returned as it was.
 */
function internationalUkPhone(phone: string | null): string | null {
  if (!phone) return phone;
  const trimmed = phone.trim();
  if (!/^0[1-9][\d ]{8,12}$/.test(trimmed)) return phone;
  return `+44 ${trimmed.slice(1)}`;
}

/** The email on every receipt at every shop, at the client's request, whatever a shop's own email is. */
const RECEIPT_EMAIL = 'info@fonology.co.uk';

/**
 * What a print agent is told instead, so a receipt can be reworded here and not on each till PC.
 *
 * The agent ends every sale receipt with "N-day returns with this receipt." when it is given a
 * returns window. A repair's receipt prints with the same layout (lib/jobReceipt.ts), and that line
 * would promise returns on a repair. So the agent gets no window, and the promise goes into the small
 * print, saying what it covers.
 */
function paperWording(row: {
  return_window_days: number | null;
  receipt_footer_text: string | null;
}) {
  const returns =
    row.return_window_days === null
      ? null
      : `Shop items: ${row.return_window_days}-day returns with your receipt.`;
  return {
    email: RECEIPT_EMAIL,
    return_window_days: null,
    receipt_footer_text:
      [returns, row.receipt_footer_text?.trim()].filter(Boolean).join(' ') || null,
  };
}

shopRouter.get('/', async (req, res) => {
  // The public site speaks for the hub shop (Shop 1). A signed-in member of staff gets the
  // details of the shop they are working in — so a receipt or till screen shows ITS address
  // and hours — and that response must not be cached for anyone else.
  const staff = req.user?.kind === 'staff';
  // A print agent gets the shop it prints for, so Erskine's paper carries Erskine's address.
  const hubId = await hubShopId();
  const agentShop = staff ? null : await agentShopId(req);
  const shopId = (staff ? readShop(req) : agentShop) ?? hubId;

  const [site, shop] = await Promise.all([
    db
      .selectFrom('shop_settings')
      .select([
        'shop_name',
        'return_window_days',
        'next_day_cutoff_time',
        'id_document_retention_days',
        'free_delivery_threshold',
      ])
      .executeTakeFirst(),
    db
      .selectFrom('shops')
      .select([
        'address',
        'phone',
        'email',
        'opening_hours',
        'receipt_header_text',
        'receipt_footer_text',
      ])
      .where('id', '=', shopId)
      .executeTakeFirst(),
  ]);
  const row = site && shop ? { ...site, ...shop } : null;

  // The footer is the warranty wording. A shop that has not written its own keeps printing the
  // hub's, rather than handing out receipts with no warranty terms.
  if (row && agentShop && agentShop !== hubId && !row.receipt_footer_text?.trim()) {
    const hub = await db
      .selectFrom('shops')
      .select('receipt_footer_text')
      .where('id', '=', hubId)
      .executeTakeFirst();
    row.receipt_footer_text = hub?.receipt_footer_text ?? null;
  }

  // Mainland rates, for 'delivery from £x' copy. The checkout always shows the real
  // postcode-derived fee from POST /orders/delivery-quote, never these.
  const mainlandRates = await db
    .selectFrom('delivery_rates as dr')
    .innerJoin('delivery_zones as dz', 'dz.id', 'dr.zone_id')
    .select(['dr.method', 'dr.price', 'dr.available'])
    .where('dz.code', '=', 'standard')
    .execute();
  const mainlandRate = (method: 'standard' | 'next_day') => {
    const rate = mainlandRates.find((r) => r.method === method && r.available);
    return rate ? Number(rate.price) : null;
  };

  if (!row) return res.status(503).json({ error: 'Shop details are unavailable.' });
  if (agentShop) Object.assign(row, paperWording(row));

  // Every open shop's public name, address, phone and hours, in the owner's order (hub first), for
  // the footer, the Contact page and Find us. The rest of this response stays the hub's (or the staff member's shop).
  const shops = await db
    .selectFrom('shops')
    .select(['code', 'name', 'address', 'phone', 'opening_hours'])
    .where('is_active', '=', true)
    .where('address', 'is not', null)
    .orderBy('sort_order')
    .orderBy('code')
    .execute();

  // Cacheable: these change perhaps twice a year, and the storefront asks for
  // them on every server render. The client-side hook layers its own
  // staleTime on top; this header is what lets a CDN or Next's fetch cache do
  // the real work.
  res.set(
    'Cache-Control',
    staff || agentShop ? 'private, no-store' : 'public, max-age=300, stale-while-revalidate=3600',
  );

  res.json({
    shopName: row.shop_name,
    shopAddress: row.address,
    shopPhone: row.phone,
    shopEmail: row.email,
    openingHours: row.opening_hours ?? [],
    returnWindowDays: row.return_window_days,
    nextDayCutoffTime: row.next_day_cutoff_time,
    idDocumentRetentionDays: row.id_document_retention_days,
    receiptHeaderText: row.receipt_header_text,
    receiptFooterText: row.receipt_footer_text,
    freeDeliveryThreshold: row.free_delivery_threshold,
    standardDeliveryPrice: mainlandRate('standard'),
    nextDayDeliveryPrice: mainlandRate('next_day'),
    shops: shops.map((s) => ({
      code: s.code,
      name: s.name,
      address: s.address,
      phone: internationalUkPhone(s.phone),
      // A shop whose hours have never been filled in sends [], and Find us says "Hours not listed"
      // rather than inventing any.
      openingHours: s.opening_hours ?? [],
    })),
  });
});
