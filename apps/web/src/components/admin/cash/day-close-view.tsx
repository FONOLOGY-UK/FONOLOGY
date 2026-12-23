'use client';

import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { AlertTriangle, CheckCircle2, Lock, ShieldAlert } from 'lucide-react';
import {
  useCardMachinesToday,
  useCreateDayClose,
  useDayClosesPage,
  usePettyCash,
  useSession,
  useShopDay,
  useTodayReport,
} from '@/lib/data/hooks';
import { useStaffPermissions, useStaffRole } from '@/components/shared/can';
import { can } from '@/lib/permissions.config';
import type {
  CardMachineDay,
  DayClose,
  DayCloseBreakdown,
  DayCloseCardMachine,
  DayClosePettyCash,
} from '@/lib/data/types';
import { cardMachineName, formatGBP, pounds, tenderLabel } from '@/lib/data/types';
import { useAllShopsViewOnly } from '@/lib/stores/shop.store';
import { formatDateTime } from '@/lib/dates';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/admin/field';
import { DataTable } from '@/components/admin/data-table';
import { PageHeader } from '@/components/admin/page-header';

/**
 * End-of-day cash up (Phase 2.1).
 *
 * The count is BLIND. Before the drawer is counted this screen shows the
 * operator nothing but an input — no expected figure, no breakdown, no hint.
 * Someone who is £20 short and can see the target will recount until they
 * land near it, so a count that already knows the answer isn't a count. The
 * expected figure and the full breakdown appear the moment the count is
 * committed and can no longer be influenced.
 *
 * The card machines (0132) are the one exception, asked for by the client: their expected figure IS
 * shown beside the box, and a difference needs a reason. Never extend that to cash.
 *
 * Nothing here computes money. `expectedAmount`, `variance` and every
 * breakdown term come from the server, which owns the formula — including
 * subtracting cash paid out for trade-ins, the term whose absence makes every
 * close look short by exactly the amount paid out.
 */

/** What a card machine says. A minus is allowed: a refund-only day leaves the machine below zero. */
const cardAmount = z
  .string()
  .trim()
  .refine((v) => v === '' || /^-?[0-9]+([.][0-9]{1,2})?$/.test(v), 'Enter an amount like 152.40')
  .refine((v) => v === '' || Math.abs(Number(v)) <= 1_000_000, 'That looks too large, check it');
const cardFields = z.object({ counted: cardAmount, reason: z.string().trim().max(500) });

const formSchema = z.object({
  counted: z
    .string()
    .trim()
    .min(1, 'Enter the counted amount')
    .refine((v) => /^\d+(\.\d{1,2})?$/.test(v), 'Enter an amount like 152.40')
    .refine((v) => Number(v) <= 1_000_000, 'That looks too large — check the figure'),
  // The petty cash tin (0121). Checked in onSubmit only when petty cash is its own pot.
  pettyCounted: z
    .string()
    .trim()
    .refine((v) => v === '' || /^[0-9]+([.][0-9]{1,2})?$/.test(v), 'Enter an amount like 152.40')
    .refine((v) => v === '' || Number(v) <= 1_000_000, 'That looks too large — check the figure'),
  // One per machine (0132). Which of them must be filled depends on the shop, so onSubmit checks.
  cards: z.object({ pos1: cardFields, pos2: cardFields }),
  note: z.string().trim().max(500).optional(),
});
type FormValues = z.infer<typeof formSchema>;

export function DayCloseView() {
  const role = useStaffRole('owner');
  const permissions = useStaffPermissions();
  const { isPending: sessionPending } = useSession();

  // Wait for the real per-person set before deciding, or this flashes a
  // refusal at someone who does hold cash.manage.
  if (sessionPending) return null;
  if (!can(role, 'cash.manage', permissions)) {
    return (
      <div className="border-line bg-card mx-auto mt-10 max-w-sm rounded-lg border p-8 text-center">
        <ShieldAlert className="text-muted mx-auto mb-3 size-6" aria-hidden="true" />
        <p className="font-display text-ink text-lg font-extrabold uppercase">No access</p>
        <p className="text-muted mt-1 text-sm">
          Closing the till needs the cash permission. Ask the owner if you need it.
        </p>
      </div>
    );
  }

  return <DayCloseScreen />;
}

