import type { StaffRole } from '@/lib/data/types';

/**
 * PERMISSIONS — the single source of truth (item 8).
 * ==================================================
 * Role → allowed capabilities. Changing what a role can do is a ONE-LINE edit
 * to this map — nothing is hardcoded in components. Enforcement happens via:
 *   • `can(role, permission, permissions?)` — the primitive; prefers the real
 *     per-person `permissions` set when given, falls back to `role`
 *   • `<RouteGuard>`          — page-level guard (components/pos/route-guard.tsx)
 * Employee panel tabs are DERIVED from this map, so removing a permission
 * removes the tab, the route access and every related control at once.
 *
 * This is a UI capability map — it only controls what renders. The API
 * enforces the real, per-person permissions server-side.
 */

export type Permission =
  // Employee-facing capabilities
  | 'pos.operate' // run the till
  | 'jobs.manage' // bench pipeline
  | 'inventory.manage' // stock counts + product CRUD
  | 'promotions.manage' // in-store bulk pricing
  | 'cash.manage' // float & petty cash
  | 'tradein.manage' // record devices bought in over the counter
  | 'sales.today' // TODAY'S sales total ONLY — never history
  // Admin-only capabilities (unless granted to a person)
  | 'costs.view' // cost prices, profit margins
  | 'analytics.view' // dashboards, historical sales
  | 'payments.view' // full settled ledger
  | 'reports.view' // business performance reports
  | 'returns.manage' // refunds
  | 'returns.override' // self-authorise an out-of-window refund (separate from ordinary returns.manage — red-team finding #6b)
  | 'labels.manage' // label designer
  | 'staff.manage' // roster
  | 'settings.manage' // shop dials + PIN
  | 'reviews.manage'; // homepage testimonials

const EMPLOYEE_PERMISSIONS: Permission[] = [
  'pos.operate',
  'jobs.manage',
  'inventory.manage',
  'promotions.manage',
  'cash.manage',
  'tradein.manage',
  'sales.today',
];

const MANAGEMENT_PERMISSIONS: Permission[] = [
  ...EMPLOYEE_PERMISSIONS,
  'costs.view',
  'analytics.view',
  'payments.view',
  'reports.view',
  'returns.manage',
  'returns.override',
  'labels.manage',
  'staff.manage',
  'settings.manage',
  'reviews.manage',
];

/**
 * The Staff page's tick boxes: every permission, in plain words. `till` ones work in a PIN-unlocked
 * till session; `dashboard` ones need an email-and-password sign-in (the API refuses them under a PIN).
 */
export const PERMISSION_GROUPS: {
  id: 'till' | 'dashboard';
  heading: string;
  items: { permission: Permission; label: string; hint?: string }[];
}[] = [
  {
    id: 'till',
    heading: 'At the till',
    items: [
      { permission: 'pos.operate', label: 'Use the till' },
      { permission: 'jobs.manage', label: 'Repair jobs' },
      { permission: 'inventory.manage', label: 'Products, stock and categories' },
      { permission: 'promotions.manage', label: 'Promotions' },
      { permission: 'returns.manage', label: 'Returns and refunds' },
      {
        permission: 'returns.override',
        label: 'Approve refund and payout exceptions',
        hint: 'Late returns, a different payment method, or more cash than the drawer holds.',
      },
      { permission: 'tradein.manage', label: 'Buy in devices' },
      { permission: 'cash.manage', label: 'Cash drawer and day close' },
      { permission: 'sales.today', label: 'Today’s sales total' },
      { permission: 'labels.manage', label: 'Labels' },
      { permission: 'costs.view', label: 'Cost prices and missing costs' },
    ],
  },
  {
    id: 'dashboard',
    heading: 'Dashboard (email and password sign-in only)',
    items: [
      { permission: 'analytics.view', label: 'Sales figures and overview' },
      { permission: 'reports.view', label: 'Reports, logs and past cash' },
      { permission: 'payments.view', label: 'Payments list' },
      { permission: 'reviews.manage', label: 'Website reviews' },
      { permission: 'settings.manage', label: 'Shop settings and printers' },
      { permission: 'staff.manage', label: 'Add and edit staff' },
    ],
  },
];

