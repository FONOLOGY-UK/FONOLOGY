'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  Banknote,
  Check,
  CreditCard,
  Folder,
  Landmark,
  Minus,
  Pin,
  Plus,
  Printer,
  ScanBarcode,
  Search,
  X,
} from 'lucide-react';
import {
  useAdminProducts,
  useCheckCardLimit,
  useCompleteSale,
  useBelowCost,
  useJobOutstanding,
  useTakeJobPayment,
  useFavouriteProductIds,
  useLookupBarcode,
  usePosCategories,
  useProductVariants,
  usePromotions,
  useSession,
  useSetOwnTillFolder,
  useToggleFavouriteProduct,
} from '@/lib/data/hooks';
import { useBarcodeScan } from '@/lib/scanner/use-barcode-scan';
import { scanFailSound, scanOkSound } from '@/lib/scanner/scan-sound';
import type {
  AdminProduct,
  JobTillPaymentResult,
  Money,
  PosTender,
  ProductVariant,
  Sale,
  SaleLine,
  Tender,
} from '@/lib/data/types';
import { formatGBP, pounds, tenderLabel } from '@/lib/data/types';
import { branchIds, pathTo } from '@/lib/category-tree';
import { priceBasket } from '@/lib/promo-pricing';
import { cardMachine, type CardPaymentAttempt } from '@/lib/payments/card-machine';
import { printService } from '@/lib/print/print-service';
import { PrintButton } from '@/components/shared/print-button';
import { ProductTile } from './product-tile';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field } from '@/components/admin/field';
import { EmptyState } from '@/components/shared/empty-state';
import { StatusChip } from '@/components/admin/status-chip';
import { cn } from '@/lib/utils';
import { Receipt } from './receipt';
import { useTillShop } from './use-till-shop';

/**
 * POS checkout (item 8) — built for speed at a physical counter.
 * Keyboard-first: the search box holds focus, a USB barcode scanner types
 * into it and Enter adds the exact match instantly. Bulk tiers apply
 * themselves at quantity thresholds. Split payments across Cash / POS 1 /
 * POS 2 / Online transfer with an unmissable remaining balance — including
 * card-on-card splits (part on one terminal, the rest on the other).
 */

/**
 * A payment portion's life:
 *   cash / transfer → `approved` immediately, amount editable
 *   card (POS 1/2)  → `pending` (set the amount, still editable)
 *                   → `waiting` (sent to the machine, locked)
 *                   → `approved`
 *
 * Cards get the `pending` step so a split across two terminals is possible:
 * type £30 on POS 1, send it, then the remaining £20 goes to POS 2. Charging
 * the full remainder the instant the button was pressed is what used to make
 * card splits impossible.
 */
interface PaymentPortion {
  id: string;
  tender: PosTender;
  amount: Money;
  status: 'pending' | 'waiting' | 'approved';
  attempt: CardPaymentAttempt | null;
  /**
   * Reference typed off the machine's receipt slip. Optional on purpose —
   * staff under pressure will skip it, and a required field would either
   * block a completed sale or train people to type junk.
   */
  reference: string;
}

const isCard = (tender: PosTender) => tender === 'pos1' || tender === 'pos2';

const TENDER_BUTTONS: { tender: PosTender; label: string; icon: typeof Banknote }[] = [
  { tender: 'cash', label: 'Cash', icon: Banknote },
  { tender: 'pos1', label: 'POS 1', icon: CreditCard },
  { tender: 'pos2', label: 'POS 2', icon: CreditCard },
  { tender: 'transfer', label: 'Transfer', icon: Landmark },
];