const HISTORY_PAGE_SIZE = 10;

function DayCloseScreen() {
  // The trading day comes from the server (Europe/London). Deriving it from
  // the browser clock gets "is today closed?" wrong whenever the two
  // disagree — a machine past local midnight while the shop day is still
  // yesterday would show the count form for a day already closed.
  const { data: today } = useShopDay();
  // Only the newest close is needed here (is today closed?); the history below pages itself.
  const latest = useDayClosesPage({ limit: 1, offset: 0 });
  const { isPending, isError, refetch } = latest;
  const closes = latest.data?.items;
  const createClose = useCreateDayClose();
  const [justClosed, setJustClosed] = useState<DayClose | null>(null);
  // Client changes, Oct 2026 #7: once petty cash is its own pot, its tin is counted too (blind,
  // like the drawer — nothing here shows what it should hold).
  const { data: petty } = usePettyCash();
  const pettySeparate = petty?.separate === true;

  // One shop's machines at a time, so "All shops" is asked to pick one before counting.
  const allShops = useAllShopsViewOnly((s) => s.on);

  const todaysClose = useMemo(() => closes?.find((c) => c.date === today) ?? null, [closes, today]);
  void isError;
  void refetch;

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      counted: '',
      pettyCounted: '',
      cards: { pos1: { counted: '', reason: '' }, pos2: { counted: '', reason: '' } },
      note: '',
    },
  });

  // Shown after closing: the row this session just created, or — if the day
  // was already closed before this screen opened — the existing record.
  const settled = justClosed ?? todaysClose;

  // Until the server has said which trading day it is, showing the count form
  // would risk offering a close for a day that is already closed.
  const dayKnown = Boolean(today);

  const cards = useCardMachinesToday(!allShops && dayKnown && !isPending && !settled);
  const machines = cards.data?.machines;

  async function onSubmit(values: FormValues) {
    if (pettySeparate && values.pettyCounted === '') {
      form.setError('pettyCounted', { message: 'Count the petty cash tin too' });
      return;
    }
    if (!machines) return;
    let cardsOk = true;
    for (const machine of machines) {
      const typed = values.cards[machine.tender];
      if (typed.counted === '') {
        form.setError(`cards.${machine.tender}.counted`, {
          message: 'Enter what the machine says. Put 0 if it took nothing.',
        });
        cardsOk = false;
      } else if (pounds(Number(typed.counted)) !== machine.expected && typed.reason.length < 2) {
        form.setError(`cards.${machine.tender}.reason`, {
          message: 'Say why it is different',
        });
        cardsOk = false;
      }
    }
    if (!cardsOk) return;
    try {
      const close = await createClose.mutateAsync({
        countedAmount: pounds(Number(values.counted)),
        pettyCountedAmount: pettySeparate ? pounds(Number(values.pettyCounted)) : undefined,
        cardMachines: machines.map((machine) => ({
          tender: machine.tender,
          expectedAmount: machine.expected,
          countedAmount: pounds(Number(values.cards[machine.tender].counted)),
          reason: values.cards[machine.tender].reason || undefined,
        })),
        note: values.note?.trim() ? values.note.trim() : undefined,
      });
      setJustClosed(close);
      form.reset();
    } catch (error) {
      // "Already closed" and "the card takings changed" are normal outcomes, not failures. Said by
      // the button; everything typed stays, and the card figures are fetched again.
      const message = error instanceof Error ? error.message : 'Could not record the close.';
      form.setError('root', { message });
      void refetch();
      void cards.refetch();
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="Cash"
        title="Close the day"
        description="Count the drawer and check each card machine, then record it. The expected cash is shown once the count is in."
      />

      {isError ? (
        <div className="bg-card border-line rounded-lg border p-6">
          <p className="text-muted text-sm">Could not load the day-close history.</p>
          <Button className="mt-3" variant="secondary" onClick={() => refetch()}>
            Try again
          </Button>
        </div>
      ) : null}

      {allShops ? (
        <section className="bg-card border-line rounded-lg border p-6">
          <p className="text-ink text-sm font-semibold">Pick a shop to close its day</p>
          <p className="text-muted mt-1 text-sm">
            Each shop has its own drawer and card machines. Choose one at the top of the page.
          </p>
        </section>
      ) : settled ? (
        <ClosedPanel close={settled} isToday={settled.date === today} />
      ) : !dayKnown ? (
        <section className="bg-card border-line rounded-lg border p-6">
          <p className="text-muted text-sm">Checking today’s till…</p>
        </section>
      ) : (
        <section className="bg-card border-line rounded-lg border p-6">
          <div className="flex items-start gap-3">
            <Lock className="text-muted mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <p className="text-muted max-w-prose text-sm">
              Count the drawer and enter the total. The expected cash stays hidden until the count
              is recorded — so the count is a count, not a check against a target.
            </p>
          </div>

          <form
            onSubmit={form.handleSubmit(onSubmit)}
            className="mt-5 flex max-w-md flex-col gap-4"
            noValidate
          >
            <Field
              label="Counted cash"
              htmlFor="counted"
              error={form.formState.errors.counted?.message}
              hint="Everything physically in the drawer, in pounds."
            >
              <Input
                id="counted"
                inputMode="decimal"
                autoComplete="off"
                placeholder="0.00"
                disabled={isPending || createClose.isPending}
                {...form.register('counted')}
              />
            </Field>

            {pettySeparate ? (
              <Field
                label="Counted petty cash"
                htmlFor="petty-counted"
                error={form.formState.errors.pettyCounted?.message}
                hint="Everything in the petty cash tin, counted on its own. It is not part of the drawer."
              >
                <Input
                  id="petty-counted"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0.00"
                  disabled={isPending || createClose.isPending}
                  {...form.register('pettyCounted')}
                />
              </Field>
            ) : null}

            {machines ? (
              machines.map((machine) => {
                const typed = form.watch(`cards.${machine.tender}`);
                const errors = form.formState.errors.cards?.[machine.tender];
                return (
                  <CardMachineFields
                    key={machine.tender}
                    machine={machine}
                    counted={typed.counted}
                    countedError={errors?.counted?.message}
                    reasonError={errors?.reason?.message}
                    countedInput={
                      <Input
                        id={`card-${machine.tender}`}
                        inputMode="decimal"
                        autoComplete="off"
                        placeholder="0.00"
                        disabled={createClose.isPending}
                        {...form.register(`cards.${machine.tender}.counted`)}
                      />
                    }
                    reasonInput={
                      <Input
                        id={`card-${machine.tender}-reason`}
                        autoComplete="off"
                        placeholder="e.g. a sale was rung up on the wrong machine"
                        disabled={createClose.isPending}
                        {...form.register(`cards.${machine.tender}.reason`)}
                      />
                    }
                  />
                );
              })
            ) : cards.isError ? (
              <div className="border-line rounded-lg border p-4">
                <p className="text-ink text-sm">Could not load the card machine figures.</p>
                <Button
                  type="button"
                  className="mt-3"
                  variant="secondary"
                  onClick={() => cards.refetch()}
                >
                  Try again
                </Button>
              </div>
            ) : (
              <p className="text-muted text-sm">Loading the card machine figures…</p>
            )}

            <Field
              label="Note (optional)"
              htmlFor="note"
              error={form.formState.errors.note?.message}
              hint="Anything worth remembering about today's drawer."
            >
              <Input
                id="note"
                autoComplete="off"
                placeholder="e.g. £5 float note taken for parking"
                disabled={createClose.isPending}
                {...form.register('note')}
              />
            </Field>

            {form.formState.errors.root?.message ? (
              <p
                role="alert"
                className="border-warning bg-warning/10 text-ink rounded-md border px-3 py-2 text-sm"
              >
                {form.formState.errors.root.message}
              </p>
            ) : null}

            <div>
              <Button type="submit" disabled={isPending || !machines || createClose.isPending}>
                {createClose.isPending ? 'Recording…' : 'Record the count'}
              </Button>
            </div>
          </form>
        </section>
      )}

      <History todayClosed={Boolean(settled)} />
    </>
  );
}

