'use client';

import { Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  ArrowDownLeft,
  Banknote,
  CalendarCheck,
  CreditCard,
  ExternalLink,
  FileText,
  HelpCircle,
  Gauge,
  Inbox,
  Layers,
  Lock,
  LogIn,
  LogOut,
  Menu,
  Package,
  Percent,
  Printer,
  Settings,
  ShoppingBag,
  Smartphone,
  SlidersHorizontal,
  Store,
  Truck,
  MessageSquare,
  PackagePlus,
  ScanBarcode,
  Link2,
  History,
  Star,
  Tag,
  Undo2,
  Users,
  Wallet,
  Wrench,
  X,
} from 'lucide-react';
import {
  useLockSession,
  useSession,
  useSettings,
  useSignOut,
  useUnshippedOrderCount,
} from '@/lib/data/hooks';
import { useStaffPermissions } from '@/components/shared/can';
import { type Permission } from '@/lib/permissions.config';
import { cn } from '@/lib/utils';
import { FloatPrompt } from './float-prompt';
import { PinSetup, useNeedsPin } from '@/components/shared/pin-setup';
import { PinLock } from './pin-lock';
import { ShopSwitcher } from './shop-switcher';
import { AllShopsViewOnlyGuard } from './all-shops-guard';
import { ShopConfirmDialog } from './shop-confirm-dialog';

/**
 * Admin app shell (item 7): dark bench-wall sidebar against the paper work
 * canvas. Deliberately quiet — the storefront is the show, this is the
 * back of house. Motion is 150ms colour transitions only.
 */

interface NavEntry {
  label: string;
  href: string;
  icon: typeof Gauge;
  /**
   * Hide this entry unless the viewer holds the permission. Optional: entries
   * without one are shown to any staff member reaching the admin panel, which
   * is how every entry here behaved before. UX only — the server is the real
   * boundary and refuses the request regardless.
   */
  permission?: Permission;
}

const NAV_GROUPS: { heading: string | null; items: NavEntry[] }[] = [
  {
    heading: null,
    items: [{ label: 'Overview', href: '/admin', icon: Gauge }],
  },
  {
    heading: 'Operations',
    items: [
      { label: 'Online orders', href: '/admin/orders', icon: ShoppingBag },
      { label: 'Jobs', href: '/admin/jobs', icon: Wrench },
      {
        // Round 4 #FEAT-03: was "Form Submissions" — this page is
        // specifically the mail-in repair booking queue (sell-in already
        // has its own surface, Trade-ins/"Sell In Requests" below), and the
        // old label didn't say that.
        label: 'Repair Requests',
        href: '/admin/submissions',
        icon: Inbox,
        permission: 'jobs.manage',
      },
      { label: 'Returns', href: '/admin/returns', icon: Undo2 },
      { label: 'Cash drawer', href: '/admin/cash', icon: Banknote },
      {
        label: 'Close the day',
        href: '/admin/day-close',
        icon: CalendarCheck,
        permission: 'cash.manage',
      },
      {
        // Round 4 #FEAT-04: moved from Money, renamed from "Trade-ins" —
        // same page (/admin/trade-ins), same permission gate.
        label: 'Sell In Requests',
        href: '/admin/trade-ins',
        icon: ArrowDownLeft,
        permission: 'tradein.manage',
      },
    ],
  },
  {
    heading: 'Catalogue',
    items: [
      { label: 'Inventory', href: '/admin/inventory', icon: Package },
      // The two inventory logs (0103/0104) — separate pages by the client's rule, never combined.
      { label: 'Goods in', href: '/admin/goods-in', icon: PackagePlus, permission: 'reports.view' },
      {
        label: 'Barcode register',
        href: '/admin/goods-in/barcodes',
        icon: ScanBarcode,
        permission: 'reports.view',
      },
      {
        label: 'Matching barcodes',
        href: '/admin/barcode-matches',
        icon: Link2,
        permission: 'inventory.manage',
      },
      { label: 'Logs', href: '/admin/logs', icon: History, permission: 'reports.view' },
      {
        label: 'Categories',
        href: '/admin/categories',
        icon: Layers,
        // Matches the API's own gate on every /admin/categories route.
        permission: 'inventory.manage',
      },
      { label: 'Promotions', href: '/admin/promotions', icon: Percent },
      { label: 'Labels', href: '/admin/labels', icon: Tag },
      {
        label: 'Device Models',
        href: '/admin/devices',
        icon: Smartphone,
        permission: 'inventory.manage',
      },
      {
        // Round 5 #33 (admin half) — repair problems + part-quality pricing.
        // Same permission gate as Device Models, right below it: both are
        // the same tier of catalogue upkeep, and both feed the Repair flow.
        label: 'Repair Types',
        href: '/admin/repair-types',
        icon: SlidersHorizontal,
        permission: 'inventory.manage',
      },
    ],
  },
  {
    heading: 'Money',
    items: [
      { label: 'Payments', href: '/admin/payments', icon: CreditCard },
      { label: 'Counter Sales', href: '/admin/sales', icon: Wallet },
      // Change request item 10 — the misc lines still waiting for a cost
      // price. Under Money rather than Catalogue because what it protects is
      // the profit figure, not the stock list. 'costs.view' matches the
      // endpoints and the page's own RouteGuard.
      {
        label: 'Missing costs',
        href: '/admin/misc-costs',
        icon: HelpCircle,
        permission: 'costs.view',
      },
      { label: 'Reports', href: '/admin/reports', icon: FileText },
    ],
  },
  {
    heading: 'Team',
    items: [
      { label: 'Staff', href: '/admin/staff', icon: Users },
      {
        label: 'Shops',
        href: '/admin/shops',
        icon: Store,
        permission: 'settings.manage',
      },
      {
        label: 'Notifications',
        href: '/admin/notifications',
        icon: MessageSquare,
        permission: 'settings.manage',
      },
      {
        label: 'Delivery',
        href: '/admin/delivery',
        icon: Truck,
        permission: 'settings.manage',
      },
      {
        label: 'Printers',
        href: '/admin/printing',
        icon: Printer,
        // GET /print/agents enforces this server-side too — the nav guard is
        // for tidiness, not security.
        permission: 'settings.manage',
      },
      {
        label: 'Reviews',
        href: '/admin/reviews',
        icon: Star,
        permission: 'reviews.manage',
      },
      { label: 'Settings', href: '/admin/settings', icon: Settings },
    ],
  },
];

