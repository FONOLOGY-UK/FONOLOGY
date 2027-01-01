'use client';

import { Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ArrowLeft, Lock, LogIn, LogOut } from 'lucide-react';
import {
  useLockSession,
  useSession,
  useUnshippedOrderCount,
  useSettings,
  useSignOut,
  useTodaySummary,
} from '@/lib/data/hooks';
import { formatGBP } from '@/lib/data/types';
import { FROM_ADMIN_PARAM } from '@/lib/till-link';
import { POS_TABS, can } from '@/lib/permissions.config';
import { useStaffRole, useStaffPermissions } from '@/components/shared/can';
import { FloatPrompt } from '@/components/admin/float-prompt';
import { PinLock } from '@/components/admin/pin-lock';
import { PinSetup, useNeedsPin } from '@/components/shared/pin-setup';
import { useTillShop } from './use-till-shop';
import { cn } from '@/lib/utils';

/**
 * Employee panel shell (item 8): a top tab bar built for a counter — large
 * touch targets, no sidebar to reach across. Tabs are DERIVED from
 * permissions.config.ts: change a permission there and the tab (and its
 * route access) appears or disappears — no edits here.
 *
 * Employees see today's total only (permission `sales.today`); analytics,
 * history and margins stay behind the admin.
 *
 * `<PinLock />` was missing from this shell entirely until Step 4's
 * verification pass (Aug 2026). `POST /pos/sales` is gated by
 * `requireUnlocked` — so the server has always expected a locked staff
 * session to be reachable at the till — but nothing here could ever show
 * the lock screen or let anyone type a PIN to clear it. A session locked
 * while the till was open (the admin-shell idle timer, or the same staff
 * account open in a second tab) would have left every sale failing with a
 * 423 and no way back in short of signing out. `route-guard.tsx` was
 * checked and only gates on permission, never on `session.locked` — this
 * really was the only place it could have been handled. Same component
 * admin-shell uses, so the exemption logic in `ui/dialog.tsx` (never fight
 * a `role="dialog"` element for focus) already covers it here too.
 */