/**
 * One card machine on the form (0132): what it should show, a box for what it says, and a reason box
 * that appears only when the two differ.
 */
function CardMachineFields({
  machine,
  counted,
  countedError,
  reasonError,
  countedInput,
  reasonInput,
}: {
  machine: CardMachineDay;
  counted: string;
  countedError?: string;
  reasonError?: string;
  countedInput: ReactNode;
  reasonInput: ReactNode;
}) {
  const typed = /^-?[0-9]+([.][0-9]{1,2})?$/.test(counted.trim()) ? pounds(Number(counted)) : null;
  const difference = typed === null ? 0 : typed - machine.expected;
  return (
    <fieldset className="border-line flex flex-col gap-3 rounded-lg border p-4">
      <legend className="text-ink px-1 text-sm font-semibold">{cardMachineName(machine)}</legend>
      <div>
        <p className="flex items-baseline justify-between gap-4 text-sm">
          <span className="text-ink font-semibold">Should show</span>
          <span className="text-ink tabular text-lg font-bold">{money(machine.expected)}</span>
        </p>
        <p className="text-muted mt-1 text-xs">
          Sales {money(machine.sales)} + repairs {money(machine.repairs)} − refunds{' '}
          {money(machine.refunds)}
        </p>
      </div>
      <Field
        label="Machine says"
        htmlFor={`card-${machine.tender}`}
        error={countedError}
        hint="Read it off the machine’s own end-of-day report, don’t copy the figure above."
      >
        {countedInput}
      </Field>
      {difference !== 0 ? (
        <Field
          label={`Reason for the ${money(Math.abs(difference))} ${difference < 0 ? 'short' : 'over'}`}
          htmlFor={`card-${machine.tender}-reason`}
          error={reasonError}
        >
          {reasonInput}
        </Field>
      ) : null}
    </fieldset>
  );
}