export function AdminShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { data: settings } = useSettings();
  const { data: session, isPending: sessionPending } = useSession();
  const { mutate: lockSessionMutate } = useLockSession();
  const signOut = useSignOut();

  // Locking goes to the server (`staff_sessions.locked`) so a reload can't undo it.
  const isStaff = session?.kind === 'staff';
  const locked = isStaff ? (session.locked ?? false) : false;
  const needsPin = useNeedsPin();
  const { data: unshipped = 0 } = useUnshippedOrderCount(isStaff && !locked && !needsPin);
  const lock = useCallback(() => {
    // With no PIN there would be nothing to unlock it with.
    if (isStaff && !needsPin) lockSessionMutate(undefined);
  }, [isStaff, needsPin, lockSessionMutate]);
  const [mobileOpen, setMobileOpen] = useState(false);
  // Nav entries that declare a permission are hidden without it. UX only —
  // the server refuses the request either way.
  const staffPermissions = useStaffPermissions();

  // ---- idle timeout -> screen lock (never loses work; it's an overlay) ----
  const lastActive = useRef(Date.now());
  useEffect(() => {
    const touch = () => {
      lastActive.current = Date.now();
    };
    window.addEventListener('pointerdown', touch, { passive: true });
    window.addEventListener('keydown', touch, { passive: true });
    window.addEventListener('scroll', touch, { passive: true });
    const interval = setInterval(() => {
      if (locked || !settings) return;
      // Round 5 Phase 2 #4 — a staff member's own override wins over the
      // shop default, same as pos-shell.tsx.
      const minutes = (isStaff ? session.idleLockMinutes : null) ?? settings.idleLockMinutes;
      if (Date.now() - lastActive.current > minutes * 60_000) lock();
    }, 15_000);
    return () => {
      window.removeEventListener('pointerdown', touch);
      window.removeEventListener('keydown', touch);
      window.removeEventListener('scroll', touch);
      clearInterval(interval);
    };
  }, [locked, settings, lock, isStaff, session]);

  // Close the mobile drawer on navigation.
  useEffect(() => setMobileOpen(false), [pathname]);

  // No valid staff session -> the whole shell (nav, zeroed widgets, "the
  // analytics didn't load") was rendering anyway, every data call quietly
  // 401ing server-side. Not a leak (nothing real ever reached the page) but
  // it read as broken to anyone who landed here signed out. Wait for the
  // session query to actually settle first — redirecting on the loading
  // flash would bounce a real signed-in staff member on every hard refresh.
  useEffect(() => {
    if (!sessionPending && session?.kind !== 'staff') {
      router.replace('/staff-login');
    }
  }, [sessionPending, session, router]);

  const today = new Date().toLocaleDateString('en-GB', {
    timeZone: 'Europe/London',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });

  const sidebar = (
    <div className="bg-void text-bone flex h-full flex-col">
      <div className="border-b border-white/10 px-5 py-5">
        <Link
          href="/admin"
          className="font-display text-lg font-extrabold uppercase tracking-tight"
        >
          Fonology<span className="text-red">.</span>
        </Link>
        <p className="text-bone/40 mt-0.5 text-[10px] font-bold uppercase tracking-[0.22em]">
          Back of house
        </p>
      </div>

      <ShopSwitcher />

      <nav className="flex-1 overflow-y-auto px-3 py-4" aria-label="Admin">
        {NAV_GROUPS.map((group, gi) => (
          <div key={gi} className={cn(gi > 0 && 'mt-5')}>
            {group.heading ? (
              <p className="text-bone/35 mb-1.5 px-2 text-[10px] font-bold uppercase tracking-[0.2em]">
                {group.heading}
              </p>
            ) : null}
            <ul className="grid gap-0.5">
              {group.items.map((item) => {
                // Gate on the REAL per-person set, not can()'s role fallback:
                // the role map would still offer a link whose grant was
                // removed from this person. With no staff session yet (still
                // loading) the entry stays visible, like every other entry.
                if (
                  item.permission &&
                  staffPermissions &&
                  !staffPermissions.includes(item.permission)
                ) {
                  return null;
                }
                // The longest matching link wins, so /admin/goods-in/barcodes lights up only
                // "Barcode register", not "Goods in" as well.
                const active =
                  item.href === '/admin'
                    ? pathname === '/admin'
                    : pathname.startsWith(item.href) &&
                      !NAV_GROUPS.some((g) =>
                        g.items.some(
                          (other) =>
                            other.href.length > item.href.length &&
                            other.href.startsWith(item.href) &&
                            pathname.startsWith(other.href),
                        ),
                      );
                const Icon = item.icon;
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'relative flex items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] font-semibold transition-colors duration-150',
                        active
                          ? 'text-bone bg-white/[0.07]'
                          : 'text-bone/55 hover:text-bone hover:bg-white/[0.04]',
                      )}
                    >
                      {active ? (
                        <span
                          className="bg-red absolute left-0 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-full"
                          aria-hidden="true"
                        />
                      ) : null}
                      <Icon className="size-4 shrink-0" aria-hidden="true" />
                      {item.label}
                      {item.href === '/admin/orders' && unshipped ? (
                        <span
                          className="bg-red ml-auto inline-flex min-w-[1.25rem] items-center justify-center rounded-full px-1.5 text-[11px] font-bold leading-5 text-white"
                          aria-label={`${unshipped} online orders waiting`}
                        >
                          {unshipped}
                        </span>
                      ) : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div className="border-t border-white/10 px-3 py-3">
        <button
          onClick={lock}
          className="text-bone/55 hover:text-bone flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] font-semibold transition-colors duration-150 hover:bg-white/[0.04]"
          title="Lock the dashboard (PIN to resume — nothing is lost)"
        >
          <Lock className="size-4" aria-hidden="true" />
          Lock screen
        </button>
        <Link
          href="/"
          target="_blank"
          className="text-bone/55 hover:text-bone flex items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] font-semibold transition-colors duration-150 hover:bg-white/[0.04]"
        >
          <ExternalLink className="size-4" aria-hidden="true" />
          View storefront
        </Link>
        {/*
          Sign out was missing entirely: the sidebar offered "Lock screen",
          which holds the session open behind a PIN, and nothing that ends it.
          A manager finishing on a shared back-office machine had no way to
          leave. Distinct from Lock on purpose — lock is "back in a minute",
          this drops the session and returns to the staff door.
        */}
        {isStaff ? (
          <button
            onClick={() =>
              signOut.mutate(undefined, { onSuccess: () => router.push('/staff-login') })
            }
            disabled={signOut.isPending}
            className="text-bone/55 hover:text-bone flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] font-semibold transition-colors duration-150 hover:bg-white/[0.04] disabled:opacity-50"
            title="End this session and return to the staff sign-in"
          >
            <LogOut className="size-4" aria-hidden="true" />
            {signOut.isPending ? 'Signing out…' : 'Sign out'}
          </button>
        ) : (
          <Link
            href="/staff-login"
            className="text-bone/55 hover:text-bone flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] font-semibold transition-colors duration-150 hover:bg-white/[0.04]"
          >
            <LogIn className="size-4" aria-hidden="true" />
            Staff sign-in
          </Link>
        )}
        <p className="text-bone/30 tabular mt-2 px-2.5 text-[11px]">{today}</p>
      </div>
    </div>
  );

  // Nothing to show while the session is still resolving, or once we know
  // it's not staff and the redirect above is already in flight — showing the
  // real shell for even one frame is exactly the "looks broken" symptom this
  // is fixing.
  if (sessionPending || session?.kind !== 'staff') return null;

  return (
    <div className="bg-background text-foreground min-h-screen">
      {/* Mobile top bar */}
      <header className="bg-void text-bone sticky top-0 z-40 flex items-center justify-between px-4 py-3 lg:hidden">
        <Link href="/admin" className="font-display text-base font-extrabold uppercase">
          Fonology<span className="text-red">.</span>{' '}
          <span className="text-bone/40 text-[10px] tracking-[0.2em]">Admin</span>
        </Link>
        <button
          onClick={() => setMobileOpen((v) => !v)}
          aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
          aria-expanded={mobileOpen}
          className="rounded-md p-2 hover:bg-white/10"
        >
          {mobileOpen ? <X className="size-5" /> : <Menu className="size-5" />}
        </button>
      </header>

      {/* Mobile drawer */}
      {mobileOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            className="absolute inset-0 bg-black/50"
            aria-label="Close menu"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="shadow-drawer absolute inset-y-0 left-0 w-[248px]">{sidebar}</aside>
        </div>
      ) : null}

      <div className="lg:grid lg:grid-cols-[232px_1fr]">
        {/* Desktop sidebar */}
        {/*
          Suspense boundaries around the sidebar and page keep any
          hydration-time suspension contained instead of bubbling to the
          route's root boundary (which shows the whole-page "Loading"
          fallback until it resolves — notably slow in throttled/background
          tabs). Cheap insurance; keep them.
        */}
        <aside className="sticky top-0 hidden h-screen lg:block">
          <Suspense fallback={null}>{sidebar}</Suspense>
        </aside>

        <main className="admin-main min-w-0 px-4 py-6 sm:px-6 lg:px-8">
          <div className="mx-auto w-full max-w-[1200px]">
            {/* "All shops": every change asks which shop first. */}
            <AllShopsViewOnlyGuard />
            <ShopConfirmDialog />
            {isStaff && session.posOnly ? (
              // A PIN switch opens the till, never the dashboard — the API refuses
              // every /admin call for this session. The page used to render anyway
              // and show "…didn't load. Try again", which no retry could fix.
              <div className="flex min-h-[60vh] items-center justify-center">
                <div className="border-line bg-card max-w-sm rounded-lg border p-8 text-center">
                  <Lock className="text-muted mx-auto mb-3 size-6" aria-hidden="true" />
                  <p className="font-display text-ink text-lg font-extrabold uppercase">
                    Password needed
                  </p>
                  <p className="text-muted mt-1 text-sm">
                    This session was opened with a PIN, which unlocks the till only. Sign in with
                    your email and password to use the dashboard.
                  </p>
                  <div className="mt-4 flex justify-center gap-2">
                    <Link
                      href="/pos"
                      className="border-line hover:bg-paper-2 rounded-md border px-3 py-1.5 text-sm font-semibold"
                    >
                      Back to the till
                    </Link>
                    <button
                      type="button"
                      onClick={() =>
                        signOut.mutate(undefined, { onSuccess: () => router.push('/staff-login') })
                      }
                      disabled={signOut.isPending}
                      className="bg-ink text-bone rounded-md px-3 py-1.5 text-sm font-semibold"
                    >
                      {signOut.isPending ? 'Signing out…' : 'Sign in with password'}
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <Suspense fallback={null}>{children}</Suspense>
            )}
          </div>
        </main>
      </div>

      <PinLock />
      <PinSetup />
      {/*
        Not while locked. The float prompt is a Radix modal: it marks
        everything outside itself aria-hidden and traps focus, which left the
        PIN keypad visually on top but completely inert — the lock could not be
        opened at all, and a screen reader couldn't see it either. Nothing
        behind the lock needs prompting until it's open.
      */}
      {locked || needsPin ? null : <FloatPrompt />}
    </div>
  );
}
