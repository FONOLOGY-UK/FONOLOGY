import { db } from './db.js';
import { formatPence } from './money.js';
import type { DayReportPayload } from './printPayloads.js';
import { shopDayRangeUtc } from './shopDay.js';

// The printed End Day summary, line by line (client request #7, 28 Dec 2026). The server decides what the
// paper says and in what order; the print agent only draws the lines. A change to the layout is then a
// normal release, not a visit to every till PC. The heading (shop, date, who printed it) stays the agent's.

/** One printed line. `right` sits against the right-hand edge; `rule` is a line across the paper. */
export interface DayReportLine {
  text?: string;
  right?: string;
  bold?: boolean;
  center?: boolean;
  rule?: boolean;
}

export type RefundMethod = 'cash' | 'pos1' | 'pos2' | 'transfer' | 'online';

/**
 * Money given back today, by the way it went back. The same rows the cash drawer and the card machines
 * take off, plus the two that touch neither: a bank transfer, and an online order's card refund (stored
 * as a transfer with a Stripe id).
 */
export async function refundsByMethod(shopId: string | null, tradingDay: string) {
  const { start, endExclusive } = shopDayRangeUtc(tradingDay, tradingDay);
  let query = db
    .selectFrom('refunds')
    .select(['refund_tender', 'stripe_refund_id', 'amount'])
    .where('created_at', '>=', start)
    .where('created_at', '<', endExclusive);
  if (shopId) query = query.where('shop_id', '=', shopId);

  const totals = new Map<RefundMethod, { count: number; total: number }>();
  for (const row of await query.execute()) {
    const method: RefundMethod = row.stripe_refund_id ? 'online' : row.refund_tender;
    const sofar = totals.get(method) ?? { count: 0, total: 0 };
    totals.set(method, { count: sofar.count + 1, total: sofar.total + row.amount });
  }
  return totals;
}

const METHOD_NAME: Record<RefundMethod, string> = {
  cash: 'Cash',
  pos1: 'Card POS 1',
  pos2: 'Card POS 2',
  transfer: 'Bank transfer',
  online: 'Online card refund',
};

/** "+£1.50", "-£0.50", or "£0.00" when the count was exact. */
const difference = (pence: number) => (pence > 0 ? `+${formatPence(pence)}` : formatPence(pence));

/** Money out, shown with a minus; nothing out is plain £0.00. */
const out = (pence: number) => formatPence(pence === 0 ? 0 : -pence);

/**
 * `machines` is every card machine the shop has, so each gets a line even on a day it took nothing.
 */
export function dayReportLines(
  report: DayReportPayload,
  machines: { tender: 'pos1' | 'pos2'; label: string | null }[],
  refunds: Map<RefundMethod, { count: number; total: number }>,
): DayReportLine[] {
  const lines: DayReportLine[] = [];
  const heading = (text: string) => lines.push({ text, bold: true });
  const row = (text: string, right: string, bold = false) =>
    lines.push({ text, right, ...(bold ? { bold } : {}) });
  const note = (text: string) => lines.push({ text });
  const rule = () => lines.push({ rule: true });

  /** Cash and every machine always; anything else only when there was some. */
  const byMethod = (amounts: Map<string, { count: number; total: number }>) => {
    const always = ['cash', ...machines.map((m) => m.tender)];
    const extra = Object.keys(METHOD_NAME).filter((m) => amounts.has(m) && !always.includes(m));
    for (const method of [...always, ...extra]) {
      const { count, total } = amounts.get(method) ?? { count: 0, total: 0 };
      const name = METHOD_NAME[method as RefundMethod] ?? method;
      row(count > 0 ? `${name} x${count}` : name, formatPence(total));
    }
    return [...amounts.values()].reduce((sum, a) => sum + a.total, 0);
  };

  rule();
  heading('COMBINED PAYMENT TOTALS');
  note('(sales and repairs, before refunds)');
  row(
    'Total taken',
    formatPence(byMethod(new Map(report.byTender.map((t) => [t.tender, t])))),
    true,
  );
  rule();

  heading('SALES SUMMARY');
  row('Number of sales', String(report.salesCount));
  row('Average sale', formatPence(report.averageSale));
  rule();

  heading('REPAIR SUMMARY');
  row('Repairs collected', String(report.jobsCompleted));
  // Nothing records when a job's status changed, so this counts finished jobs last touched today.
  note('(finished or posted back today)');
  row('Repair payments', formatPence(report.repairTakings));
  rule();

  if (report.pettyCash) {
    const p = report.pettyCash;
    heading('PETTY CASH');
    note('(separate from the drawer)');
    row('Opened with', formatPence(p.opening));
    row('Petty cash in', formatPence(p.cashIn));
    row('Petty cash out', out(p.cashOut));
    row(
      p.counted === null ? 'In the tin now' : 'Should be in the tin',
      formatPence(p.balance),
      true,
    );
    if (p.counted !== null) {
      row('Counted at close', formatPence(p.counted));
      row('Difference', difference(p.counted - p.balance));
    }
    rule();
  }

  const closed = report.cashDrawer != null && report.cashDrawer.counted !== null;
  if (report.cashDrawer) {
    const d = report.cashDrawer;
    heading('CASH DRAWER');
    row('Float', formatPence(d.float));
    row('Cash sales', formatPence(d.cashSales));
    row('Cash repair payments', formatPence(d.cashRepairs));
    row('Cash refunds', out(d.cashRefunds));
    row('Trade-in payouts', out(d.cashPayouts));
    if (d.pettyNet !== 0) row('Petty cash (in drawer)', formatPence(d.pettyNet));
    row('Should be in drawer', formatPence(d.expected), true);
    if (d.counted === null) {
      note('(not counted yet: Close the day)');
    } else {
      row('Counted at close', formatPence(d.counted));
      row('Difference', difference(d.counted - d.expected));
    }
    rule();
  }

  heading('REFUNDS');
  row('Total refunded', formatPence(byMethod(refunds)), true);
  rule();

  if (report.cardMachines && report.cardMachines.length > 0) {
    heading('CARD MACHINE CHECK');
    report.cardMachines.forEach((m, i) => {
      const machine = machines[i];
      if (i > 0) lines.push({});
      note(
        machine
          ? `${METHOD_NAME[machine.tender]}${machine.label ? ` (${machine.label})` : ''}`
          : m.name,
      );
      row('Card sales', formatPence(m.sales));
      row('Card repair payments', formatPence(m.repairs));
      row('Card refunds', out(m.refunds));
      // Below zero is real: an earlier day's sale refunded on a quiet day.
      row('Machine should show', formatPence(m.expected), true);
      if (m.counted === null) {
        // A day closed before the machines were checked has a drawer count but no machine figures.
        note(closed ? '(not recorded at the close)' : '(not checked yet: Close the day)');
      } else {
        row('Machine showed', formatPence(m.counted));
        row('Difference', difference(m.counted - m.expected));
        if (m.reason) note(`Reason: ${m.reason}`);
      }
    });
    rule();
  }

  // Online orders still to post or hand over (only the hub shop's till has any).
  if (report.onlineOrdersWaiting) {
    row('ONLINE ORDERS NOT SHIPPED', String(report.onlineOrdersWaiting), true);
    rule();
  }

  lines.push({});
  if (closed) {
    lines.push({ text: 'Printed after the day close.', center: true });
  } else {
    lines.push({ text: 'This is a summary, not a day close.', center: true });
    lines.push({ text: 'The till is still open.', center: true });
  }
  return lines;
}
