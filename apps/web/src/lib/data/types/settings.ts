import { z } from 'zod';
import { moneySchema } from './pricing';

/**
 * Shop settings (item 7, Settings module). Small and flat on purpose — every
 * field here is something the owner actually tunes.
 */

export const shopSettingsSchema = z.object({
  /** Returns accepted within this many days of purchase (default 30). */
  returnWindowDays: z.number().int().min(0),
  /**
   * Low-stock alerting is now PER PRODUCT (see StockMeta.lowStockAlert /
   * lowStockThreshold) — there is intentionally no global threshold here.
   */
  /** Idle minutes before the dashboard locks itself. */
  idleLockMinutes: z.number().int().min(1),
  //
  // There is no `adminPin` here any more. It described a single shared
  // dashboard PIN that has no column in the schema and that the API has
  // never returned. The real lock is per staff member (`staff.pin_hash`,
  // set via POST /staff/pin) — see pin-lock.tsx.
  //
  /**
   * Suggested opening float, pence — pre-filled in the morning prompt.
   *
   * NULLABLE on purpose. `shops.float_target` has no default, so a shop added after setup has
   * never been given one and the API passes the null straight through. This used to be a plain
   * number, which meant Zod rejected the whole settings payload and the Settings screen said
   * "Settings didn't load" — for that shop only, and with no way in to set the float, because
   * the float box lives on the screen that would not open. Null means "not set yet", not £0.
   */
  floatTarget: moneySchema.nullable().default(null),

  /**
   * Change request item 5 — spending limits on the two card machines.
   *
   * Six independent numbers, every one of them optional: an admin may set
   * only a monthly limit on Card 2 and nothing else. NULL means no limit,
   * and is a real value rather than an absence — clearing a limit sends
   * null, where omitting the field would leave it in place.
   *
   * `.default(null)` so a settings row read from an API that predates 0086
   * still parses instead of failing at the boundary.
   */
  card1DailyLimit: moneySchema.nullable().default(null),
  card1WeeklyLimit: moneySchema.nullable().default(null),
  card1MonthlyLimit: moneySchema.nullable().default(null),
  card2DailyLimit: moneySchema.nullable().default(null),
  card2WeeklyLimit: moneySchema.nullable().default(null),
  card2MonthlyLimit: moneySchema.nullable().default(null),
  /** Read-only. False for a shop with one card machine (0130): the Card 2 limits are hidden. */
  hasCardMachine2: z.boolean().default(true),

  /** Every field below is a real shop_settings column the owner can tune. */
  shopName: z.string().optional(),
  shopAddress: z.string().nullable().optional(),
  shopPhone: z.string().nullable().optional(),
  shopEmail: z.string().nullable().optional(),
  openingHours: z.array(z.record(z.string(), z.unknown())).optional(),
  socialLinks: z.record(z.string(), z.unknown()).optional(),
  nextDayCutoffTime: z.string().optional(),
  belowCostPromptsForReason: z.boolean().optional(),
  idDocumentRetentionDays: z.number().int().positive().optional(),
  receiptHeaderText: z.string().nullable().optional(),
  receiptFooterText: z.string().nullable().optional(),
  customerEmailTemplates: z.record(z.string(), z.unknown()).optional(),
});
export type ShopSettings = z.infer<typeof shopSettingsSchema>;

export type ShopSettingsPatch = Partial<ShopSettings>;