const money = (v: number) => formatGBP(v, { alwaysShowPennies: true });

/** A close's card machines, or that they weren't recorded (closed before 0132). Server figures. */
function CardMachineCounts({ machines }: { machines: DayCloseCardMachine[] | null | undefined }) {
  return (
    <div className="border-line mt-4 border-t pt-4">
      <p className="text-muted text-[11px] font-semibold uppercase tracking-[0.14em]">
        Card machines
      </p>
      {!machines ? (
        <p className="text-muted mt-2 text-sm">Not recorded for this day.</p>
      ) : (
        machines.map((machine) => (
          <div key={machine.tender} className="mt-3">
            <p className="text-ink text-sm font-semibold">{cardMachineName(machine)}</p>
            <div className="mt-2 grid gap-3 sm:grid-cols-3">
              <Figure label="Expected" value={machine.expected} />
              <Figure label="Machine said" value={machine.counted} />
              <Figure label="Difference" value={machine.variance} showSign />
            </div>
            <p className="text-muted mt-2 text-xs">
              Sales {money(machine.sales)} + repairs {money(machine.repairs)} − refunds{' '}
              {money(machine.refunds)}
            </p>
            {machine.reason ? (
              <p className="text-ink mt-1 break-words text-sm">
                <span className="text-muted">Reason:</span> {machine.reason}
              </p>
            ) : null}
          </div>
        ))
      )}
    </div>
  );
}