export const ROLE_PERMISSIONS: Record<StaffRole, Permission[]> = {
  owner: MANAGEMENT_PERMISSIONS,
  employee: EMPLOYEE_PERMISSIONS,
};

/**
 * `permissions`, when given (the real per-person set from `session.permissions`
 * — see auth.ts), is authoritative and checked directly, ignoring the role
 * map entirely. `role` is only the fallback for when that real data isn't
 * available yet (before a session has loaded). Server-side enforcement never depended
 * on this function either way; this only changes what a tab/button shows.
 */
export function can(
  role: StaffRole,
  permission: Permission,
  permissions?: Permission[] | null,
): boolean {
  if (permissions) return permissions.includes(permission);
  return ROLE_PERMISSIONS[role].includes(permission);
}

/** Employee panel tabs, derived from permissions — not hardcoded per role. */
export interface PosTab {
  label: string;
  href: string;
  permission: Permission;
  /** Sits under the Manage tab, in the row below the main tabs. */
  manage?: boolean;
  /**
   * Which tills show it: 'hub' only the hub shop's (online repair and sell requests are all
   * handled there), 'branch' only every other shop's. Unset: every till. Display only — see
   * use-till-shop.ts.
   */
  shops?: 'hub' | 'branch';
}

export const POS_TABS: PosTab[] = [
  { label: 'Checkout', href: '/pos', permission: 'pos.operate' },
  { label: 'Jobs', href: '/pos/jobs', permission: 'jobs.manage' },
  // Round 5 Phase 2 #6 — counter staff had no way to see incoming mail-in
  // repair bookings at all before this; same jobs.manage gate as Jobs.
  // Online repair requests are the hub shop's (bug report v1, BUG-003).
  { label: 'Repair Requests', href: '/pos/submissions', permission: 'jobs.manage', shops: 'hub' },
  // Website orders are all the hub shop's (packed, collected and posted from there), so only its till
  // shows them. Any till user can pack and hand over; refunding one still needs returns.manage (API).
  { label: 'Online orders', href: '/pos/orders', permission: 'pos.operate', shops: 'hub' },
  { label: 'Inventory', href: '/pos/inventory', permission: 'inventory.manage' },
  // Booking a supplier delivery in (0103, Log A).
  { label: 'Goods in', href: '/pos/goods-in', permission: 'inventory.manage' },
  { label: 'Cash', href: '/pos/cash', permission: 'cash.manage' },
  // Round 5 #5: matches the admin nav's Round 4 rename — same page
  // (/pos/trade-ins), same permission, label brought in line.
  // Website sell requests are the hub shop's too; its walk-in buy-ins are reached from there.
  { label: 'Sell In Requests', href: '/pos/trade-ins', permission: 'tradein.manage', shops: 'hub' },
  // Every other shop buys phones in over its own counter only, so it gets that screen as a tab.
  {
    label: 'Walk-in buy-ins',
    href: '/pos/trade-ins/payouts',
    permission: 'tradein.manage',
    shops: 'branch',
  },
  // TODAY only — `sales.today` is deliberately the narrowest sales permission
  // there is. It must never widen into history (that is `analytics.view`).
  { label: 'My day', href: '/pos/day', permission: 'sales.today' },
  // Finding an old receipt to print it again. One sale at a time, with no totals, so it needs only
  // what printing a sale receipt needs.
  { label: 'Past sales', href: '/pos/past-sales', permission: 'pos.operate' },
  // Round 5 Phase 2 #4 — own PIN + own auto-lock. Gated on pos.operate
  // (the most baseline permission there is), not settings.manage — this is
  // an account managing itself, not the shop-wide dial admin/settings
  // already covers.
  { label: 'Settings', href: '/pos/settings', permission: 'pos.operate' },
  // The Admin modules the client wants on the till (client changes v2, section 7): the same screens
  // and the same API as the Admin panel, so the two can't drift apart.
  { label: 'Categories', href: '/pos/categories', permission: 'inventory.manage', manage: true },
  { label: 'Promotions', href: '/pos/promotions', permission: 'promotions.manage', manage: true },
  { label: 'Labels', href: '/pos/labels', permission: 'labels.manage', manage: true },
  { label: 'Missing costs', href: '/pos/misc-costs', permission: 'costs.view', manage: true },
  { label: 'Returns', href: '/pos/returns', permission: 'returns.manage', manage: true },
];
