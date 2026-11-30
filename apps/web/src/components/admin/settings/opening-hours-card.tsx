'use client';

import { useEffect, useState } from 'react';
import { useUpdateSettings } from '@/lib/data/hooks';
import type { ShopSettings } from '@/lib/data/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

/**
 * Opening hours for the shop the Settings screen is showing.
 *
 * Until this existed there was no way to set a shop's hours anywhere in the dashboard — the Shops
 * screen said they were "set in Settings", and Settings had no hours on it. The only hours in the
 * system were the ones migration 0034 seeded for the first shop, so a shop added later showed no
 * hours on the website and nobody could fill them in.
 *
 * TWO THINGS HERE ARE LOAD-BEARING, and both are why this writes a fixed seven rows in a fixed
 * order rather than letting the owner add, remove or reorder them:
 *
 *   1. `day` must stay exactly 'Mon' … 'Sun'. The API decides whether a silent print agent is
 *      `asleep` or `down` by matching today's London weekday against these labels
 *      (apps/api/src/lib/printHealth.ts). A label it cannot match reads as "shop closed", which
 *      would make a dead printer look like a normal night.
 *   2. The order IS the meaning. The website groups consecutive days with the same hours into
 *      "Mon–Fri" by walking the array in order (`groupedHours`), so a shuffled array would print
 *      nonsense like "Sun–Tue" in the footer.
 *
 * Read defensively: the stored value is loose jsonb, so a row with a missing field or a shop with
 * no hours at all (`[]`) fills in from the defaults instead of throwing. A hard parse here would
 * take the whole Settings screen down for that shop, which is exactly the bug that made this
 * screen unreachable for the second shop in the first place.
 */

/** Monday first, and all seven always present — see the note above on order. */
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

const DAY_NAMES: Record<string, string> = {
  Mon: 'Monday',
  Tue: 'Tuesday',
  Wed: 'Wednesday',
  Thu: 'Thursday',
  Fri: 'Friday',
  Sat: 'Saturday',
  Sun: 'Sunday',
};

interface Row {
  day: string;
  open: string;
  close: string;
  closed: boolean;
}

/** A shop with no hours yet opens on the shop's usual week, for the owner to correct. */
const BLANK: Row[] = DAYS.map((day) => ({
  day,
  open: '09:00',
  close: '18:00',
  closed: day === 'Sun',
}));

/** 'HH:MM' from whatever is stored — jsonb may hold 'HH:MM:SS', a number, or nothing. */
function asTime(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const match = /^([01]\d|2[0-3]):([0-5]\d)/.exec(value.trim());
  return match ? `${match[1]}:${match[2]}` : fallback;
}

/** The seven rows, in order, from the loose stored value. */
function toRows(stored: ShopSettings['openingHours']): Row[] {
  if (!Array.isArray(stored) || stored.length === 0) return BLANK;
  const byDay = new Map<string, Record<string, unknown>>();
  for (const entry of stored) {
    if (entry && typeof entry.day === 'string') byDay.set(entry.day.trim().slice(0, 3), entry);
  }
  return DAYS.map((day, i) => {
    const entry = byDay.get(day);
    if (!entry) return BLANK[i]!;
    return {
      day,
      open: asTime(entry.open, BLANK[i]!.open),
      close: asTime(entry.close, BLANK[i]!.close),
      // Anything other than an explicit `false` with usable times counts as closed only when the
      // stored flag says so — a missing flag means open, matching how the website reads it.
      closed: entry.closed === true,
    };
  });
}

/** Minutes since midnight, for comparing the two times of one day. */
function minutes(time: string): number {
  const [h, m] = time.split(':');
  return Number(h) * 60 + Number(m);
}

export function OpeningHoursCard({ settings }: { settings: ShopSettings }) {
  const updateSettings = useUpdateSettings();
  const [rows, setRows] = useState<Row[]>(BLANK);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setRows(toRows(settings.openingHours));
    setError(null);
  }, [settings]);

  const setRow = (day: string, patch: Partial<Row>) => {
    setRows((cur) => cur.map((r) => (r.day === day ? { ...r, ...patch } : r)));
    setError(null);
  };

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    // Checked before anything is sent: a closing time at or before the opening one would show as
    // "09:00–09:00" on the website and read as open all day to the printer check.
    const bad = rows.find((r) => !r.closed && minutes(r.close) <= minutes(r.open));
    if (bad) {
      setError(`${DAY_NAMES[bad.day]} closes before it opens.`);
      return;
    }
    setError(null);
    updateSettings.mutate({
      openingHours: rows.map((r) => ({
        day: r.day,
        open: r.closed ? null : r.open,
        close: r.closed ? null : r.close,
        closed: r.closed,
      })),
    });
  };

  return (
    <form onSubmit={save} className="border-line bg-card grid gap-4 rounded-lg border p-5">
      <div>
        <h2 className="font-display text-ink text-sm font-extrabold uppercase tracking-[0.06em]">
          Opening hours
        </h2>
        <p className="text-muted mt-1 text-xs">
          This shop&rsquo;s own hours — they show on the website and on the Find us page, and the
          printer check uses them to tell a printer that is off overnight from one that has failed.
          Switch a day off with Closed.
        </p>
      </div>

      {/*
        Stacked, not one wide row: this card sits in a half-width column, so a day name, two time
        boxes and the Closed tick side by side put the tick past the right edge at 1024 — and
        nothing in admin may need sideways scrolling to reach it (the shop PCs have a mouse only).
      */}
      <div className="grid gap-2">
        {rows.map((row) => (
          <div key={row.day} className="border-line border-b pb-3 last:border-0 last:pb-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-ink text-sm font-semibold">{DAY_NAMES[row.day]}</span>
              <label className="text-muted flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  aria-label={`${DAY_NAMES[row.day]} closed`}
                  className="border-line size-4 rounded"
                  checked={row.closed}
                  onChange={(e) => setRow(row.day, { closed: e.target.checked })}
                />
                Closed
              </label>
            </div>
            {row.closed ? null : (
              <div className="mt-2 grid grid-cols-2 gap-2">
                <label className="grid gap-1">
                  <span className="text-muted text-[11px] font-bold uppercase tracking-[0.08em]">
                    Opens
                  </span>
                  <Input
                    type="time"
                    aria-label={`${DAY_NAMES[row.day]} opening time`}
                    value={row.open}
                    onChange={(e) => setRow(row.day, { open: e.target.value })}
                  />
                </label>
                <label className="grid gap-1">
                  <span className="text-muted text-[11px] font-bold uppercase tracking-[0.08em]">
                    Closes
                  </span>
                  <Input
                    type="time"
                    aria-label={`${DAY_NAMES[row.day]} closing time`}
                    value={row.close}
                    onChange={(e) => setRow(row.day, { close: e.target.value })}
                  />
                </label>
              </div>
            )}
          </div>
        ))}
      </div>

      {error ? (
        <p className="border-line rounded-ui border px-3 py-2 text-xs font-semibold text-red-700">
          {error}
        </p>
      ) : null}

      <div className="flex justify-end">
        <Button type="submit" disabled={updateSettings.isPending}>
          {updateSettings.isPending ? 'Saving…' : 'Save opening hours'}
        </Button>
      </div>
    </form>
  );
}
