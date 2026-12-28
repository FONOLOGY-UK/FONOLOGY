import type { NextFunction, Request, Response } from 'express';
import { config } from '../config.js';
import { readCookies } from '../lib/cookies.js';
import { resolveSession, type ApiAuthUser } from '../lib/session.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: ApiAuthUser;
    }
  }
}

/** Attaches req.user if a valid session exists. Never rejects — auth is optional here. */
export async function attachSession(req: Request, res: Response, next: NextFunction) {
  req.user = (await resolveSession(req, res)) ?? undefined;
  next();
}

/** Rejects unless the caller is a signed-in, active staff member. */
export function requireStaff(req: Request, res: Response, next: NextFunction) {
  if (!req.user || req.user.kind !== 'staff') {
    return res.status(401).json({ error: 'Staff sign-in required.' });
  }
  next();
}

/** Rejects unless the caller is a signed-in customer. */
export function requireCustomer(req: Request, res: Response, next: NextFunction) {
  if (!req.user || req.user.kind !== 'customer') {
    return res.status(401).json({ error: 'Sign-in required.' });
  }
  next();
}

/**
 * Rejects a locked till session — this is the enforcement point that makes
 * "reload can't bypass a locked till" true: lock state lives in
 * `staff_sessions` (server-side), checked fresh on every request via
 * resolveSession, not in anything the client holds or can forge.
 */
export function requireUnlocked(req: Request, res: Response, next: NextFunction) {
  if (req.user?.locked) {
    return res.status(423).json({ error: 'This session is locked. Enter the PIN to continue.' });
  }
  next();
}

/**
 * Cross-site request forgery guard for cookie-authenticated writes. The session cookie is SameSite=Lax in
 * the same-site topology, which already blocks the classic forged form; this adds the explicit check the
 * cookie policy cannot give: a browser always states the page that made a write in the `Origin` header,
 * so a write that carries our session cookie from an origin that is not ours is refused. Requests with no
 * Origin (curl, scripts, server-to-server) are not browser CSRF and pass; so do requests with no session
 * cookie (nothing to forge).
 */
export function requireTrustedOrigin(req: Request, res: Response, next: NextFunction) {
  const write = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS';
  const origin = req.get('origin');
  if (!write || !origin || !readCookies(req).sessionToken) return next();
  const trusted = new Set<string>(config.corsOrigins);
  try {
    trusted.add(new URL(config.webAppUrl).origin);
  } catch {
    // an unparsable WEB_APP_URL just adds nothing
  }
  if (trusted.has(origin)) return next();
  return res.status(403).json({ error: 'That request came from an untrusted site.' });
}

/**
 * Default-deny for a LOCKED till session: no write of any kind except the few that exist to get out of the
 * lock. `requireUnlocked` used to be attached to two routers only (sales and job payments), so a locked
 * till could still record cash movements, pay out for trade-ins, book stock in or refund. Mounted once,
 * app-wide, so a route added later cannot forget it. Reads stay open (the lock screen needs the session).
 */
const LOCK_EXEMPT_WRITES = new Set([
  '/staff/session/unlock',
  '/staff/session/lock',
  '/staff/session/switch',
  '/staff/signin',
  '/auth/signout',
]);

export function blockLockedWrites(req: Request, res: Response, next: NextFunction) {
  const write = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS';
  if (write && req.user?.kind === 'staff' && req.user.locked && !LOCK_EXEMPT_WRITES.has(req.path)) {
    return res.status(423).json({ error: 'This session is locked. Enter the PIN to continue.' });
  }
  next();
}

/**
 * A staff member with no PIN yet must set one before doing anything else (client changes, Dec 2026).
 * The web app shows a pop-up that cannot be dismissed; this is the same rule where it counts. Reads
 * stay open so the page behind the pop-up can load.
 */
const PIN_SETUP_EXEMPT_WRITES = new Set([...LOCK_EXEMPT_WRITES, '/staff/pin']);

export function blockWritesUntilPinSet(req: Request, res: Response, next: NextFunction) {
  const write = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS';
  if (
    write &&
    req.user?.kind === 'staff' &&
    req.user.needsPin &&
    !PIN_SETUP_EXEMPT_WRITES.has(req.path)
  ) {
    return res.status(403).json({ error: 'Set your PIN first to continue.' });
  }
  next();
}

/**
 * Refuses the admin surface to a session obtained by PIN-switching at the
 * till. Change request item 4's security restriction.
 *
 * "Fast PIN-switching ... cannot be used to access the Admin dashboard —
 * Admin access must always require a standard, full login." That cannot be
 * met by leaving the link off a screen: the API is reachable directly, and
 * this project's whole permission model rests on the UI gate never being the
 * real one. So the refusal is here, in front of the admin routers, and it
 * ignores permissions entirely — an OWNER who PIN-switches into the till
 * gets the till.
 *
 * 403 with a sentence that says what to do, not 401: the person IS
 * authenticated, they are simply not authenticated the way Admin requires.
 */
/**
 * The admin READS the till itself is built on, which a PIN-switched session
 * must still reach.
 *
 * Found by real-browser testing on staging: after a PIN switch the header
 * correctly showed the incoming person — and the till's product grid was
 * EMPTY. The till reads its catalogue from GET /admin/products, and this
 * middleware refused everything under /admin. So item 4 switched accounts
 * and left the new person unable to ring anything up, while its own test
 * passed by asserting that very 403 as the security property.
 *
 * "Cannot be used to access the Admin dashboard" means the dashboard — its
 * settings, its staff, its reports, its editing. It never meant the till's
 * own catalogue, which only happens to live under /admin. Established by
 * diffing every call the till pages make as a PIN-switched employee against
 * the same employee signed in with a password: exactly these were refused
 * only because of the switch.
 *
 *   /products                  the till grid
 *   /products/barcode/:code    the scanner
 *   /products/:id/variants     choosing a variant at the till
 *   /promotions                bulk-deal pricing on the ticket
 *   /categories                category filtering
 *   /inventory/summary         the till's inventory tab
 *   /inventory/stock-take      the same tab's Stock Take sheet (a PDF)
 *
 * GET ONLY, and each route still runs its own requirePermission after this,
 * so a PIN session reaches exactly what the same person would see on the
 * till after a full sign-in — never more. Every other read and write under
 * /admin stays refused, apart from the till modules listed below.
 */