/** The result of a close: expected, counted, variance, and how it was reached. */
function ClosedPanel({ close, isToday }: { close: DayClose; isToday: boolean }) {
  return (
    <section className="bg-card border-line rounded-lg border p-6">
      <div className="flex items-start gap-3">
        <CheckCircle2 className="text-success mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <div>
          <h2 className="font-display text-ink text-lg font-extrabold uppercase leading-none tracking-tight">
            {isToday ? 'Today is closed' : `${close.date} is closed`}
          </h2>
          <p className="text-muted mt-1 text-sm">
            Recorded {formatDateTime(close.at)}. One close per trading day.
          </p>
        </div>
      </div>

      <div className="mt-5 grid gap-3 sm:grid-cols-3">
        <Figure label="Expected" value={close.expectedAmount} />
        <Figure label="Counted" value={close.countedAmount} />
        <Figure label="Difference" value={close.variance} showSign />
      </div>

      {close.varianceFlagged ? (
        <p className="border-warning bg-warning/10 text-ink mt-3 flex items-start gap-2 rounded-md border px-3 py-2 text-sm">
          <AlertTriangle className="text-warning mt-0.5 size-4 shrink-0" aria-hidden="true" />
          The drawer is short by more than £10. Worth a recount or a check of the petty cash book
          before anyone goes home.
        </p>
      ) : null}

      <p className="text-muted mt-3 text-xs">
        The difference is recorded as it stands. Most differences are a miscount or petty cash that
        never made it into the book.
      </p>

      {close.note ? (
        <p className="text-ink border-line mt-4 border-t pt-4 text-sm">
          <span className="text-muted text-[11px] font-semibold uppercase tracking-[0.14em]">
            Note
          </span>
          <br />
          {close.note}
        </p>
      ) : null}

      {close.breakdown ? (
        <Breakdown
          breakdown={close.breakdown}
          expected={close.expectedAmount}
          pettySeparate={!!close.pettyCash}
        />
      ) : (
        <p className="text-muted border-line mt-4 border-t pt-4 text-xs">
          No breakdown was stored for this close — it predates the breakdown being recorded.
        </p>
      )}

      {close.pettyCash ? <PettyCashCount petty={close.pettyCash} /> : null}

      <CardMachineCounts machines={close.cardMachines} />

      {isToday ? <TenderSplit /> : null}
    </section>
  );
}

/**
 * How today's takings split across tenders — the cash-versus-card view staff
 * asked for when reconciling the drawer.
 *
 * Two deliberate choices:
 *
 * It reads `GET /pos/today/report`, gated on `sales.today`, which the employee
 * template already holds. It does NOT use the transactions ledger, which is
 * gated on `payments.view` — that permission also opens the full payments
 * report and every historical transaction, which is a different thing from
 * "how did today split" and is not what was asked for. No permission needed
 * widening to build this.
 *
 * And it renders only AFTER the day is closed. Cash takings are a term in the
 * expected figure, so showing them beside an uncounted drawer hands the
 * operator the answer — which is the whole thing the blind count exists to
 * prevent, and why the client-side expected calculation was deleted from
 * /admin/cash earlier. Once the count is committed nothing can be influenced,
 * so the split is safe and useful here.
 */
function TenderSplit() {
  const { data, isPending, isError } = useTodayReport();

  if (isPending || isError || !data || data.byTender.length === 0) return null;

  const total = data.byTender.reduce((sum, t) => sum + t.total, 0);

  return (
    <div className="border-line mt-4 border-t pt-4">
      <p className="text-muted text-[11px] font-semibold uppercase tracking-[0.14em]">
        Today’s till takings by tender
      </p>
      <dl className="mt-2 grid gap-1.5">
        {[...data.byTender]
          .sort((a, b) => b.total - a.total)
          .map((t) => (
            <div
              key={t.tender ?? 'mixed'}
              className="bg-paper-2/60 flex items-center justify-between rounded-md px-2.5 py-1.5 text-[13px]"
            >
              <dt className="text-ink-2 font-semibold">{tenderLabel(t.tender)}</dt>
              <dd className="text-ink tabular font-bold">
                {formatGBP(t.total, { alwaysShowPennies: true })}
                <span className="text-muted ml-2 font-normal">
                  {t.count} {t.count === 1 ? 'payment' : 'payments'}
                </span>
              </dd>
            </div>
          ))}
      </dl>
      <p className="text-muted mt-2 text-xs">
        Counter sales and repairs only — {formatGBP(total, { alwaysShowPennies: true })} across all
        tenders; online orders are under Payments. Only the cash line touches the drawer; card and
        transfer never do.
      </p>
    </div>
  );
}

