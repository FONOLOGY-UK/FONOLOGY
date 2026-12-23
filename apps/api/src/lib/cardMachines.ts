import { db } from './db.js';
import { shopDayRangeUtc } from './shopDay.js';

// What each of a shop's card machines should show for one trading day: shared by the End of Day form,
// the day close (routes/pos/day-close.ts) and the printed End Day summary (lib/printPayloads.ts), so the
// three can never disagree.

export type CardMachineTender = 'pos1' | 'pos2';

export interface CardMachineDay {
  tender: CardMachineTender;
  /** The shop's own name for the machine (Settings), if it has one. */
  label: string | null;
  sales: number;
  repairs: number;
  refunds: number;
  /** sales + repairs − refunds. Can be negative: refunding an earlier day's sale on a quiet day. */
  expected: number;
}

/** "Card Machine 1 (Shift4)", for messages. */
export function cardMachineName(machine: { tender: CardMachineTender; label: string | null }) {
  const name = machine.tender === 'pos1' ? 'Card Machine 1' : 'Card Machine 2';
  return machine.label ? `${name} (${machine.label})` : name;
}

/**
 * One entry per machine the shop has (0130), always, even with no takings: a machine that says it took
 * money the till knows nothing about is exactly what this is for.
 *
 * Every refund paid out through the machine is taken off, including an online order's (rare, and an
 * exception somebody approved): the money left that machine, so its own report shows it.
 */
export async function cardMachinesDay(shopId: string, tradingDay: string) {
  const { start, endExclusive } = shopDayRangeUtc(tradingDay, tradingDay);
  const tenders: CardMachineTender[] = ['pos1', 'pos2'];

  // One snapshot, so a sale landing between the reads cannot make the pieces disagree.
  const { shop, sales, repairs, refunds } = await db
    .transaction()
    .setIsolationLevel('repeatable read')
    .execute(async (trx) => ({
      shop: await trx
        .selectFrom('shops')
        .select(['has_card_machine_2', 'card_machine_labels'])
        .where('id', '=', shopId)
        .executeTakeFirstOrThrow(),
      sales: await trx
        .selectFrom('sale_payments')
        .innerJoin('sales', 'sales.id', 'sale_payments.sale_id')
        .select(['sale_payments.tender', (eb) => eb.fn.sum('sale_payments.amount').as('amount')])
        .where('sales.shop_id', '=', shopId)
        .where('sale_payments.tender', 'in', tenders)
        .where('sales.created_at', '>=', start)
        .where('sales.created_at', '<', endExclusive)
        .groupBy('sale_payments.tender')
        .execute(),
      repairs: await trx
        .selectFrom('job_payments')
        .select(['tender', (eb) => eb.fn.sum('amount').as('amount')])
        .where('shop_id', '=', shopId)
        .where('tender', 'in', tenders)
        .where('at', '>=', start)
        .where('at', '<', endExclusive)
        .groupBy('tender')
        .execute(),
      refunds: await trx
        .selectFrom('refunds')
        .select(['refund_tender as tender', (eb) => eb.fn.sum('amount').as('amount')])
        .where('shop_id', '=', shopId)
        .where('refund_tender', 'in', tenders)
        .where('created_at', '>=', start)
        .where('created_at', '<', endExclusive)
        .groupBy('refund_tender')
        .execute(),
    }));

  const labels = (shop.card_machine_labels ?? {}) as Record<string, unknown>;
  const amountOn = (rows: { tender: string | null; amount: unknown }[], tender: string) =>
    Number(rows.find((r) => r.tender === tender)?.amount ?? 0);

  return tenders
    .filter((tender) => tender === 'pos1' || shop.has_card_machine_2)
    .map((tender): CardMachineDay => {
      const label = labels[tender];
      const taken = {
        sales: amountOn(sales, tender),
        repairs: amountOn(repairs, tender),
        refunds: amountOn(refunds, tender),
      };
      return {
        tender,
        label: typeof label === 'string' && label.trim() ? label.trim() : null,
        ...taken,
        expected: taken.sales + taken.repairs - taken.refunds,
      };
    });
}

/** A close's card machine rows as the API sends them; null for a close made before 0132. */
export async function storedCardMachines(dayCloseIds: string[]) {
  const byClose = new Map<string, ReturnType<typeof shape>[]>();
  if (dayCloseIds.length === 0) return byClose;
  const rows = await db
    .selectFrom('day_close_card_machines')
    .selectAll()
    .where('day_close_id', 'in', dayCloseIds)
    .orderBy('tender')
    .execute();
  for (const row of rows) {
    byClose.set(row.day_close_id, [...(byClose.get(row.day_close_id) ?? []), shape(row)]);
  }
  return byClose;
}

function shape(row: {
  tender: string;
  machine_label: string | null;
  sales: number;
  repairs: number;
  refunds: number;
  expected: number;
  counted: number;
  reason: string | null;
}) {
  return {
    tender: row.tender as CardMachineTender,
    label: row.machine_label,
    sales: row.sales,
    repairs: row.repairs,
    refunds: row.refunds,
    expected: row.expected,
    counted: row.counted,
    variance: row.counted - row.expected,
    reason: row.reason,
  };
}