const POS_ONLY_ALLOWED_ADMIN_READS: RegExp[] = [
  /^\/products\/?$/,
  /^\/products\/barcode\/[^/]+\/?$/,
  // The till's variation picker. The route was renamed from /variants to /variations by the variations
  // rebuild (0107) and this list was not updated, so a PIN-switched session got "No variants" at the
  // till (VPS report FON-008). Both spellings stay allowed.
  /^\/products\/[0-9a-f-]{36}\/variations?\/?$/,
  /^\/products\/[0-9a-f-]{36}\/variants\/?$/,
  // The note beside a selling price: the repairs that follow it (0134).
  /^\/products\/[0-9a-f-]{36}\/repair-links\/?$/,
  /^\/promotions\/?$/,
  // The till's Promotions tab lists the bulk deals (read-only here; saving one is a write and stays refused).
  /^\/promotions\/groups\/?$/,
  /^\/categories\/?$/,
  /^\/inventory\/summary\/?$/,
  /^\/inventory\/stock-take\/?$/,
  /^\/labels\/?$/,
];

/**
 * The modules the client put on the till (Categories, Promotions, Labels, and adding a product from
 * Missing costs; client changes v2, section 7). A PIN unlocks the whole till panel, so these work there for whoever holds the permission; each
 * route still runs its own requirePermission. Everything else under /admin stays refused.
 */
const POS_ONLY_ALLOWED_ADMIN_WRITES: RegExp[] = [
  /^\/products\/?$/,
  // The tick on an Unreviewed product (0129). The route still needs inventory.manage.
  /^\/products\/[0-9a-f-]{36}\/reviewed\/?$/,
  /^\/products\/reviewed-many\/?$/,
  /^\/barcodes\/generate\/?$/,
  /^\/categories(\/[0-9a-f-]{36})?\/?$/,
  /^\/promotions\/bulk\/?$/,
  /^\/promotions\/group\/[0-9a-f-]{36}\/?$/,
  /^\/labels(\/[0-9a-f-]{36})?\/?$/,
];

export function blockPosOnlySession(req: Request, res: Response, next: NextFunction) {
  if (req.user?.kind === 'staff' && req.user.posOnly) {
    const tillRead =
      req.method === 'GET' &&
      req.baseUrl === '/admin' &&
      POS_ONLY_ALLOWED_ADMIN_READS.some((re) => re.test(req.path));
    const tillWrite =
      req.method !== 'GET' &&
      req.baseUrl === '/admin' &&
      POS_ONLY_ALLOWED_ADMIN_WRITES.some((re) => re.test(req.path));
    if (tillRead || tillWrite) return next();
    return res.status(403).json({ error: POS_ONLY_ADMIN_MESSAGE });
  }
  next();
}

/**
 * Blocks a signed-in staff/owner session from completing a customer-facing
 * submission — placing an order, booking a repair, or submitting a sell-in
 * request. These routes are deliberately open to anyone with no sign-in at
 * all (guest checkout is a hard business rule — see CLAUDE.md), which is
 * exactly why a staff session used to slip through: nothing distinguished
 * "no session" from "a staff session" and both fell through to the same
 * open path. A till account completing a customer order is not the same
 * as a guest — the enforcement point that was missing.
 *
 * `verb` customises the message per flow ("place an order" / "book a
 * repair" / "submit a sell-in request"), all landing on the client-facing
 * wording the report asked for: "Cannot ... while signed in as staff."
 */
export function blockStaffCheckout(verb: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.user?.kind === 'staff') {
      return res.status(403).json({
        error: `Cannot ${verb} while signed in as staff. Sign out, or use a private window, to continue as a customer.`,
      });
    }
    next();
  };
}

/**
 * Permissions that belong to the admin dashboard, not the till. A session unlocked by a 4-digit PIN
 * (`posOnly`) must never use them, whichever URL prefix the route is mounted under — the /admin and
 * /reports mounts already refuse such a session, but ID-document viewing (`/orders/...`) and print-agent
 * tokens (`/print/agents`) live elsewhere and are gated by these permissions alone.
 */
const ADMIN_ONLY_PERMISSIONS: ReadonlySet<string> = new Set([
  'settings.manage',
  'staff.manage',
  'reports.view',
  'analytics.view',
  'payments.view',
  'reviews.manage',
]);

export const POS_ONLY_ADMIN_MESSAGE =
  'This till session was unlocked with a PIN. Sign in with your email and password to use the dashboard.';

/**
 * Requires the caller to hold a specific permission, checked against the
 * per-person set loaded from `staff_permissions` at session-resolution time
 * — never against the mapped UI `staffRole`, which is display-only.
 */
export function requirePermission(permission: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (
      !req.user ||
      req.user.kind !== 'staff' ||
      !req.user.permissions?.includes(permission as never)
    ) {
      return res.status(403).json({ error: `Missing permission: ${permission}` });
    }
    if (req.user.posOnly && ADMIN_ONLY_PERMISSIONS.has(permission)) {
      return res.status(403).json({ error: POS_ONLY_ADMIN_MESSAGE });
    }
    next();
  };
}