function Figure({
  label,
  value,
  showSign = false,
}: {
  label: string;
  value: number;
  showSign?: boolean;
}) {
  // A negative expected figure is a real trading day — a big cash payout with
  // few cash sales — not an error. It renders as a plain negative number.
  const text = formatGBP(value, { alwaysShowPennies: true });
  return (
    <div className="border-line rounded-lg border p-4">
      <p className="text-muted text-[11px] font-semibold uppercase tracking-[0.14em]">{label}</p>
      <p className="font-display text-ink tabular mt-1 text-[28px] font-extrabold leading-none tracking-tight">
        {showSign && value > 0 ? `+${text}` : text}
      </p>
    </div>
  );
}

/**
 * The petty cash tin's own count (client changes, Oct 2026 #7; 0121): apart from the drawer, with
 * how its expected figure was reached. All server figures.
 */
function PettyCashCount({ petty }: { petty: DayClosePettyCash }) {
  return (
    <div className="border-line mt-4 border-t pt-4">
      <p className="text-muted text-[11px] font-semibold uppercase tracking-[0.14em]">
        Petty cash — its own tin, not part of the drawer
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <Figure label="Petty cash expected" value={petty.expected} />
        <Figure label="Petty cash counted" value={petty.counted} />
        <Figure label="Difference" value={petty.variance} showSign />
      </div>
      <dl className="mt-3 flex flex-col gap-1.5 text-sm">
        {[
          { label: 'Opened with', value: petty.opening, sign: '' },
          { label: 'Petty cash in', value: petty.cashIn, sign: '+' },
          { label: 'Petty cash out', value: petty.cashOut, sign: '−' },
        ].map((row) => (
          <div key={row.label} className="flex items-baseline justify-between gap-4">
            <dt className="text-muted">
              <span className="text-ink/40 mr-1.5 font-semibold">{row.sign}</span>
              {row.label}
            </dt>
            <dd className="text-ink tabular font-medium">{money(row.value)}</dd>
          </div>
        ))}
      </dl>
      <p className="text-muted mt-2 text-xs">
        Tomorrow opens with the counted amount. Every Monday starts again at £0.
      </p>
    </div>
  );
}

/** How the server reached the expected figure. Signs shown, never re-derived. */
function Breakdown({
  breakdown,
  expected,
  pettySeparate = false,
}: {
  breakdown: DayCloseBreakdown;
  expected: number;
  /** Petty cash was its own pot that day (0121), so it is not a drawer term. */
  pettySeparate?: boolean;
}) {
  const rows: { label: string; value: number; sign: '+' | '−' }[] = [
    { label: 'Opening float', value: breakdown.floatOpen, sign: '+' },
    ...(pettySeparate
      ? []
      : [
          { label: 'Petty cash in', value: breakdown.pettyIn, sign: '+' as const },
          { label: 'Petty cash out', value: breakdown.pettyOut, sign: '−' as const },
        ]),
    { label: 'Cash sales', value: breakdown.cashSales, sign: '+' },
    { label: 'Cash taken on repairs', value: breakdown.cashRepairs, sign: '+' },
    { label: 'Cash refunds', value: breakdown.cashRefunds, sign: '−' },
    { label: 'Cash paid out for trade-ins', value: breakdown.cashPayouts, sign: '−' },
  ];

  return (
    <div className="border-line mt-4 border-t pt-4">
      <p className="text-muted text-[11px] font-semibold uppercase tracking-[0.14em]">
        How the expected figure was reached
      </p>
      <dl className="mt-3 flex flex-col gap-1.5">
        {rows.map((row) => (
          <div key={row.label} className="flex items-baseline justify-between gap-4 text-sm">
            <dt className="text-muted">
              <span className="text-ink/40 mr-1.5 font-semibold">{row.sign}</span>
              {row.label}
            </dt>
            <dd className="text-ink tabular font-medium">
              {formatGBP(row.value, { alwaysShowPennies: true })}
            </dd>
          </div>
        ))}
        <div className="border-line mt-1.5 flex items-baseline justify-between gap-4 border-t pt-2 text-sm">
          <dt className="text-ink font-semibold">Expected in the drawer</dt>
          <dd className="text-ink tabular font-bold">
            {formatGBP(expected, { alwaysShowPennies: true })}
          </dd>
        </div>
      </dl>
    </div>
  );
}