export function PosView({ jobId, jobAmount }: { jobId?: string; jobAmount?: number } = {}) {
  const router = useRouter();
  // A shop with one card machine (Erskine) shows Card 1 only; the API refuses Card 2 there too (0130).
  const { shop: tillShop } = useTillShop();
  const tenderButtons = TENDER_BUTTONS.filter(
    (b) => b.tender !== 'pos2' || tillShop?.hasCardMachine2 !== false,
  );
  const products = useAdminProducts();
  const { data: promotions } = usePromotions();
  const completeSale = useCompleteSale();
  // Repair payments use this same till (opened from a job with ?job=). See the job-mode notes below.
  const takeJob = useTakeJobPayment();
  const jobOutstanding = useJobOutstanding(jobId ?? null);
  const [jobPaid, setJobPaid] = useState<JobTillPaymentResult | null>(null);
  const jobSeeded = useRef(false);
  // What the job owed when the ticket was made. Sent with the payment, so a retry after a lost reply, or a
  // second till, is refused instead of taking the money twice.
  const owedOnTicket = useRef(0);
  // Round 5 Phase 2 #3 — pinned favourites, per staff account.
  // A star belongs to the place it was tapped in: a category, or All products (FON-006).
  const [activeCategoryId, setActiveCategoryId] = useState<string | null>(null);
  const { data: favouriteIds } = useFavouriteProductIds(activeCategoryId);
  const toggleFavourite = useToggleFavouriteProduct();
  const favouriteSet = useMemo(() => new Set(favouriteIds ?? []), [favouriteIds]);
  // The category tree is the till's folders (client changes v2, section 4). A folder shows what is
  // filed in it or anywhere under it; personal pins still float to the top.
  const { data: categoryTree } = usePosCategories();
  const activeCategory = categoryTree?.find((c) => c.id === activeCategoryId) ?? null;
  const categoryPath = useMemo(
    () => pathTo(categoryTree ?? [], activeCategoryId),
    [categoryTree, activeCategoryId],
  );
  const categoryBranch = useMemo(
    () => (activeCategoryId ? branchIds(categoryTree ?? [], activeCategoryId) : null),
    [categoryTree, activeCategoryId],
  );
  // Inside the open folder; a folder with nothing inside shows its neighbours instead.
  const categoryChips = useMemo(() => {
    const tree = categoryTree ?? [];
    const inside = tree.filter((c) => c.parentId === activeCategoryId);
    return inside.length > 0
      ? inside
      : tree.filter((c) => c.parentId === (activeCategory?.parentId ?? null));
  }, [categoryTree, activeCategoryId, activeCategory]);

  // Client changes, Oct 2026 #6: each person's own default tab. The till opens on it when they sign
  // in or PIN-switch in, and stays there until they pick another; a category that has since been
  // deleted falls back to All. Applied once per person, so browsing during the day is never undone
  // by a session refresh.
  const { data: session } = useSession();
  const setTillFolder = useSetOwnTillFolder();
  const defaultCategoryId =
    session?.kind === 'staff' && categoryTree?.some((c) => c.id === session.posDefaultCategoryId)
      ? (session.posDefaultCategoryId ?? null)
      : null;
  const defaultAppliedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!session || session.kind !== 'staff' || !categoryTree) return;
    if (defaultAppliedFor.current === session.id) return;
    defaultAppliedFor.current = session.id;
    setActiveCategoryId(defaultCategoryId);
  }, [session, categoryTree, defaultCategoryId]);

  const [rawLines, setLines] = useState<SaleLine[]>([]);
  // Deals depend on the whole ticket (Mix & Match), so every line is re-priced from the raw lines on
  // any change. Same code the server prices with (lib/promo-pricing.ts); it never trusts these.
  const lines = useMemo(() => {
    const productById = new Map((products.data ?? []).map((p) => [p.id, p]));
    const catalogue = rawLines.filter((l) => l.productId);
    const priced = priceBasket(
      catalogue.map((l) => ({
        productId: l.productId!,
        categoryId: productById.get(l.productId!)?.categoryId ?? null,
        quantity: l.quantity,
        listPrice: l.listPrice,
      })),
      promotions ?? [],
    );
    let i = 0;
    return rawLines.map((l) => {
      if (!l.productId) return l;
      const p = priced[i++]!;
      return {
        ...l,
        unitPrice: Math.round(p.total / l.quantity),
        lineTotal: p.total,
        tierApplied: p.tierApplied,
      };
    });
  }, [rawLines, products.data, promotions]);
  const [discountMode, setDiscountMode] = useState<'percent' | 'amount'>('percent');
  const [discountValue, setDiscountValue] = useState('');
  const [payments, setPayments] = useState<PaymentPortion[]>([]);
  const [completed, setCompleted] = useState<Sale | null>(null);
  // Optional — the backend never requires this, and below-cost sales must
  // never be blocked by its absence. See canComplete below: it doesn't
  // appear in that condition, on purpose.
  const [belowCostReason, setBelowCostReason] = useState('');

  const [search, setSearch] = useState('');
  /** Change request item 10 — the "Misc" popup. */
  const [miscOpen, setMiscOpen] = useState(false);
  /** Change request item 5 — why a card was refused before it was run. */
  const [cardLimitError, setCardLimitError] = useState<string | null>(null);
  const checkCardLimit = useCheckCardLimit();
  const [highlight, setHighlight] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);

  /**
   * Round 5 Phase 4 #16. Tapping a has_variants tile opens this picker
   * instead of adding straight to the ticket — the picker's own fetch is
   * the source of each variant's real stock/cost, which is why `lineVariants`
   * below caches by variantId: once a variant has been picked, the ticket's
   * own +/- controls need its stock/cost again without a second fetch.
   */
  const [variantPickerProduct, setVariantPickerProduct] = useState<AdminProduct | null>(null);
  const [lineVariants, setLineVariants] = useState<Record<string, ProductVariant>>({});

  /**
   * Result of the most recent scan. Success clears itself; failure does not —
   * a scan that didn't land has to stay on screen until the next scan
   * replaces it, because the costly mistake is staff believing an item is on
   * the ticket when it isn't.
   */
  const [scanResult, setScanResult] = useState<{
    tone: 'ok' | 'bad';
    text: string;
  } | null>(null);

  const subtotal = lines.reduce((s, l) => s + (l.lineTotal ?? l.unitPrice * l.quantity), 0);
  // A repair payment is a ticket with ONE special line (the job's balance or a deposit) and no
  // products: same discount row, payment screen, card-limit check and split tenders as a sale,
  // but completing it records job payments instead of a sale.
  const jobLine = lines.find((l) => l.miscId?.startsWith('job-')) ?? null;
  const hasJobLine = jobLine !== null;
  const jobModeRef = useRef(false);
  jobModeRef.current = hasJobLine;
  const rawDiscount = useMemo(() => {
    const value = Number(discountValue) || 0;
    if (value <= 0) return 0;
    const pence =
      discountMode === 'percent'
        ? Math.round((subtotal * Math.min(100, value)) / 100)
        : Math.round(value * 100);
    return Math.min(subtotal, pence);
  }, [discountValue, discountMode, subtotal]);
  const discount = rawDiscount;
  const total = Math.max(0, subtotal - discount);
  // Asked of the server: a till operator is not sent cost prices (costs.view), so the browser
  // can't work this out itself. Same definition as complete_sale() — a misc line with no cost
  // counts as 0, which keeps the warning optimistic rather than firing on every misc sale.
  const belowCost = useBelowCost(hasJobLine ? [] : lines, discount);

  const paidSoFar = payments.reduce((s, p) => s + p.amount, 0);
  const remaining = total - paidSoFar;
  const allApproved = payments.every((p) => p.status === 'approved');
  // A discount can take the whole ticket to £0: there is no money to take, so it completes without a
  // payment. A repair payment lowered to £0 by hand is not that — it would record nothing at all.
  const nothingToPay = lines.length > 0 && total === 0 && (!hasJobLine || discount > 0);

  const canComplete =
    lines.length > 0 &&
    (payments.length > 0 || nothingToPay) &&
    remaining === 0 &&
    allApproved &&
    // Note: below-cost does NOT gate this. Migration 0008 fixes that rule —
    // a below-cost sale always completes, it just warns. The old
    // POS_CONFIG.blockBelowCost flag that used to sit here could be flipped
    // to contradict the schema, so it was removed.
    !completeSale.isPending &&
    !takeJob.isPending;

  // Opened from a job: put its balance (or the deposit asked for) on the ticket, once. The amount
  // can be lowered on the line but never raised above what the job owes — and the server checks.
  const jobOwed = jobOutstanding.data?.outstanding ?? null;
  const jobRef = jobOutstanding.data?.reference ?? null;
  useEffect(() => {
    if (!jobId || jobSeeded.current || jobOwed === null || jobRef === null) return;
    jobSeeded.current = true;
    owedOnTicket.current = jobOwed;
    if (jobOwed <= 0) return;
    const amount = Math.min(jobAmount && jobAmount > 0 ? jobAmount : jobOwed, jobOwed);
    setLines([
      {
        miscId: `job-${jobId}`,
        variantId: null,
        name: `Repair ${jobRef} — payment`,
        sub: 'Repair payment',
        quantity: 1,
        unitPrice: amount,
        listPrice: amount,
        tierApplied: false,
      },
    ]);
  }, [jobId, jobAmount, jobOwed, jobRef]);

  /* ---- ticket mutations (any change to the total voids taken payments) ---- */

  const resetPayments = useCallback(() => {
    setPayments((current) => {
      current.forEach((p) => p.attempt?.cancel());
      return [];
    });
  }, []);

  const setJobAmount = useCallback(
    (amountPounds: string) => {
      const owed = jobOwed ?? 0;
      const pence = Math.min(owed, Math.max(0, Math.round((Number(amountPounds) || 0) * 100)));
      resetPayments();
      setLines((current) =>
        current.map((l) =>
          l.miscId?.startsWith('job-') ? { ...l, unitPrice: pence, listPrice: pence } : l,
        ),
      );
    },
    [jobOwed, resetPayments],
  );

  const addProduct = useCallback(
    (product: AdminProduct, variant?: ProductVariant) => {
      // Same rule as the scan path below, applied here too: a retired
      // product still has a stock count and a barcode, so nothing else on
      // this screen stops it reaching the ticket. Refusing it at this one
      // choke point — tile tap, search-and-Enter, and the exact-barcode
      // Enter match all call this — beats catching it at Complete sale,
      // after the customer is already waiting.
      if (jobModeRef.current) return; // a repair payment is its own ticket
      if (product.isActive === false) return;
      // Round 5 Phase 4 #16: a has_variants product's own stockQty is
      // frozen and meaningless (0060) — a variant is required, and ITS
      // stock is what gates adding.
      if (product.hasVariants) {
        if (!variant || variant.isActive === false || variant.stockQty <= 0) return;
      } else if (product.stockQty <= 0) {
        return;
      }
      const stockCap = variant ? variant.stockQty : product.stockQty;
      completeSale.reset();
      resetPayments();
      if (variant) {
        setLineVariants((cur) => ({ ...cur, [variant.id]: variant }));
      }
      setLines((current) => {
        const existing = current.find(
          (l) => l.productId === product.id && (l.variantId ?? null) === (variant?.id ?? null),
        );
        const quantity = Math.min(stockCap, (existing?.quantity ?? 0) + 1);
        const listPrice = variant?.price ?? product.price;
        const line: SaleLine = {
          productId: product.id,
          variantId: variant?.id ?? null,
          name: variant ? `${variant.name ?? product.name} — ${variant.label}` : product.name,
          sub: product.sub,
          quantity,
          unitPrice: listPrice,
          listPrice,
          costPrice: variant ? variant.costPrice : product.costPrice,
          tierApplied: false,
        };
        return existing
          ? current.map((l) =>
              l.productId === product.id && (l.variantId ?? null) === (variant?.id ?? null)
                ? line
                : l,
            )
          : [...current, line];
      });
      setSearch('');
      setHighlight(0);
      searchRef.current?.focus();
    },
    [resetPayments, completeSale],
  );

  /* ---- barcode scanning --------------------------------------------------- */

  const lookupBarcode = useLookupBarcode();
  const lookupRef = useRef(lookupBarcode.mutateAsync);
  lookupRef.current = lookupBarcode.mutateAsync;

  const announceScan = useCallback((tone: 'ok' | 'bad', text: string) => {
    setScanResult({ tone, text });
    if (tone === 'ok') scanOkSound();
    else scanFailSound();
  }, []);

  // one scan or paste adds exactly one unit. A scanner's Enter suffix and a
  // paste event can both arrive for the same code; the second within this window is the same scan.
  const lastScan = useRef<{ code: string; at: number }>({ code: '', at: 0 });

  const onScan = useCallback(
    async (code: string) => {
      const barcode = code.trim();
      if (!barcode) return;
      const now = Date.now();
      if (lastScan.current.code === barcode && now - lastScan.current.at < 600) return;
      lastScan.current = { code: barcode, at: now };

      // The burst typed itself into the search box on its way past (we never
      // swallow characters). Clear it so the catalogue isn't left filtered by
      // a barcode that matches no product name.
      setSearch('');
      setHighlight(0);

      try {
        const product = await lookupRef.current(barcode);

        if (!product) {
          announceScan('bad', `No product has barcode ${barcode}`);
          return;
        }

        // A retired product still has its barcode, so the lookup happily
        // returns it — but the till refuses it at completion ("no longer
        // available"), which lands after the customer is already waiting.
        // Caught scanning a deactivated product on the real till: it went
        // onto the ticket and only failed on Complete sale. Say it now.
        if (product.isActive === false) {
          announceScan('bad', `${product.name} is retired — not for sale`);
          return;
        }

        // Round 5 Phase 4 #16: a variant's own barcode resolves straight to
        // THAT variant — GET /admin/products/barcode/:code checks
        // product_variants first — no picker needed, the scan already
        // disambiguated. A has_variants product scanned via its own
        // (frozen, essentially unused) barcode has nothing specific to add.
        if (product.hasVariants && !product.matchedVariant) {
          announceScan('bad', `${product.name} has variants — scan a specific variant's barcode`);
          return;
        }
        const variant = product.matchedVariant;
        if (variant && (variant.isActive === false || variant.stockQty <= 0)) {
          announceScan('bad', `${product.name} — none in stock, not added`);
          return;
        }

        // The till's existing rule is that an out-of-stock product cannot be
        // added — addProduct returns early on stockQty <= 0. Tapping one is
        // silently ignored, which is fine when you can see the button you
        // pressed. A scan has no such feedback, so we detect the same
        // condition here and say it out loud rather than changing the rule
        // or letting the scan look like it worked.
        if (!product.hasVariants && product.stockQty <= 0) {
          announceScan('bad', `${product.name} — none in stock, not added`);
          return;
        }

        addProduct(product, variant);
        announceScan(
          'ok',
          `Added ${variant ? `${variant.name ?? product.name} — ${variant.label}` : product.name}`,
        );
      } catch {
        announceScan('bad', `Couldn’t look up ${barcode} — check the connection`);
      }
    },
    [addProduct, announceScan],
  );

  useBarcodeScan((code) => void onScan(code), {
    // Stand down while the sale is finished and the receipt is showing, and
    // while any dialog/PIN lock is up (the hook's own default).
    enabled: completed === null,
  });

  // A success message is transient; a failure stays until the next scan.
  useEffect(() => {
    if (scanResult?.tone !== 'ok') return;
    const timer = setTimeout(() => setScanResult(null), 2600);
    return () => clearTimeout(timer);
  }, [scanResult]);

  const setQuantity = useCallback(
    (productId: string, quantity: number, variantId?: string | null) => {
      const product = products.data?.find((p) => p.id === productId);
      if (!product) return;
      // Round 5 Phase 4 #16: the variant's own stock/cost, cached at the
      // moment it was added (see lineVariants) — never product.stockQty,
      // which is frozen and meaningless once has_variants is true.
      const variant = variantId ? lineVariants[variantId] : undefined;
      resetPayments();
      const matches = (l: SaleLine) =>
        l.productId === productId && (l.variantId ?? null) === (variantId ?? null);
      if (quantity <= 0) {
        setLines((current) => current.filter((l) => !matches(l)));
        return;
      }
      const cap = variant ? variant.stockQty : product.stockQty;
      const clamped = Math.min(cap, quantity);
      setLines((current) => current.map((l) => (matches(l) ? { ...l, quantity: clamped } : l)));
    },
    [products.data, resetPayments, lineVariants],
  );

  /**
   * Change request item 10 — quantity and removal for a "Misc" line.
   *
   * Separate from setQuantity() because every step of that function is about
   * a catalogue product: it looks the product up, reads its stock as a cap,
   * and re-prices through the bulk-tier rules. A misc line has no product, no
   * stock to cap against and a price a person typed, so re-using that path
   * would mean threading "unless it's misc" through all four steps. Keyed on
   * the line's own client-side miscId.
   */
  const setMiscQuantity = useCallback(
    (miscId: string, quantity: number) => {
      resetPayments();
      if (quantity <= 0) {
        setLines((current) => current.filter((l) => l.miscId !== miscId));
        return;
      }
      setLines((current) => current.map((l) => (l.miscId === miscId ? { ...l, quantity } : l)));
    },
    [resetPayments],
  );

  /** Item 10 — add a one-off, non-catalogue item to the ticket. */
  const addMiscLine = useCallback(
    (input: { name: string; unitPrice: number; costPrice: number | null }) => {
      if (jobModeRef.current) return;
      completeSale.reset();
      resetPayments();
      setLines((current) => [
        ...current,
        {
          // No productId: that absence is what makes the server treat it as
          // misc, skip the catalogue lookup and skip stock consumption.
          miscId: `misc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          variantId: null,
          name: input.name,
          sub: 'One-off item',
          quantity: 1,
          unitPrice: input.unitPrice,
          listPrice: input.unitPrice,
          // undefined, not 0 — the server reads absent as "nobody knows yet"
          // and flags the line, where 0 would be recorded as a real zero cost
          // and quietly overstate the day's profit.
          ...(input.costPrice === null ? {} : { costPrice: input.costPrice }),
          tierApplied: false,
        },
      ]);
      setSearch('');
      searchRef.current?.focus();
    },
    [completeSale, resetPayments],
  );

  /* ---- payments ----------------------------------------------------------- */

  const addPayment = useCallback(
    (tender: PosTender) => {
      if (remaining <= 0) return;
      const id = `pay-${Date.now()}`;
      // Cards start PENDING so the amount can be trimmed before the machine is
      // asked for it. Cash and transfer settle on the spot.
      setPayments((c) => [
        ...c,
        {
          id,
          tender,
          amount: remaining,
          status: isCard(tender) ? 'pending' : 'approved',
          attempt: null,
          reference: '',
        },
      ]);
    },
    [remaining],
  );

  /** The half of sendToMachine that actually touches the terminal. */
  // The latest payments, readable from a callback without making it depend on them.
  const paymentsRef = useRef(payments);
  paymentsRef.current = payments;

  const startCardAttempt = useCallback((id: string) => {
    // Decided OUTSIDE the state updater: starting a card attempt has an effect (it opens a promise a person
    // later settles), and a state updater must be pure - React may run one twice (Strict Mode does).
    const portion = paymentsRef.current.find((p) => p.id === id);
    if (!portion || portion.status !== 'pending' || portion.amount <= 0) return;
    // Only card portions ever reach `pending`; this also narrows the tender
    // to the two machines.
    if (portion.tender !== 'pos1' && portion.tender !== 'pos2') return;

    const attempt = cardMachine.begin(portion.amount, portion.tender);
    void attempt.result.then((outcome) => {
      setPayments((c) =>
        outcome === 'approved'
          ? c.map((p) => (p.id === id ? { ...p, status: 'approved' } : p))
          : // Declined or cancelled at the machine: drop back to `pending`
            // with the amount intact, so the operator can retry on the other
            // machine or switch the whole portion to cash. The sale is never
            // stranded and nothing is recorded — only an approved leg is.
            c.map((p) => (p.id === id ? { ...p, status: 'pending', attempt: null } : p)),
      );
    });
    setPayments((c) => c.map((p) => (p.id === id ? { ...p, status: 'waiting', attempt } : p)));
  }, []);

  /**
   * Start a card payment on the machine for the amount now showing.
   *
   * Change request item 5 checks the machine's limit HERE, and the placement
   * is the whole point of it. This is the last moment before the customer's
   * card is actually charged: everything after cardMachine.begin() involves
   * real money on a real terminal. A limit checked when the sale is posted
   * would refuse a sale that had already taken the money, which is a worse
   * outcome than the limit being exceeded.
   *
   * The check is a live server read, not a cached figure, because the other
   * till may have taken something in the last few seconds. 0086's trigger
   * still refuses the write if anything slips past — that is the backstop,
   * not the plan.
   *
   * If the check itself fails (API down), the card is allowed through. A
   * shop that cannot take card payments because a limits endpoint is
   * unreachable is a worse failure than a limit briefly unenforced, and the
   * database still refuses a genuine breach at write time.
   */
  const sendToMachine = useCallback(
    async (id: string) => {
      const portion = payments.find((p) => p.id === id);
      if (!portion || portion.status !== 'pending' || portion.amount <= 0) return;
      if (portion.tender !== 'pos1' && portion.tender !== 'pos2') return;

      setCardLimitError(null);
      try {
        const check = await checkCardLimit.mutateAsync({
          tender: portion.tender,
          amount: portion.amount,
        });
        if (!check.allowed) {
          // Nothing has been charged — the terminal has not been touched.
          setCardLimitError(
            `${check.message ?? 'That card is over its limit.'} Take it on the other machine, or as cash.`,
          );
          return;
        }
      } catch {
        // Deliberately falls through — see the doc comment.
      }

      startCardAttempt(id);
    },
    [payments, checkCardLimit, startCardAttempt],
  );

  const setPaymentAmount = useCallback((id: string, amountPounds: string) => {
    const pence = Math.max(0, Math.round((Number(amountPounds) || 0) * 100));
    setPayments((c) => c.map((p) => (p.id === id ? { ...p, amount: pence } : p)));
  }, []);

  const setPaymentReference = useCallback((id: string, reference: string) => {
    setPayments((c) => c.map((p) => (p.id === id ? { ...p, reference } : p)));
  }, []);

  const removePayment = useCallback((id: string) => {
    setPayments((c) => {
      const portion = c.find((p) => p.id === id);
      portion?.attempt?.cancel();
      return c.filter((p) => p.id !== id);
    });
  }, []);

  /* ---- completion --------------------------------------------------------- */

  // One key per distinct attempt: the same ticket sent again (a retry after a lost response) reuses it, so
  // the server returns the sale it already made; any change to lines, discount or payments gets a new key.
  const saleAttempt = useRef<{ signature: string; key: string } | null>(null);
  const saleKeyFor = (signature: string) => {
    if (saleAttempt.current?.signature !== signature) {
      const key =
        globalThis.crypto?.randomUUID?.() ??
        `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
      saleAttempt.current = { signature, key };
    }
    return saleAttempt.current.key;
  };

  const complete = () => {
    if (jobLine && jobId) {
      takeJob.mutate(
        {
          jobId,
          payments: payments.map((p) => ({
            tender: p.tender,
            amount: p.amount,
            ...(p.reference.trim() ? { reference: p.reference.trim() } : {}),
          })),
          discount,
          owed: owedOnTicket.current,
        },
        {
          onSuccess: (result) => {
            setJobPaid(result);
            setLines([]);
            setPayments([]);
            setDiscountValue('');
          },
        },
      );
      return;
    }
    const signature = JSON.stringify({
      lines: lines.map((l) => [l.productId, l.variantId, l.miscId, l.quantity, l.unitPrice]),
      discount,
      payments: payments.map((p) => [p.tender, p.amount, p.reference]),
    });
    completeSale.mutate(
      {
        lines,
        discount,
        idempotencyKey: saleKeyFor(signature),
        // The amount is the operator's split of the SERVER-computed total —
        // confirming a card payment records that money arrived, it never
        // decides how much. `reference` is whatever was typed off the slip,
        // omitted entirely when blank rather than sent as an empty string.
        payments: payments.map((p) => ({
          tender: p.tender,
          amount: p.amount,
          ...(p.reference.trim() ? { reference: p.reference.trim() } : {}),
        })),
        belowCostReason: belowCost && belowCostReason.trim() ? belowCostReason.trim() : undefined,
      },
      {
        onSuccess: (sale) => {
          setCompleted(sale);
          setLines([]);
          setPayments([]);
          setDiscountValue('');
          setBelowCostReason('');
          // This attempt is done. Without this, a second sale that happens to have the exact same lines,
          // discount and payments as the one just completed (a common till pattern — e.g. two customers
          // each buying one of the same item for the same cash amount) would reuse this key, get read back
          // as a retry of THIS sale, and never actually be recorded.
          saleAttempt.current = null;
        },
      },
    );
  };

  const newSale = () => {
    if (jobPaid) {
      setJobPaid(null);
      takeJob.reset();
      router.replace('/pos');
    }
    setCompleted(null);
    completeSale.reset();
    searchRef.current?.focus();
  };

  // Stable handlers for the memoised tiles: openTile reads the latest addProduct through a ref,
  // so a ticket change does not hand every tile a new callback and redraw all of them.
  const openTileRef = useRef<(product: AdminProduct) => void>(() => undefined);
  openTileRef.current = (product) =>
    product.hasVariants ? setVariantPickerProduct(product) : addProduct(product);
  const openTile = useCallback((product: AdminProduct) => openTileRef.current(product), []);
  const { mutate: toggleFavouriteMutate } = toggleFavourite;
  const togglePin = useCallback(
    (productId: string, pinned: boolean) =>
      toggleFavouriteMutate({ productId, pinned, categoryId: activeCategoryId }),
    [toggleFavouriteMutate, activeCategoryId],
  );

  /* ---- search + keyboard -------------------------------------------------- */

  const filtered = useMemo(() => {
    // Retired products stay in `products.data` — Inventory's own "Retired"
    // filter needs them — but the till isn't that screen: nothing here
    // should be tappable, searchable or ticket-able once it's off sale.
    let list = (products.data ?? []).filter((p) => p.isActive !== false);
    // A folder narrows the universe before search does, not instead of it: picking "Mobile Panels"
    // then typing still searches only within it.
    if (categoryBranch) {
      list = list.filter((p) => p.categoryId && categoryBranch.has(p.categoryId));
    }
    const q = search.trim().toLowerCase();
    const matched = !q
      ? list
      : list.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            p.sub.toLowerCase().includes(q) ||
            (p.barcode ?? '').includes(q) ||
            (p.variationBarcodes ?? []).some((b) => b.includes(q)) ||
            (p.extraBarcodes ?? []).some((b) => b.barcode.includes(q)),
        );
    // Round 5 Phase 2 #3 — the caller's own pinned products float to the
    // top, everything else keeps its existing order below. A stable sort
    // (Array.prototype.sort is stable in every engine this ships to), so
    // this only ever reorders by favourite-or-not, nothing else. Unaffected
    // by folder selection above — personal pins float to the top of a
    // folder's own products exactly as they do for the whole catalogue.
    if (favouriteSet.size === 0) return matched;
    return [...matched].sort((a, b) => {
      const af = favouriteSet.has(a.id) ? 0 : 1;
      const bf = favouriteSet.has(b.id) ? 0 : 1;
      return af - bf;
    });
  }, [products.data, search, favouriteSet, categoryBranch]);

  const onSearchKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlight((h) => Math.min(filtered.length - 1, h + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlight((h) => Math.max(0, h - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      // Barcode scanners type the code + Enter: exact match wins instantly.
      const exact = products.data?.find((p) => p.barcode === search.trim());
      const target = exact ?? filtered[highlight] ?? filtered[0];
      if (target) addProduct(target);
    } else if (e.key === 'Escape') {
      setSearch('');
      setHighlight(0);
    }
  };

  useEffect(() => setHighlight(0), [search]);

  /* ---- render ------------------------------------------------------------- */

  /*
    On a counter screen (lg and up) the till is a FIXED-HEIGHT two-pane app,
    not a document: the grid fills the space pos-shell's <main> leaves under
    the header (one row or two), and each pane scrolls its own content. That
    keeps the totals and the payment buttons permanently on screen — the
    operator was previously having to scroll the whole page to reach
    "Complete sale", with the customer stood waiting. This used to start at
    xl, which put the ticket below the fold on every 1024–1279px till.

    Below lg the panes stack, and a fixed height would squash the ticket into
    a sliver, so there it stays `min-h` and the page scrolls normally.
  */
  return (
    <div className="grid min-h-[calc(100vh-53px)] lg:h-full lg:min-h-0 lg:grid-cols-[1fr_360px] lg:overflow-hidden xl:grid-cols-[1fr_440px]">
      {/* Catalogue side */}
      <section className="flex min-w-0 flex-col p-4 lg:min-h-0 print:hidden">
        <div className="mb-3 flex gap-2">
          <div className="relative min-w-0 flex-1">
            <ScanBarcode
              className="text-muted pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2"
              aria-hidden="true"
            />
            <Input
              ref={searchRef}
              autoFocus
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={onSearchKey}
              onPaste={(e) => {
                // a pasted barcode adds its product straight away — no Enter,
                // no click — exactly as a scan does (same lookup, same "not found" message, and
                // the box is cleared for the next one). Pasted words still just search, and so
                // do model names ("A54", "iPhone13", "SM-A546B"): a barcode here carries at least
                // six digits — the shop's own are 13, and so are most manufacturers'.
                const text = e.clipboardData.getData('text').trim();
                if (/^[0-9A-Za-z-]{6,64}$/.test(text) && (text.match(/\d/g)?.length ?? 0) >= 6) {
                  e.preventDefault();
                  void onScan(text);
                }
              }}
              placeholder="Scan a barcode or type to search — Enter adds"
              className="h-14 pl-12 text-base"
              aria-label="Scan or search products"
            />
          </div>
          {/*
            Change request item 10 — "Misc".

            Beside the search box rather than in the product grid, because it
            is the answer to "this isn't in the system", which is the thought
            someone has immediately after searching and finding nothing.
          */}
          <Button
            type="button"
            variant="outline"
            className="h-14 shrink-0 px-4"
            onClick={() => setMiscOpen(true)}
          >
            <Plus aria-hidden="true" />
            Misc
          </Button>
        </div>

        <MiscLineDialog
          open={miscOpen}
          onOpenChange={setMiscOpen}
          onAdd={(input) => {
            addMiscLine(input);
            setMiscOpen(false);
          }}
        />
        {/* The category tree as folders: tap to go in, the row of crumbs to come back out. */}
        {categoryTree && categoryTree.length > 0 ? (
          <div className="mb-3 grid gap-1.5">
            <div className="flex flex-wrap items-center gap-1" aria-label="Where you are">
              <button
                type="button"
                onClick={() => setActiveCategoryId(null)}
                className={cn(
                  'rounded-full px-3 py-1.5 text-xs font-semibold transition-colors duration-150',
                  activeCategoryId === null
                    ? 'bg-ink text-bone'
                    : 'bg-paper-2 text-muted hover:text-ink',
                )}
              >
                All
              </button>
              {categoryPath.map((c, i) => (
                <span key={c.id} className="flex items-center gap-1">
                  <span className="text-muted text-xs" aria-hidden="true">
                    ›
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveCategoryId(c.id)}
                    aria-current={i === categoryPath.length - 1 ? 'true' : undefined}
                    className={cn(
                      'rounded-full px-3 py-1.5 text-xs font-semibold transition-colors duration-150',
                      i === categoryPath.length - 1
                        ? 'bg-ink text-bone'
                        : 'bg-paper-2 text-muted hover:text-ink',
                    )}
                  >
                    {c.label}
                  </button>
                </span>
              ))}
              {session?.kind === 'staff' ? (
                activeCategoryId === defaultCategoryId ? (
                  <span className="text-muted ml-auto inline-flex items-center gap-1 self-center text-xs">
                    <Pin className="size-3" aria-hidden="true" />
                    Your default tab
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setTillFolder.mutate(activeCategoryId)}
                    disabled={setTillFolder.isPending}
                    className="text-muted hover:text-ink ml-auto inline-flex items-center gap-1 rounded-full px-2 py-1.5 text-xs font-semibold underline-offset-2 hover:underline"
                  >
                    <Pin className="size-3" aria-hidden="true" />
                    {setTillFolder.isPending ? 'Saving…' : 'Make this my default'}
                  </button>
                )
              ) : null}
            </div>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Categories">
              {categoryChips.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setActiveCategoryId(c.id)}
                  aria-pressed={activeCategoryId === c.id}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors duration-150',
                    activeCategoryId === c.id
                      ? 'bg-ink text-bone'
                      : 'bg-paper-2 text-muted hover:text-ink',
                  )}
                >
                  <Folder className="size-3" aria-hidden="true" />
                  {c.label}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {/*
          Scan feedback. role="status" (polite) rather than "alert" so it is
          announced without interrupting, and aria-live keeps it useful when
          the operator is looking at the customer rather than the screen.
        */}
        {scanResult ? (
          <div
            role="status"
            aria-live="polite"
            className={cn(
              'mb-3 flex items-center gap-2 rounded-md border px-3 py-2.5 text-sm font-semibold',
              scanResult.tone === 'ok'
                ? 'border-green-600/30 bg-green-50 text-green-900'
                : 'border-red-deep/30 text-red-deep bg-red-50',
            )}
          >
            {scanResult.tone === 'ok' ? (
              <Check className="size-4 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
            )}
            <span className="min-w-0 flex-1">{scanResult.text}</span>
            {scanResult.tone === 'bad' ? (
              <button
                type="button"
                onClick={() => setScanResult(null)}
                className="text-red-deep/70 hover:text-red-deep p-0.5"
                aria-label="Dismiss scan error"
              >
                <X className="size-4" />
              </button>
            ) : null}
          </div>
        ) : null}

        {products.isError ? (
          <div className="border-line bg-card rounded-lg border p-8 text-center">
            <p className="text-ink mb-3 text-sm font-semibold">The catalogue didn’t load.</p>
            <Button variant="outline" size="sm" onClick={() => products.refetch()}>
              Try again
            </Button>
          </div>
        ) : products.isPending ? (
          <div className="grid grid-cols-2 gap-2 md:grid-cols-3 lg:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="h-[92px]" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <EmptyState
            title="No match"
            /* Three genuinely different empty states, not two: a folder can
               be picked with a search typed, picked with nothing typed, or
               not picked at all. That last one is reachable with no search
               either — an empty or entirely-retired catalogue — and naming
               a folder there would print "undefined". */
            description={
              search.trim()
                ? activeCategory
                  ? `Nothing in “${activeCategory.label}” matches “${search}”. Check the spelling or the barcode.`
                  : `Nothing matches “${search}”. Check the spelling or the barcode.`
                : activeCategory
                  ? `Nothing in “${activeCategory.label}” yet.`
                  : 'No products on sale yet.'
            }
          />
        ) : (
          /*
            min-h-0 is what makes flex-1 + overflow-y-auto actually clip: a
            flex item defaults to min-height:auto and refuses to shrink below
            its content, so without it the catalogue pushes the pane taller
            than the viewport instead of scrolling inside it.
          */
          <div className="grid min-h-0 flex-1 auto-rows-min grid-cols-2 gap-2 overflow-y-auto md:grid-cols-3 lg:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {filtered.map((product, i) => (
              <ProductTile
                key={product.id}
                product={product}
                pinned={favouriteSet.has(product.id)}
                highlighted={Boolean(search) && i === highlight}
                onOpen={openTile}
                onTogglePin={togglePin}
              />
            ))}
          </div>
        )}
      </section>

      {/* Ticket side */}
      <aside className="border-line bg-card flex flex-col border-t lg:min-h-0 lg:border-l lg:border-t-0 print:hidden">
        {jobPaid ? (
          <JobPaymentDone result={jobPaid} onNewSale={newSale} />
        ) : completed ? (
          <SaleDone sale={completed} onNewSale={newSale} />
        ) : (
          <>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <p className="text-muted mb-2 text-[11px] font-bold uppercase tracking-[0.14em]">
                Ticket
              </p>
              {lines.length === 0 ? (
                <p className="text-muted py-10 text-center text-sm">
                  {jobId && jobOutstanding.isPending
                    ? 'Loading the repair…'
                    : jobId && jobOwed !== null && jobOwed <= 0
                      ? 'That repair is paid in full.'
                      : 'Scan or tap a product to start.'}
                </p>
              ) : (
                <ul className="grid gap-2">
                  {lines.map((line) => (
                    // Keyed on (productId, variantId), because that pair — not
                    // productId alone — is what makes a ticket line unique.
                    // addProduct/setQuantity/remove all match on both, so two
                    // variants of one product are deliberately two lines and
                    // were sharing a React key.
                    <li
                      key={line.miscId ?? `${line.productId}::${line.variantId ?? ''}`}
                      className="border-line rounded-md border p-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-ink truncate text-[13px] font-bold">{line.name}</p>
                          <p className="text-muted tabular text-[11px]">
                            {formatGBP(line.unitPrice)} each
                            {line.tierApplied ? (
                              <StatusChip tone="accent" className="ml-1.5">
                                Deal
                              </StatusChip>
                            ) : null}
                          </p>
                        </div>
                        <button
                          onClick={() =>
                            line.miscId
                              ? setMiscQuantity(line.miscId, 0)
                              : setQuantity(line.productId as string, 0, line.variantId)
                          }
                          className="text-muted hover:text-red-deep p-1"
                          aria-label={`Remove ${line.name}`}
                        >
                          <X className="size-4" />
                        </button>
                      </div>
                      {line.miscId?.startsWith('job-') ? (
                        <label className="mt-2 flex items-center justify-between gap-2 text-xs font-semibold">
                          <span className="text-muted">
                            Taking now (of {formatGBP(jobOwed ?? line.unitPrice)} owed)
                          </span>
                          <Input
                            type="number"
                            min="0"
                            step="0.01"
                            inputMode="decimal"
                            key={line.unitPrice}
                            defaultValue={(line.unitPrice / 100).toFixed(2)}
                            onBlur={(e) => setJobAmount(e.target.value)}
                            className="tabular h-9 w-28 text-right"
                            aria-label="Amount to take now (pounds)"
                          />
                        </label>
                      ) : null}
                      <div
                        className={cn(
                          'mt-2 flex items-center justify-between',
                          line.miscId?.startsWith('job-') && 'hidden',
                        )}
                      >
                        <div className="border-line bg-paper inline-flex items-center rounded-md border">
                          <QtyButton
                            label={`One less ${line.name}`}
                            onClick={() =>
                              line.miscId
                                ? setMiscQuantity(line.miscId, line.quantity - 1)
                                : setQuantity(
                                    line.productId as string,
                                    line.quantity - 1,
                                    line.variantId,
                                  )
                            }
                          >
                            <Minus className="size-4" aria-hidden="true" />
                          </QtyButton>
                          <span className="tabular min-w-[40px] text-center text-sm font-extrabold">
                            {line.quantity}
                          </span>
                          <QtyButton
                            label={`One more ${line.name}`}
                            onClick={() =>
                              line.miscId
                                ? setMiscQuantity(line.miscId, line.quantity + 1)
                                : setQuantity(
                                    line.productId as string,
                                    line.quantity + 1,
                                    line.variantId,
                                  )
                            }
                          >
                            <Plus className="size-4" aria-hidden="true" />
                          </QtyButton>
                        </div>
                        <span className="tabular text-ink text-sm font-extrabold">
                          {formatGBP(line.lineTotal ?? line.unitPrice * line.quantity)}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/*
              shrink-0: the money half of the ticket — discount, totals, the
              tender buttons and Complete sale — is never allowed to be
              compressed or pushed off screen. The ticket LINES above absorb
              the squeeze instead (they scroll); these controls always stay
              where the operator's hand expects them.
            */}
            <div className="border-line grid shrink-0 gap-3 border-t p-4">
              {/* Discount */}
              <div className="flex items-center gap-2">
                <span className="text-muted flex-1 text-[11px] font-bold uppercase tracking-[0.14em]">
                  Discount
                </span>
                <div
                  className="border-line bg-paper inline-flex rounded-md border p-0.5"
                  role="group"
                  aria-label="Discount type"
                >
                  {(['percent', 'amount'] as const).map((mode) => (
                    <button
                      key={mode}
                      onClick={() => {
                        if (mode === discountMode) return;
                        // 10% and £10 are different totals, so a payment already entered no longer fits.
                        if (discountValue) resetPayments();
                        setDiscountMode(mode);
                      }}
                      aria-pressed={discountMode === mode}
                      className={cn(
                        'rounded px-2 py-1 text-xs font-bold',
                        discountMode === mode ? 'bg-ink text-bone' : 'text-muted',
                      )}
                    >
                      {mode === 'percent' ? '%' : '£'}
                    </button>
                  ))}
                </div>
                <Input
                  type="number"
                  min="0"
                  step={discountMode === 'percent' ? '1' : '0.01'}
                  inputMode="decimal"
                  value={discountValue}
                  onChange={(e) => {
                    resetPayments();
                    setDiscountValue(e.target.value);
                  }}
                  // A scroll while this stays focused shouldn't silently
                  // change a money amount via the native number spinner.
                  onWheel={(e) => e.currentTarget.blur()}
                  className="tabular h-9 w-24 text-right"
                  aria-label={`Discount ${discountMode === 'percent' ? 'percentage' : 'in pounds'}`}
                />
              </div>

              {/* Totals */}
              <div className="grid gap-0.5 text-sm">
                <p className="text-muted flex justify-between">
                  <span>Subtotal</span>
                  <span className="tabular">{formatGBP(subtotal)}</span>
                </p>
                {discount > 0 ? (
                  <p className="text-red-deep flex justify-between font-semibold">
                    <span>Discount</span>
                    <span className="tabular">−{formatGBP(discount)}</span>
                  </p>
                ) : null}
                <p className="text-ink flex items-baseline justify-between">
                  <span className="font-bold uppercase">Total</span>
                  <span className="font-display tabular text-3xl font-extrabold tracking-tight">
                    {formatGBP(total)}
                  </span>
                </p>
              </div>

              {belowCost ? (
                <div
                  className="border-warning/50 bg-warning/10 text-ink-2 flex flex-col gap-2 rounded-md border px-3 py-2 text-xs font-semibold"
                  role="alert"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle
                      className="text-warning mt-0.5 size-4 shrink-0"
                      aria-hidden="true"
                    />
                    <span>This total is at or below cost. The sale can still go through.</span>
                  </div>
                  <input
                    type="text"
                    value={belowCostReason}
                    onChange={(e) => setBelowCostReason(e.target.value)}
                    placeholder="Reason (optional) — e.g. damaged stock, staff discount, price match"
                    aria-label="Reason for below-cost sale (optional)"
                    className="border-line bg-background text-ink w-full rounded border px-2 py-1.5 text-xs font-normal"
                  />
                </div>
              ) : null}

              {/*
                Change request item 5. The card was NOT run — this fires
                before the terminal is touched — so the wording has to make
                that unmistakable, or staff will go looking for a payment to
                void that never happened.
              */}
              {cardLimitError ? (
                <div
                  role="alert"
                  className="border-red-deep/30 text-red-deep mb-2 flex items-start gap-2 rounded-md border bg-red-50 px-3 py-2.5 text-sm font-semibold"
                >
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    {cardLimitError}
                    <span className="mt-0.5 block text-xs font-normal">
                      Nothing was charged — the card hasn’t been run.
                    </span>
                  </span>
                </div>
              ) : null}

              {/* Payments */}
              {lines.length > 0 ? (
                <div className="grid gap-2">
                  {payments.length > 0 ? (
                    <ul className="grid gap-1.5">
                      {payments.map((p) => (
                        <li
                          key={p.id}
                          className={cn(
                            'flex flex-wrap items-center gap-2 rounded-md px-2.5 py-2 text-[13px]',
                            p.status === 'waiting' ? 'bg-blush' : 'bg-paper-2/70',
                          )}
                        >
                          <span className="text-ink flex-1 font-semibold">
                            {tenderLabel(p.tender)}
                          </span>

                          {p.status === 'waiting' ? (
                            <>
                              <span className="text-red-deep animate-pulse text-xs font-bold">
                                Waiting for card… {formatGBP(p.amount)}
                              </span>
                              <Button
                                size="sm"
                                className="h-7 px-2 text-[11px]"
                                onClick={() => p.attempt?.confirm()}
                              >
                                Card approved
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-[11px]"
                                onClick={() => p.attempt?.cancel()}
                              >
                                Declined
                              </Button>
                              <button
                                type="button"
                                onClick={() => removePayment(p.id)}
                                className="text-muted hover:text-red-deep p-1"
                                aria-label={`Remove the ${tenderLabel(p.tender)} portion`}
                              >
                                <X className="size-3.5" />
                              </button>
                            </>
                          ) : (
                            <>
                              {/* Amount is editable for cash/transfer, and for a card
                                  portion until it's sent — that's what makes a split
                                  across POS 1 and POS 2 possible. */}
                              {p.status === 'pending' || !isCard(p.tender) ? (
                                <div className="relative">
                                  <span className="text-muted absolute left-2 top-1/2 -translate-y-1/2 text-xs">
                                    £
                                  </span>
                                  {/* Uncontrolled on purpose: reformatting a controlled
                                      value mid-keystroke fights the cursor. Keyed per
                                      portion so a re-add starts fresh. */}
                                  <Input
                                    key={p.id}
                                    type="number"
                                    min="0"
                                    step="0.01"
                                    inputMode="decimal"
                                    defaultValue={(p.amount / 100).toFixed(2)}
                                    onChange={(e) => setPaymentAmount(p.id, e.target.value)}
                                    // Same reasoning as the discount input above —
                                    // a busy till is exactly where an accidental
                                    // scroll-while-focused amount change is likely.
                                    onWheel={(e) => e.currentTarget.blur()}
                                    className="tabular h-8 w-24 pl-6 text-right text-[13px]"
                                    aria-label={`${tenderLabel(p.tender)} amount`}
                                  />
                                </div>
                              ) : (
                                <span className="tabular font-bold">{formatGBP(p.amount)}</span>
                              )}

                              {p.status === 'pending' ? (
                                <Button
                                  size="sm"
                                  className="h-8 px-2.5 text-[11px]"
                                  disabled={p.amount <= 0 || checkCardLimit.isPending}
                                  onClick={() => void sendToMachine(p.id)}
                                  title={`Send ${formatGBP(p.amount)} to ${tenderLabel(p.tender)}`}
                                >
                                  {checkCardLimit.isPending ? 'Checking…' : 'Send to machine'}
                                </Button>
                              ) : null}

                              <button
                                onClick={() => removePayment(p.id)}
                                className="text-muted hover:text-red-deep p-1"
                                aria-label={`Remove ${tenderLabel(p.tender)} payment`}
                              >
                                <X className="size-3.5" />
                              </button>

                              {/* Slip reference, once the machine has approved.
                                  Always optional: a busy counter will skip it,
                                  and demanding it would either block a finished
                                  sale or produce junk data. */}
                              {p.status === 'approved' && isCard(p.tender) ? (
                                <Input
                                  value={p.reference}
                                  onChange={(e) => setPaymentReference(p.id, e.target.value)}
                                  placeholder="Slip ref (optional)"
                                  aria-label={`${tenderLabel(p.tender)} receipt reference (optional)`}
                                  className="h-8 w-full text-[12px]"
                                />
                              ) : null}
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : null}

                  {/* Remaining — unmissable */}
                  {payments.length > 0 ? (
                    <p
                      className={cn(
                        'tabular rounded-md px-3 py-2 text-center text-sm font-extrabold',
                        remaining === 0
                          ? 'bg-success/10 text-success'
                          : remaining < 0
                            ? 'bg-red-tint text-red-deep'
                            : 'bg-paper-2 text-ink',
                      )}
                      aria-live="polite"
                    >
                      {remaining < 0
                        ? `Over by ${formatGBP(-remaining)} — take some off`
                        : remaining > 0
                          ? `Remaining ${formatGBP(remaining)}`
                          : allApproved
                            ? 'Fully paid'
                            : // Covered on paper, but a card hasn't gone through yet.
                              'Send the card payment to finish'}
                    </p>
                  ) : null}

                  {nothingToPay && payments.length === 0 ? (
                    <p
                      className="bg-success/10 text-success rounded-md px-3 py-2 text-center text-sm font-extrabold"
                      role="status"
                    >
                      Nothing to pay
                    </p>
                  ) : null}

                  {remaining > 0 ? (
                    <div
                      className={cn(
                        'grid gap-1.5',
                        tenderButtons.length === 3 ? 'grid-cols-3' : 'grid-cols-4',
                      )}
                    >
                      {tenderButtons.map(({ tender, label, icon: Icon }) => (
                        <button
                          key={tender}
                          onClick={() => addPayment(tender)}
                          className="border-line bg-paper hover:border-red hover:text-red rounded-md border py-2.5 text-center transition-colors duration-150"
                          title={`Take ${formatGBP(remaining)} by ${tenderLabel(tender)}`}
                        >
                          <Icon className="mx-auto size-4" aria-hidden="true" />
                          <span className="mt-1 block text-[11px] font-bold uppercase">
                            {label}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : null}

                  {completeSale.isError ? (
                    <p className="text-red-deep text-xs font-semibold" role="alert">
                      {completeSale.error.message}
                    </p>
                  ) : null}
                  {takeJob.isError ? (
                    <p className="text-red-deep text-xs font-semibold" role="alert">
                      {takeJob.error.message}
                    </p>
                  ) : null}

                  <Button
                    size="lg"
                    className="h-14 text-base"
                    disabled={!canComplete}
                    onClick={complete}
                  >
                    {completeSale.isPending || takeJob.isPending
                      ? 'Completing…'
                      : hasJobLine
                        ? nothingToPay
                          ? `Apply discount · ${formatGBP(discount)}`
                          : `Take payment · ${formatGBP(total)}`
                        : `Complete sale · ${formatGBP(total)}`}
                  </Button>
                </div>
              ) : null}
            </div>
          </>
        )}
      </aside>

      {completed ? <Receipt sale={completed} /> : null}

      {variantPickerProduct ? (
        <VariantPickerDialog
          product={variantPickerProduct}
          onClose={() => setVariantPickerProduct(null)}
          onPick={(variant) => {
            addProduct(variantPickerProduct, variant);
            setVariantPickerProduct(null);
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * Round 5 Phase 4 #16. Opened by tapping a has_variants tile — one tap per
 * variant, same speed-first intent as the plain tile grid this sits on top
 * of. Only active, in-stock variants are pickable; an out-of-stock one is
 * shown, greyed, so staff can see it exists rather than wondering where it
 * went.
 */
function VariantPickerDialog({
  product,
  onClose,
  onPick,
}: {
  product: AdminProduct;
  onClose: () => void;
  onPick: (variant: ProductVariant) => void;
}) {
  const { data: variants, isPending, isError, error, refetch } = useProductVariants(product.id);
  const pickable = (variants ?? []).filter((v) => v.isActive);

  // Client changes, Oct 2026 #2: the picker always opens with a search box (the client's bug report
  // of 24 Oct: it used to appear only past six variations). Every word typed must appear in the
  // label or the barcode ("red pro" finds "Red – iPhone 13 Pro"), and a scan typed into it works
  // too: Enter takes the exact barcode match, or the only in-stock match left.
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  const shown = pickable.filter((v) => {
    const text = [v.label, v.barcode ?? '', ...v.extraBarcodes.map((b) => b.barcode)]
      .join(' ')
      .toLowerCase();
    return words.every((w) => text.includes(w));
  });
  const pickFromSearch = () => {
    const exact = pickable.find(
      (v) =>
        (v.barcode !== null && v.barcode.toLowerCase() === q) ||
        v.extraBarcodes.some((b) => b.barcode.toLowerCase() === q),
    );
    const inStock = shown.filter((v) => v.stockQty > 0);
    const only = inStock.length === 1 ? inStock[0] : undefined;
    const choice = exact && exact.stockQty > 0 ? exact : q ? only : undefined;
    if (choice) onPick(choice);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{product.name}</DialogTitle>
        </DialogHeader>
        {isPending ? (
          <Skeleton className="h-24 w-full" />
        ) : isError ? (
          // A failed load is not an empty product (VPS report FON-008): say what went wrong and let the
          // cashier try again, instead of claiming there are no variants.
          <div className="grid gap-3">
            <EmptyState
              title="Couldn’t load the variants"
              description={
                error instanceof Error ? error.message : 'Something went wrong. Try again.'
              }
            />
            <Button variant="outline" onClick={() => void refetch()}>
              Try again
            </Button>
          </div>
        ) : pickable.length === 0 ? (
          <EmptyState title="No variants" description="This product has no active variants yet." />
        ) : (
          <div className="grid gap-2">
            <div className="relative">
              <Search
                className="text-muted pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2"
                aria-hidden="true"
              />
              <Input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    pickFromSearch();
                  }
                }}
                placeholder={`Search ${pickable.length} variations or scan…`}
                aria-label="Search the variations"
                className="pl-9 pr-10"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="Clear the search"
                  className="text-muted hover:text-ink absolute right-2 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded"
                >
                  <X className="size-4" aria-hidden="true" />
                </button>
              ) : null}
            </div>
            {shown.length === 0 ? (
              <p className="text-muted py-6 text-center text-sm">
                No variation matches “{query.trim()}”.
              </p>
            ) : null}
            <div className="grid max-h-[60vh] gap-2 overflow-y-auto">
              {shown.map((v) => {
                const out = v.stockQty <= 0;
                return (
                  <button
                    key={v.id}
                    type="button"
                    disabled={out}
                    onClick={() => onPick(v)}
                    className={cn(
                      'border-line rounded-ui flex items-center justify-between border px-3 py-2.5 text-left text-sm transition-colors',
                      out
                        ? 'cursor-not-allowed opacity-45'
                        : 'hover:border-red hover:bg-red-tint/40 cursor-pointer',
                    )}
                  >
                    <span className="font-semibold">{v.label}</span>
                    <span className="tabular text-xs">
                      {formatGBP(v.price)}
                      {out ? ' · out of stock' : ''}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function QtyButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      aria-label={label}
      className="text-muted hover:text-ink px-2.5 py-2 transition-colors duration-150"
    >
      {children}
    </button>
  );
}

function JobPaymentDone({
  result,
  onNewSale,
}: {
  result: JobTillPaymentResult;
  onNewSale: () => void;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
      <span className="bg-success/10 flex size-14 items-center justify-center rounded-full">
        <Check className="text-success size-6" aria-hidden="true" />
      </span>
      <div>
        <p className="font-display text-ink text-xl font-extrabold uppercase">
          {result.paid > 0 ? 'Payment taken' : 'Discount applied'}
        </p>
        <p className="text-muted tabular mt-1 text-sm">
          {result.reference} · {formatGBP(result.paid)}
        </p>
        {result.discount > 0 ? (
          <p className="text-red-deep tabular mt-1 text-sm font-semibold">
            Discount −{formatGBP(result.discount)}
          </p>
        ) : null}
        <ul className="text-muted mt-2 text-xs">
          {result.payments.map((p, i) => (
            <li key={i} className="tabular">
              {tenderLabel(p.tender as Tender)} — {formatGBP(p.amount)}
            </li>
          ))}
        </ul>
        <p className="text-ink tabular mt-3 text-sm font-semibold">
          {result.outstanding > 0
            ? `${formatGBP(result.outstanding)} still owed on this repair`
            : result.paidTotal > 0
              ? 'Paid in full'
              : 'Nothing left to pay'}
        </p>
      </div>
      <div className="grid w-full max-w-[260px] gap-2">
        <PrintButton
          kind="job_receipt"
          entityId={result.jobId}
          dedupeKey={`job-receipt-${result.jobId}`}
          repeatable
          label="Print receipt"
        />
        <Button asChild variant="outline">
          <Link href="/pos/jobs">Back to jobs</Link>
        </Button>
        <Button onClick={onNewSale}>New sale</Button>
      </div>
    </div>
  );
}

function SaleDone({ sale, onNewSale }: { sale: Sale; onNewSale: () => void }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
      <span className="bg-success/10 flex size-14 items-center justify-center rounded-full">
        <Check className="text-success size-6" aria-hidden="true" />
      </span>
      <div>
        <p className="font-display text-ink text-xl font-extrabold uppercase">Sale complete</p>
        <p className="text-muted tabular mt-1 text-sm">
          {sale.reference} · {formatGBP(sale.total)}
        </p>
        <ul className="text-muted mt-2 text-xs">
          {sale.payments.map((p, i) => (
            <li key={i} className="tabular">
              {tenderLabel(p.tender)} — {formatGBP(p.amount)}
            </li>
          ))}
        </ul>
      </div>
      {/*
        RECEIPTS ARE ON DEMAND, NOT AUTOMATIC. Client-confirmed: "we do print
        receipts from the direct system if customer needs". So this is a button
        someone presses when the customer asks, and a sale that completes with
        nobody pressing it is the normal case — not a missed print.

        `dedupeKey` is the sale id, so pressing it twice is a no-op rather than
        two receipts. That matters more here than anywhere else on the till:
        two receipts for one sale is what a fraudulent return looks like.
      */}
      <div className="grid w-full max-w-[260px] gap-2">
        <PrintButton
          kind="sale_receipt"
          entityId={sale.id}
          dedupeKey={`sale-receipt-${sale.id}`}
          label="Print receipt"
        />
        {/*
          The old browser-print path, kept deliberately.

          It prints a DIFFERENT receipt from the agent (no barcode, no card
          slip reference), which is a real problem — but it is what works
          today, and no receipt at all is worse than two that differ. Retire
          this once the agent is proven on the shop's real hardware
          (CLAUDE.md).
        */}
        <Button variant="ghost" size="sm" onClick={() => printService.printReceipt()}>
          <Printer aria-hidden="true" />
          Print via browser (fallback)
        </Button>
        <Button onClick={onNewSale} size="lg" className="h-12">
          New sale
        </Button>
      </div>
    </div>
  );
}

/**
 * Change request item 10 — the "Misc" popup.
 *
 * Three fields, and the third one's optionality is the whole feature: "if
 * cost price is left blank, checkout must still be allowed to complete
 * immediately", with the line flagged so the figure can be filled in later.
 *
 * Blank is therefore sent as ABSENT, not as zero. The server reads absent as
 * "nobody knows yet" and flags the line; a deliberate 0 is recorded as a real
 * zero cost. Collapsing the two would either overstate the day's profit
 * silently (blank treated as £0) or put every genuinely-free item on the
 * chase-up list forever.
 *
 * The selling price a staff member types here IS the price charged — the one
 * place in the till where that is true, because there is no catalogue row to
 * price against. See the comment in pos.routes.ts for how narrowly that is
 * confined.
 */
function MiscLineDialog({
  open,
  onOpenChange,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdd: (input: { name: string; unitPrice: number; costPrice: number | null }) => void;
}) {
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [cost, setCost] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName('');
    setPrice('');
    setCost('');
    setError(null);
  }, [open]);

  const submit = () => {
    const trimmed = name.trim();
    if (trimmed.length < 2) {
      setError('Give it a name — it goes on the customer’s receipt.');
      return;
    }
    const priceNumber = Number(price);
    if (!price.trim() || !Number.isFinite(priceNumber) || priceNumber < 0) {
      setError('Enter what you’re charging for it.');
      return;
    }
    // Blank stays blank. Number('') is 0, which is exactly the confusion this
    // guards against.
    let costPrice: number | null = null;
    if (cost.trim()) {
      const costNumber = Number(cost);
      if (!Number.isFinite(costNumber) || costNumber < 0) {
        setError('That cost price isn’t a number. Leave it blank if you don’t know it.');
        return;
      }
      costPrice = pounds(costNumber);
    }
    onAdd({ name: trimmed, unitPrice: pounds(priceNumber), costPrice });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Miscellaneous item</DialogTitle>
          <DialogDescription>
            Something that isn’t in the system. It won’t touch stock and won’t appear in the
            catalogue.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3">
          <Field label="What is it?" htmlFor="misc-name">
            <Input
              id="misc-name"
              autoFocus
              placeholder="e.g. USB-C cable (no barcode)"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submit();
              }}
            />
          </Field>
          <Field label="Price (£)" htmlFor="misc-price">
            <Input
              id="misc-price"
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              className="tabular"
              placeholder="0.00"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submit();
              }}
            />
          </Field>
          <Field
            label="Cost to us (£, optional)"
            htmlFor="misc-cost"
            hint="Leave blank if you don’t know — the sale still goes through, and it’s listed for someone to fill in later."
          >
            <Input
              id="misc-cost"
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              className="tabular"
              placeholder="Don’t know"
              value={cost}
              onChange={(e) => setCost(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submit();
              }}
            />
          </Field>

          {error ? (
            <p className="text-red-deep text-sm font-semibold" role="alert">
              {error}
            </p>
          ) : null}

          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="button" onClick={submit}>
              Add to ticket
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