export function PosShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const role = useStaffRole('employee');
  const permissions = useStaffPermissions();
  const { data: session, isPending: sessionPending } = useSession();
  // Which shop this till is, and whether it is the hub (which decides two of the tabs).
  const { shop: tillShop, isHub } = useTillShop();
  // Only owners can be answered here (settings.manage). For counter
  // staff this used to fire, be refused, and be retried on every till load —
  // the fallback below already covers them, so simply do not ask.
  const { data: settings } = useSettings({ enabled: can(role, 'settings.manage', permissions) });
  const { mutate: lockSessionMutate } = useLockSession();
  // "Back to Admin Panel": only for an admin who opened the till from the Admin Panel (the link
  // carries `from=admin`; the till remembers it for this tab so it survives moving between till
  // screens). Counter staff never see it: it also needs the admin permission, and a PIN-only
  // session can't use the Admin Panel at all.
  const [cameFromAdmin, setCameFromAdmin] = useState(false);
  useEffect(() => {
    if (window.location.search.includes(FROM_ADMIN_PARAM)) {
      window.sessionStorage.setItem('fnl_till_from_admin', '1');
    }
    setCameFromAdmin(window.sessionStorage.getItem('fnl_till_from_admin') === '1');
  }, [pathname]);
  const signOut = useSignOut();
  // Only for staff who hold sales.today: for anyone else the API refuses it with a 403, and
  // this polls every minute — so without the gate, a till would be refused once a minute all day.
  const today = useTodaySummary({
    enabled: !sessionPending && can(role, 'sales.today', permissions),
  });

  // Hold off rendering permission-gated tabs until the session (and with it,
  // the real per-person permission set) has resolved — otherwise `can()`
  // briefly falls back to the coarse role map and can flash a tab the signed-
  // in person doesn't actually hold (e.g. Promotions for counter staff).
  // A tab for only the hub or only the other shops waits until the till knows which it is.
  const tabs = sessionPending
    ? []
    : POS_TABS.filter(
        (tab) =>
          can(role, tab.permission, permissions) &&
          (!tab.shops || (isHub !== undefined && (tab.shops === 'hub') === isHub)),
      );
  const mainTabs = tabs.filter((tab) => !tab.manage);
  const manageTabs = tabs.filter((tab) => tab.manage);
  const inManage = manageTabs.some((tab) => pathname.startsWith(tab.href));
  const staffName = session?.kind === 'staff' ? session.name : 'Counter';
  // Same computation as admin-shell — the server session is the only source
  // of truth (see PinLock's own comment: a reload cannot lift this).
  const isStaff = session?.kind === 'staff';
  const locked = isStaff ? (session.locked ?? false) : false;
  const needsPin = useNeedsPin();
  const hasOrdersTab = tabs.some((tab) => tab.href === '/pos/orders');
  const { data: unshipped = 0 } = useUnshippedOrderCount(hasOrdersTab && !locked && !needsPin);
  const lock = useCallback(() => {
    // With no PIN there would be nothing to unlock it with.
    if (isStaff && !needsPin) lockSessionMutate(undefined);
  }, [isStaff, needsPin, lockSessionMutate]);

  // ---- idle timeout -> screen lock (same pattern as admin-shell; never
  // loses the ticket — it's an overlay, not a navigation) ----
  //
  // `GET /admin/settings` requires `settings.manage`, which counter staff
  // never hold — deliberately: idleLockMinutes tells an attacker how long an
  // unattended till stays open (see the comment on it in
  // apps/api/src/routes/shop.routes.ts). So `settings` is never just
  // "loading" here, it's permanently unavailable for this audience, and
  // admin-shell's `!settings` early-return would silently turn this whole
  // feature off for exactly the role it's for. Same gap, same fix already
  // used for `floatTarget` in float-prompt.tsx: fall back to the shop's
  // actual default (`idleLockMinutes: 5`) rather than never
  // locking. A manager who changes the real value from Settings still gets
  // the real number here — this only matters for the till's own display.
  // Round 5 Phase 2 #4 — a staff member's own override (session.idleLockMinutes)
  // wins over the shop default whenever they've set one.
  const idleLockMinutes =
    (isStaff ? session.idleLockMinutes : null) ?? settings?.idleLockMinutes ?? 5;
  const lastActive = useRef(Date.now());
  useEffect(() => {
    const touch = () => {
      lastActive.current = Date.now();
    };
    window.addEventListener('pointerdown', touch, { passive: true });
    window.addEventListener('keydown', touch, { passive: true });
    window.addEventListener('scroll', touch, { passive: true });
    const interval = setInterval(() => {
      if (locked) return;
      if (Date.now() - lastActive.current > idleLockMinutes * 60_000) lock();
    }, 15_000);
    return () => {
      window.removeEventListener('pointerdown', touch);
      window.removeEventListener('keydown', touch);
      window.removeEventListener('scroll', touch);
      clearInterval(interval);
    };
  }, [locked, idleLockMinutes, lock]);

  // Same fix as admin-shell.tsx: a signed-out visitor at /pos was getting
  // the full till chrome (tabs, "—" everywhere) instead of being sent to the
  // staff door. Every data call was already correctly 401ing server-side —
  // this is purely "stop rendering a shell with nothing behind it."
  useEffect(() => {
    if (!sessionPending && session?.kind !== 'staff') {
      router.replace('/staff-login');
    }
  }, [sessionPending, session, router]);

  if (sessionPending || session?.kind !== 'staff') return null;

  return (
    <div className="bg-background text-foreground flex min-h-screen flex-col lg:h-screen">
      <header className="bg-void text-bone sticky top-0 z-40 print:hidden">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-2.5 2xl:flex-nowrap">
          <p className="font-display mr-auto text-base font-extrabold uppercase tracking-tight 2xl:mr-0">
            Fonology<span className="text-red">.</span>{' '}
            <span className="text-bone/40 text-[10px] tracking-[0.22em]">Counter</span>
            {tillShop ? (
              <span className="text-bone/70 ml-1.5 text-[10px] tracking-[0.18em]">
                · {tillShop.name}
              </span>
            ) : null}
          </p>

          {/* Twelve tabs don’t fit beside the logo and takings on a till narrower than 1536px:
              below 2xl they take a row of their own, tightened up, and wrap. The shop's PCs have
              only a mouse, so nothing here may depend on scrolling sideways. */}
          <nav
            className="order-last flex basis-full flex-wrap gap-0.5 2xl:order-none 2xl:flex-1 2xl:basis-auto min-[1800px]:gap-1"
            aria-label="Counter"
          >
            {mainTabs.map((tab) => {
              const active =
                tab.href === '/pos' ? pathname === '/pos' : pathname.startsWith(tab.href);
              return (
                <Link
                  key={tab.href}
                  href={tab.href}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'whitespace-nowrap rounded-md px-2.5 py-2 text-[12px] font-bold uppercase tracking-normal transition-colors duration-150 2xl:px-2 min-[1800px]:px-3 min-[1800px]:text-[13px] min-[1800px]:tracking-[0.04em]',
                    active ? 'bg-red text-white' : 'text-bone/60 hover:text-bone hover:bg-white/5',
                  )}
                >
                  {tab.label}
                  {tab.href === '/pos/orders' && unshipped ? (
                    <span
                      className="bg-ember ml-1.5 inline-flex min-w-[1.25rem] items-center justify-center rounded-full px-1.5 text-[11px] font-bold leading-5 text-white"
                      aria-label={`${unshipped} online orders waiting`}
                    >
                      {unshipped}
                    </span>
                  ) : null}
                </Link>
              );
            })}
            {manageTabs[0] ? (
              <Link
                href={manageTabs[0].href}
                aria-current={inManage ? 'page' : undefined}
                className={cn(
                  'whitespace-nowrap rounded-md px-2.5 py-2 text-[12px] font-bold uppercase tracking-normal transition-colors duration-150 2xl:px-2 min-[1800px]:px-3 min-[1800px]:text-[13px] min-[1800px]:tracking-[0.04em]',
                  inManage ? 'bg-red text-white' : 'text-bone/60 hover:text-bone hover:bg-white/5',
                )}
              >
                Manage
              </Link>
            ) : null}
          </nav>

          {!sessionPending && can(role, 'sales.today', permissions) ? (
            <p
              className="tabular border-r border-white/10 pr-4 text-right text-[13px] leading-tight"
              title="Today's takings — the only sales figure on this panel"
            >
              <span className="text-bone font-extrabold">
                {today.data ? formatGBP(today.data.total) : '—'}
              </span>
              <br />
              <span className="text-bone/45 text-[10px] uppercase tracking-[0.14em]">
                Today · {today.data?.sales ?? 0} sales
              </span>
            </p>
          ) : null}

          <div className="flex items-center gap-2">
            {cameFromAdmin && can(role, 'settings.manage', permissions) && !session?.posOnly ? (
              <Link
                href="/admin/jobs"
                onClick={() => window.sessionStorage.removeItem('fnl_till_from_admin')}
                className="text-bone/80 hover:text-bone flex items-center gap-1.5 whitespace-nowrap rounded-md border border-white/20 px-2.5 py-1.5 text-[12px] font-bold uppercase tracking-normal transition-colors hover:bg-white/10"
              >
                <ArrowLeft className="size-3.5" aria-hidden="true" />
                Back to Admin Panel
              </Link>
            ) : null}
            <span className="text-bone/70 max-w-[140px] truncate text-[13px] font-semibold">
              {staffName}
            </span>
            <button
              onClick={lock}
              className="text-bone/50 hover:text-bone rounded-md p-2 transition-colors"
              title="Lock the till (PIN to resume — nothing is lost)"
            >
              <Lock className="size-4" aria-hidden="true" />
              <span className="sr-only">Lock till</span>
            </button>
            {session?.kind === 'staff' ? (
              <button
                // Land on the staff door, not a signed-out till. Without this
                // the counter is left on /pos with no session, which looks
                // like a broken screen rather than a finished shift.
                onClick={() => {
                  window.sessionStorage.removeItem('fnl_till_from_admin');
                  signOut.mutate(undefined, { onSuccess: () => router.push('/staff-login') });
                }}
                className="text-bone/50 hover:text-bone rounded-md p-2 transition-colors"
                title="Sign out"
              >
                <LogOut className="size-4" aria-hidden="true" />
                <span className="sr-only">Sign out</span>
              </button>
            ) : (
              <Link
                href="/staff-login"
                className="text-bone/50 hover:text-bone rounded-md p-2 transition-colors"
                title="Staff sign in"
              >
                <LogIn className="size-4" aria-hidden="true" />
                <span className="sr-only">Staff sign in</span>
              </Link>
            )}
          </div>
        </div>
        {inManage ? (
          <nav
            className="flex flex-wrap gap-0.5 border-t border-white/10 px-4 py-1.5"
            aria-label="Manage"
          >
            {manageTabs.map((tab) => {
              const active = pathname.startsWith(tab.href);
              return (
                <Link
                  key={tab.href}
                  href={tab.href}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'whitespace-nowrap rounded-md px-2.5 py-1.5 text-[12px] font-semibold transition-colors duration-150',
                    active
                      ? 'bg-white/15 text-white'
                      : 'text-bone/60 hover:text-bone hover:bg-white/5',
                  )}
                >
                  {tab.label}
                </Link>
              );
            })}
          </nav>
        ) : null}
      </header>

      {/* From lg the shell is exactly the screen tall and main takes what the header
          leaves, so the till grid can fill it (h-full) whether the header is one row
          or two — it used to subtract a hardcoded 53px. */}
      <main className="min-w-0 flex-1 lg:min-h-0 lg:overflow-y-auto">
        <Suspense fallback={null}>{children}</Suspense>
      </main>

      <PinLock allowSwitching />
      <PinSetup />
      {locked || needsPin ? null : <FloatPrompt />}
    </div>
  );
}