function History({
  todayClosed,
}: {
  /** Today's close is shown in the panel above, so the history starts after it. */
  todayClosed: boolean;
}) {
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const skip = todayClosed ? 1 : 0;
  const page = useDayClosesPage({
    limit: HISTORY_PAGE_SIZE,
    offset: skip + pageIndex * HISTORY_PAGE_SIZE,
  });
  const past = useMemo(() => page.data?.items ?? [], [page.data]);
  const isPending = page.isPending;

  const columns: ColumnDef<DayClose, unknown>[] = useMemo(
    () => [
      {
        accessorKey: 'date',
        header: 'Trading day',
        cell: ({ row }) => <span className="tabular font-medium">{row.original.date}</span>,
      },
      {
        accessorKey: 'expectedAmount',
        header: 'Expected',
        cell: ({ row }) => (
          <span className="tabular">
            {formatGBP(row.original.expectedAmount, { alwaysShowPennies: true })}
          </span>
        ),
      },
      {
        accessorKey: 'countedAmount',
        header: 'Counted',
        cell: ({ row }) => (
          <span className="tabular">
            {formatGBP(row.original.countedAmount, { alwaysShowPennies: true })}
          </span>
        ),
      },
      {
        accessorKey: 'variance',
        header: 'Difference',
        cell: ({ row }) => {
          const v = row.original.variance;
          const text = formatGBP(v, { alwaysShowPennies: true });
          if (row.original.varianceFlagged) {
            return (
              <span className="text-warning tabular inline-flex items-center gap-1 font-semibold">
                <AlertTriangle className="size-3.5" aria-label="Short by more than £10" />
                {text}
              </span>
            );
          }
          return <span className="tabular">{v > 0 ? `+${text}` : text}</span>;
        },
      },
      {
        id: 'cards',
        header: 'Card machines',
        cell: ({ row }) => {
          const recorded = row.original.cardMachines;
          if (!recorded) return <span className="text-muted/60 text-xs">Not recorded</span>;
          const off = recorded.filter((m) => m.variance !== 0);
          if (off.length === 0) return <span>Match</span>;
          return (
            <span className="text-warning tabular font-semibold">
              {off
                .map(
                  (m) =>
                    `Card ${m.tender === 'pos1' ? 1 : 2}: ${m.variance > 0 ? '+' : ''}${money(m.variance)}`,
                )
                .join(', ')}
            </span>
          );
        },
      },
      {
        id: 'breakdown',
        header: '',
        cell: ({ row }) =>
          row.original.breakdown ? (
            <button
              type="button"
              onClick={() => setOpenRow(openRow === row.original.id ? null : row.original.id)}
              className="text-muted hover:text-ink text-xs underline underline-offset-2"
            >
              {openRow === row.original.id ? 'Hide breakdown' : 'Breakdown'}
            </button>
          ) : (
            <span className="text-muted/60 text-xs">Not recorded</span>
          ),
      },
    ],
    [openRow],
  );

  const opened = past.find((c) => c.id === openRow);

  return (
    <section className="mt-8">
      <h2 className="font-display text-ink mb-3 text-lg font-extrabold uppercase leading-none tracking-tight">
        Previous closes
      </h2>
      <DataTable
        data={past}
        columns={columns}
        isLoading={isPending}
        isError={page.isError}
        onRetry={() => page.refetch()}
        searchable={false}
        pageSize={HISTORY_PAGE_SIZE}
        server={{
          total: Math.max(0, (page.data?.total ?? 0) - skip),
          pageIndex,
          onPageChange: setPageIndex,
        }}
        empty={{
          title: 'No previous closes',
          description: 'Once a trading day is closed it will be listed here with its breakdown.',
        }}
      />
      {opened?.breakdown ? (
        <div className="bg-card border-line mt-3 rounded-lg border p-5">
          <p className="text-ink text-sm font-semibold">{opened.date}</p>
          <Breakdown
            breakdown={opened.breakdown}
            expected={opened.expectedAmount}
            pettySeparate={!!opened.pettyCash}
          />
          {opened.pettyCash ? <PettyCashCount petty={opened.pettyCash} /> : null}
          <CardMachineCounts machines={opened.cardMachines} />
        </div>
      ) : null}
    </section>
  );
}
