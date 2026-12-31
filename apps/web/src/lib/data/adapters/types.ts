import type {
  BarcodeMatchGroup,
  BarcodeJoinResult,
  PagedBookings,
  PagedCashEntries,
  PagedDayCloses,
  PagedOrders,
  PagedRefunds,
  PagedTransactions,
  PageRequest,
  ShopComparison,
  MasterProduct,
  AdminShop,
  AdminShopInput,
  ShopSummary,
  JobRefund,
  JobTillPaymentResult,
  AdminCategory,
  AdminProduct,
  AnalyticsQuery,
  AnalyticsSummary,
  SoldItems,
  CounterSaleDetail,
  RepairDetail,
  AuthUser,
  SwitchableStaff,
  CustomerAddress,
  AddressBookEntry,
  AddressBookInput,
  Booking,
  BookingInput,
  CashEntry,
  CashEntryInput,
  CategoryInput,
  DayClose,
  DayCloseInput,
  CardMachinesToday,
  PettyCash,
  Category,
  DeliveryQuote,
  DeliveryQuoteInput,
  Device,
  AdminDevice,
  AdminDeviceInput,
  Id,
  InventorySummary,
  Job,
  JobInput,
  JobOutstanding,
  JobPage,
  JobPart,
  JobPartInput,
  JobPartRemoval,
  JobPaymentInput,
  JobPaymentRecord,
  JobQuery,
  JobStatusChange,
  LabelTemplate,
  LowStockProduct,
  PrintAgent,
  PrinterNames,
  PrintEnqueueInput,
  PrintEnqueueResult,
  PrintJob,
  PrintResolveOutcome,
  PrintStatus,
  LabelTemplateInput,
  Order,
  OrderDocument,
  OrderDocumentKind,
  OrderInput,
  OrderStatus,
  PaymentIntentDetails,
  RepairSubType,
  AdminRepairSubType,
  RepairSubTypeInput,
  DevicePrice,
  PriceProduct,
  RepairPriceLink,
  Product,
  ProductInput,
  ProductQuery,
  ProductVariations,
  VariationEdit,
  VariationPreview,
  VariationStructureInput,
  Promotion,
  PromotionGroup,
  PromotionGroupInput,
  Refund,
  RefundInput,
  RepairOffer,
  RepairType,
  RepairConversionFields,
  AdminRepairType,
  AdminRepairTypeInput,
  AdminDelivery,
  JobSms,
  SmsTemplatesScreen,
  JobStatus,
  InventoryLogQuery,
  PagedInventoryChanges,
  PagedRegisteredBarcodes,
  ToLinkBarcode,
  GoodsInCreatedProduct,
  GoodsInProductInput,
  BarcodeRegisterFilter,
  ChangeReview,
  PagedStockIntakes,
  StockIntake,
  StockIntakeInput,
  Review,
  AdminReview,
  AdminReviewInput,
  ProductReview,
  ProductReviewInput,
  ReviewEligibility,
  AdminProductReview,
  Sale,
  SaleInput,
  SellRequest,
  SellAcceptPreview,
  SellRequestInput,
  ShopSettings,
  ShopSettingsPatch,
  ShopDetails,
  SignInInput,
  SignUpInput,
  Staff,
  StaffInput,
  TodayReport,
  PastSalesPage,
  PendingCostLine,
  PosCategory,
  ScheduledPettyCash,
  VariationRowInput,
  CardLimitCheck,
  TodaySummary,
  OrderTrackingResult,
  OrderPaymentStatus,
  Transaction,
  TransactionsQuery,
  TradeInPayout,
  TradeInPayoutInput,
  TradeInPayoutPage,
  TradeInPayoutQuery,
  RestockInput,
  RestockedProduct,
  SellRequestPage,
  SellRequestQuery,
  SellStatus,
  SellAcceptToken,
} from '../types';
import type { SupplierFilter } from '@/lib/supplier-filter';

/**
 * THE CONTRACT
 * ============
 * `DataAdapter` is the single boundary between the UI and any data source.
 * Components NEVER call this directly — they call the TanStack Query hooks in
 * `@/lib/data/hooks`, which call `http.adapter.ts` — the one implementation.
 *
 * Every method is fully typed and returns Promises. Adding a capability to the
 * UI means: add a method here first, then implement it in http.adapter.ts.
 */
export interface DataAdapter {
  // ---- Shop catalogue ------------------------------------------------------
  listProducts(query?: ProductQuery): Promise<Product[]>;
  getProductBySlug(slug: string): Promise<Product | null>;
  /**
   * Round 3 #4.1a: "can the bag hold N of this" — a yes/no, checked before
   * the cart accepts a quantity, never the real count (customers never see
   * stock numbers — only the three-state stockStatus already on Product).
   */
  checkProductAvailability(
    productId: string,
    quantity: number,
    variantId?: string,
  ): Promise<boolean>;
  listCategories(): Promise<Category[]>;

  // ---- Repair booking ------------------------------------------------------
  listDevices(): Promise<Device[]>;
  listRepairTypes(): Promise<RepairType[]>;

  /**
   * Change request item 2 — turn a repair request into a bench job.
   *
   * Only the missing details travel. Everything the customer already gave is
   * read from the request row server-side, so nothing here can rewrite their
   * own submission on its way to the bench.
   */
  /**
   * Change request item 2 — which details each repair type needs at intake,
   * keyed by repair type id. Staff-only, and separate from listRepairTypes()
   * for the reason in its own type comment: that one is the public endpoint.
   */
  listRepairConversionFields(): Promise<RepairConversionFields>;

  /**
   * Change request item 4 — accounts offered on the till lock screen, and
   * switching to one on that person's own PIN.
   *
   * Both are callable while the session is LOCKED, which is the only state
   * they are ever used from. The switch ends the outgoing person's session
   * and mints a real one for the incoming person, marked pos_only so the
   * admin surface stays refused.
   */
  listSwitchableStaff(): Promise<SwitchableStaff[]>;
  switchStaffSession(staffId: Id, pin: string): Promise<AuthUser>;

  convertBookingToJob(
    bookingId: Id,
    input: {
      quotedPrice?: number | null;
      intakeDetails?: Record<string, string>;
      smsUpdates?: boolean;
    },
  ): Promise<{ id: Id; reference: string }>;
  /** The grades a repair comes in (0109) — deleted ones left out. */
  listRepairSubTypes(): Promise<RepairSubType[]>;
  /** What one device can be repaired for, at what price — only what it offers (0109). */
  listRepairOffers(deviceId: Id): Promise<RepairOffer[]>;
  /** Mail-in repair request (no appointment — 6.4). Returns a tracking ref. */
  createBooking(input: BookingInput): Promise<Booking>;

  // ---- Sell / trade-in (6.5) ----------------------------------------------
  createSellRequest(input: SellRequestInput): Promise<SellRequest>;

  // ---- Reviews -------------------------------------------------------------
  listReviews(): Promise<Review[]>;

  // ---- Shop orders / checkout ---------------------------------------------
  /**
   * What delivery would actually cost — same zone/rate logic createOrder()
   * uses, before the order exists, so the checkout screen can show the real
   * fee instead of a self-picked tier that might not match what's charged.
   */
  getDeliveryQuote(input: DeliveryQuoteInput): Promise<DeliveryQuote>;
  createOrder(input: OrderInput): Promise<Order>;
  /**
   * Begin paying for an order that already exists.
   *
   * Deliberately takes a REFERENCE and not an amount. The order was priced and
   * stored server-side by `createOrder` before this is ever called, and the
   * charge is built from that stored total — there is no amount parameter here
   * for a caller to get wrong or a browser to tamper with.
   *
   * `email` resolves a guest order: references are sequential and guessable,
   * so one alone must never let a stranger start a payment against someone
   * else's order.
   *
   * Returns a null `clientSecret` when the environment has no payment
   * provider — see PaymentIntentDetails.
   */
  createPaymentIntent(reference: string, email?: string): Promise<PaymentIntentDetails>;
  /**
   * Round 3 #1.3: staff lookup, no email — for Returns finding an order to
   * process a refund against. A SEPARATE method from the customer lookup
   * on purpose, not that method with `email` omitted: the customer-facing
   * one requires an email and returns null without it (by design — see its
   * own comment); this one is staff-authorized instead, a genuinely
   * different authorization path, not a laxer version of the same one.
   */
  lookupOrderAsStaff(reference: string): Promise<Order | null>;

  // ---- Public tracking (Round 5 Phase 3 #23) --------------------------------
  /**
   * ID-only guest lookup (the /track page) — no email. Deliberately returns
   * almost nothing: just courier + tracking number, `null` for an unknown
   * reference. References are sequential and guessable, so the
   * minimal response shape is
   * most of the mitigation for that; the API route rate-limits this
   * specific endpoint as the other half. Orders only — repair/sell
   * tracking no longer lives on this public page (Phase 1 #32: tracking is
   * purchases-only); a signed-in customer's own history is the account
   * dashboard (#22) instead.
   */
  getOrderTracking(reference: string): Promise<OrderTrackingResult | null>;
  /** Checkout confirmation: has the payment for this order landed? Proven by the payment intent id. */
  getOrderPaymentStatus(reference: string, intentId: string): Promise<OrderPaymentStatus>;

  // ---- Admin read surface (dashboard) -------------------------------------
  listOrders(): Promise<Order[]>;
  listBookings(): Promise<Booking[]>;

  // ---- Customer account dashboard (Round 5 Phase 3 #22) --------------------
  // Signed-in customers only — self-scoped server-side, same as the saved
  // address methods above.
  /** The caller's own order history, newest first. */
  listMyOrders(): Promise<Order[]>;
  /** The caller's own repair booking history, newest first. */
  listMyBookings(): Promise<Booking[]>;
  listAddressBook(): Promise<AddressBookEntry[]>;
  saveAddressBookEntry(input: AddressBookInput & { id?: Id }): Promise<AddressBookEntry>;
  setDefaultAddressBookEntry(id: Id): Promise<void>;
  deleteAddressBookEntry(id: Id): Promise<void>;
  /**
   * Move an online order along its fulfilment path (e.g. paid → ready →
   * shipped/collected, or cancelled). Throws on an unknown order or an
   * illegal transition. `tracking` is only meaningful for status:
   * 'shipped' — the API rejects that transition without both fields set.
   * Returns the updated order.
   */
  updateOrderStatus(
    id: Id,
    status: OrderStatus,
    tracking?: { courier?: string; trackingNumber?: string },
  ): Promise<Order>;

  /**
   * The V5C/driving-licence uploads for a plate order
   * (GET /orders/:reference/documents).
   */
  listOrderDocuments(reference: string): Promise<OrderDocument[]>;
  approveOrderDocument(reference: string, kind: OrderDocumentKind): Promise<void>;
  rejectOrderDocument(reference: string, kind: OrderDocumentKind, reason: string): Promise<void>;
  /** A fresh 60s signed download link, minted on click — never cached. */
  getOrderDocumentDownloadUrl(
    reference: string,
    kind: OrderDocumentKind,
  ): Promise<{ signedUrl: string | null; note?: string }>;

  // ==========================================================================
  // ADMIN (item 7). Everything below is dashboard-only — never called from a
  // storefront component. POS mutations (item 8) will extend this same block.
  // ==========================================================================

  // ---- Analytics -----------------------------------------------------------
  /** Aggregated business summary for an inclusive date range. */
  getAnalytics(query: AnalyticsQuery): Promise<AnalyticsSummary>;
  /** What sold in the range: order by order for one day, item by item for longer. */
  getSoldItems(query: AnalyticsQuery): Promise<SoldItems>;
  /** One till sale or refund in full, for the Counter Sales pop-up. */
  getCounterSale(id: Id): Promise<CounterSaleDetail>;
  /** One repair in full, for the Sold items pop-up. */
  getRepairDetail(jobId: Id): Promise<RepairDetail>;

  // ---- Jobs (bench pipeline) ----------------------------------------------
  listJobs(): Promise<Job[]>;
  /** The board's paginated, filtered list. */
  listJobPage(query?: JobQuery): Promise<JobPage>;
  getJob(id: Id): Promise<Job>;
  /**
   * A status move plus the evidence that move requires — a revised quote to
   * block on approval, a tracking number to post back, a reason to cancel. The
   * server's transition guard is the authority; this carries what it needs.
   */
  /** The shops this member of staff can see (all of them for an owner). */
  listShops(): Promise<ShopSummary[]>;
  /**
   * The long lists, one page at a time with whole-list figures. Search and filters travel to the
   * server (the browser only holds a page), and the shop being viewed rides along as ?shop=.
   */
  listTransactionsPage(
    query: TransactionsQuery & PageRequest & { search?: string },
  ): Promise<PagedTransactions>;
  listRefundsPage(request: PageRequest & { search?: string }): Promise<PagedRefunds>;
  /** Old receipts at this till's shop, for printing one again (permission `pos.operate`). */
  listPastSales(request: PageRequest & { date?: string; search?: string }): Promise<PastSalesPage>;
  listCashEntriesPage(
    request: PageRequest & { date?: string; from?: string; to?: string; search?: string },
  ): Promise<PagedCashEntries>;
  listDayClosesPage(request: PageRequest): Promise<PagedDayCloses>;
  listOrdersPage(
    query: PageRequest & {
      status?: string[];
      search?: string;
      from?: string;
      to?: string;
      sort?: 'oldest';
    },
  ): Promise<PagedOrders>;
  listBookingsPage(
    query: PageRequest & { status?: string[]; search?: string },
  ): Promise<PagedBookings>;
  /** Every open shop's figures side by side for a range (owner). */
  getShopComparison(query: AnalyticsQuery): Promise<ShopComparison>;
  /** The master list, for "Add Product from Master List". */
  listMasterProducts(query: {
    search?: string;
    barcode?: string;
    /** This category and everything under it. */
    categoryId?: Id;
  }): Promise<MasterProduct[]>;
  /** Copy a master product into the caller's shop (no stock, no cost). */
  copyMasterProduct(masterId: Id): Promise<AdminProduct>;
  /** Several master products at once; each lands live in Inventory > Unreviewed (0129). */
  copyManyMasterProducts(
    masterIds: Id[],
  ): Promise<{ added: number; failed: { masterId: string; error: string }[] }>;
  /** The tick on an Unreviewed product: it joins the normal inventory list. */
  markProductReviewed(productId: Id): Promise<AdminProduct>;
  /** Several Unreviewed products into Inventory in one go. */
  markProductsReviewed(productIds: Id[]): Promise<{ moved: number }>;
  /** Read-only: manufacturer barcodes that two or more shops hold. */
  listBarcodeMatches(): Promise<BarcodeMatchGroup[]>;
  /** Join the products behind these barcodes into one website listing each. */
  joinBarcodeMatches(barcodes: string[]): Promise<BarcodeJoinResult>;
  /** Takes back a master-list copy whose pop-up was closed unsaved. False = it was kept. */
  discardUnsavedCopy(productId: Id): Promise<{ removed: boolean }>;
  /** Owner only: every shop with its details, including closed ones. */
  listAdminShops(): Promise<AdminShop[]>;
  saveShop(input: AdminShopInput & { id?: Id }): Promise<AdminShop>;
  changeJobStatus(id: Id, change: JobStatusChange): Promise<Job & { refunds: JobRefund[] }>;
  /**
   * Take money for a repair AT THE TILL — the same checkout as a sale (split payments, card-limit
   * check, slip references). The server decides the amounts are legal; the screen only proposes.
   */
  takeJobPaymentAtTill(input: {
    jobId: Id;
    payments: SaleInput['payments'];
    /** Pence let off. Anyone who can take the payment can give one. */
    discount: number;
    /** What the ticket said the job owed; the server refuses if that has changed. */
    owed: number;
  }): Promise<JobTillPaymentResult>;
  /** Walk-in "Add job" at the counter. Returns the job with its reference. */
  createJob(input: JobInput): Promise<Job>;
  /** Parts fitted to a job. Cost is frozen at the moment of fitting. */
  listJobParts(id: Id): Promise<JobPart[]>;
  /**
   * Fits a part. This CONSUMES stock from the same pool the shop sells from —
   * it is not a note on a job, it is a stock movement.
   */
  addJobPart(id: Id, input: JobPartInput): Promise<JobPart>;
  /** Takes a part off an open job and puts its stock back. */
  removeJobPart(id: Id, partId: Id): Promise<JobPartRemoval>;
  /**
   * Records money against a job. The server caps the total at the job's price
   * — every tender, cash included — and derives `paymentStatus` from what it
   * holds. The amount recorded is the amount entered; change is not modelled.
   */
  recordJobPayment(id: Id, input: JobPaymentInput): Promise<JobPaymentRecord>;
  /**
   * The true, live "what does this job still owe" (batch 2 item A) — never
   * derived from `Job.depositAmount`, which freezes once the job is fully
   * paid. The payments panel reads this instead of computing outstanding
   * from the job object it already has.
   */
  getJobOutstanding(id: Id): Promise<JobOutstanding>;

  // ---- Inventory -----------------------------------------------------------
  listAdminProducts(): Promise<AdminProduct[]>;
  /**
   * Active, alert-on, still-in-stock products at/below their own threshold —
   * the DB view's own definition (0043), which matches `productIsLowStock()`
   * exactly. Used by the Overview dashboard's "X low on stock" widget instead
   * of recomputing the check client-side over the full product list.
   */
  listLowStockProducts(): Promise<LowStockProduct[]>;
  /**
   * Total stock and total inventory value (cost basis, whole catalogue) —
   * the Inventory tab's own totals (0079). Counts every unit on hand,
   * retired lines included, and reports the retired portion separately.
   * Backed by inventory_summary(), not derived from listAdminProducts()
   * here — see that migration's own comment for why a client-side sum over
   * the admin products list would under-count every variant-enabled product.
   */
  getInventorySummary(): Promise<InventorySummary>;
  /**
   * Barcode lookup for the scanner (till + inventory).
   *
   * Resolves to `null` for an unknown code rather than throwing — the real
   * endpoint answers a miss with HTTP 200 and a JSON `null` body, not a 404,
   * so "no such barcode" is an ordinary answer and only a transport/auth
   * failure is an error. Callers must distinguish the two: an unknown
   * barcode has to be shown to staff, loudly.
   */
  getProductByBarcode(code: string): Promise<AdminProduct | null>;
  createProduct(input: ProductInput): Promise<AdminProduct>;
  updateProduct(id: Id, input: ProductInput): Promise<AdminProduct>;
  deleteProduct(id: Id): Promise<void>;
  /** Round 4 #BUG-10: the undo for `deleteProduct` — nothing else ever sets
   * a retired product's `isActive` back to true. */
  restoreProduct(id: Id): Promise<AdminProduct>;
  /** Quick +/- stock adjustment from the table (never below 0). */
  adjustStock(id: Id, delta: number): Promise<AdminProduct>;

  // ---- Product variations (0107) --------------------------------------------
  /** A product's option types and live variations (empty for a plain product). */
  getProductVariations(productId: Id): Promise<ProductVariations>;
  /** What saving this structure would do — changes nothing. */
  previewVariationStructure(
    productId: Id,
    input: VariationStructureInput,
  ): Promise<VariationPreview>;
  /** Save the options and bring the variations in line, in one transaction. */
  saveVariationStructure(productId: Id, input: VariationStructureInput): Promise<ProductVariations>;
  updateVariation(productId: Id, variantId: Id, edit: VariationEdit): Promise<ProductVariations>;
  addVariationRows(productId: Id, rows: VariationRowInput[]): Promise<ProductVariations>;
  renameVariation(productId: Id, variantId: Id, name: string): Promise<ProductVariations>;
  removeVariation(productId: Id, variantId: Id): Promise<ProductVariations>;
  bulkUpdateVariations(
    productId: Id,
    variantIds: Id[],
    edit: VariationEdit,
  ): Promise<ProductVariations>;
  setDefaultVariation(productId: Id, variantId: Id): Promise<ProductVariations>;
  /** A fresh barcode for every variation that has none. */
  generateVariationBarcodes(productId: Id): Promise<ProductVariations>;
  /** Turn variations off: every variation is deleted and the product is plain again. */
  disableVariations(productId: Id): Promise<void>;

  /**
   * Uploads one product photo and returns its real, public URL — the only
   * place a raw `File` crosses this boundary rather than a typed payload,
   * since this is a genuine binary upload, not a JSON call. The caller adds
   * the returned URL to a product's `images` array; nothing is written to
   * `product_images` until the product itself is created/saved, and that
   * write still passes through the server's own `.url()` validation
   * (BUG-01) regardless of what this returns. Throws ApiError on a rejected
   * file (wrong type, over the size cap) or a failed upload.
   */
  uploadProductImage(file: File): Promise<string>;

  /**
   * Removes a photo that never ended up attached to a saved product (BUG-15
   * hardening) — dropped from the dialog before save, or the dialog
   * cancelled outright with fresh uploads still sitting in it. `url` rather
   * than an id: there may be no product row at all yet in create mode.
   * Best-effort on the caller's side too — this is cleanup, not a step
   * anything else waits on.
   */
  deleteProductImage(url: string): Promise<void>;

  /**
   * Round 5 #12: uploads a signed buy-in form and returns its storage PATH
   * (never a public URL — the `buy-in-forms` bucket is private, unlike
   * product photos). The caller sets the returned path into the product
   * form's own `buyInForm` field, submitted with the rest of the product on
   * save — same pattern as `uploadProductImage` and `images`.
   */
  uploadBuyInForm(file: File): Promise<string>;

  /**
   * Uploads one number-plate verification document and returns its private
   * STORAGE KEY (audit finding CRIT-02). The key is what
   * `OrderVerification` carries into `createOrder` — the checkout used to
   * put the local FILENAME there and never upload anything at all.
   *
   * Never a URL: the `id-documents` bucket has no public-read policy, so
   * the browser never holds a link to the file it just sent.
   */
  uploadOrderDocument(kind: 'v5c' | 'driving_licence', file: File): Promise<string>;

  /**
   * A short-lived (60s) signed download link for an already-saved product's
   * buy-in form. Minted on demand — never cached, since it expires almost
   * immediately by design.
   */
  getBuyInFormDownloadUrl(productId: Id): Promise<{ signedUrl: string; filename: string }>;

  // ---- Categories (FEATURE-05) ----------------------------------------------
  /**
   * Every category, admin's-eye view — real rows with id/parentId, unlike
   * `listCategories()` above (the storefront's flat slug+label filter list).
   */
  listAdminCategories(): Promise<AdminCategory[]>;
  createCategory(input: CategoryInput): Promise<AdminCategory>;
  updateCategory(id: Id, input: CategoryInput): Promise<AdminCategory>;
  /**
   * Real delete — unlike products/suppliers, a category has no sale/order
   * history of its own to preserve. Throws ApiError 409 while any product or
   * subcategory still references it (ON DELETE RESTRICT, migration 0045) —
   * move them first.
   */
  deleteCategory(id: Id): Promise<void>;

  // ---- Promotions (in-store bulk pricing — storefront never reads these) ---
  /**
   * Flat, one entry per product — the shape the TILL wants, for a per-product
   * price lookup. The admin screen uses the grouped methods below.
   */
  listPromotions(): Promise<Promotion[]>;
  /**
   * Grouped, one entry per offer — the shape the ADMIN SCREEN wants, where an
   * offer covering six products is one row, not six.
   */
  listPromotionGroups(): Promise<PromotionGroup[]>;
  /**
   * Creates or replaces a whole offer in ONE transaction. `groupId` absent =
   * create, present = replace. Tiers are replaced wholesale, not merged.
   *
   * There is deliberately no per-product create/update/delete: applying an
   * offer product-by-product can half-succeed, leaving some products at bulk
   * prices and others at shelf prices on real sales.
   */
  savePromotionGroup(input: PromotionGroupInput): Promise<PromotionGroup>;

  /**
   * Change request item 3 — a fresh, unused barcode for stock that arrived
   * without one. Server-side because "unique" is a claim about the database
   * that only the server can check; a browser-generated number would be
   * unique in the sense of "random", which is not the sense meant.
   */
  generateBarcode(): Promise<string>;
  /** Another barcode on a product, or on one of its variations (0122). */
  addExtraBarcode(
    productId: Id,
    barcode: string,
    variantId?: Id,
  ): Promise<{ id: string; barcode: string }>;
  removeExtraBarcode(productId: Id, barcodeId: Id): Promise<void>;
  deletePromotionGroup(groupId: Id): Promise<void>;

  // ---- Payments / cash / refunds ------------------------------------------
  /** Settled payments inside an inclusive date range, newest first. */
  listTransactions(query: TransactionsQuery): Promise<Transaction[]>;
  listCashEntries(): Promise<CashEntry[]>;
  createCashEntry(input: CashEntryInput): Promise<CashEntry>;
  /** The shop's current trading day (Europe/London), decided by the server. */
  getShopDay(): Promise<string>;

  // ---- Staff session lock -------------------------------------------------
  /** Locks this device's staff session, server-side. */
  lockStaffSession(): Promise<void>;
  /** Unlocks it. Throws ApiError 401 on a wrong (or unset) PIN. */
  unlockStaffSession(pin: string): Promise<void>;
  /** Sets/changes the caller's own 4-digit PIN. */
  setStaffPin(pin: string): Promise<void>;
  /**
   * Round 5 Phase 2 #4 — the caller's own auto-lock override, in minutes.
   * `null` clears it back to the shop default. Always self-scoped
   * server-side; there is no way to pass another staff member's id.
   */
  setOwnIdleLock(idleLockMinutes: number | null): Promise<void>;
  /** The caller's own default till tab (0119); `null` = All. Self-scoped server-side. */
  setOwnTillFolder(categoryId: Id | null): Promise<void>;
  /** The caller's own rows per page in Inventory; 0 = All. */
  setOwnInventoryPageSize(pageSize: number): Promise<void>;

  // ---- Pinned favourite products (Round 5 Phase 2 #3) -----------------------
  // Per-account — every method here reads/writes only the caller's own
  // favourites, server-enforced (there is no staff id parameter to pass).
  /** Product ids the caller has pinned, in no particular order. */
  /** Pins are kept per place: a favourite folder id, or null for "All products". */
  listFavouriteProductIds(categoryId?: Id | null): Promise<Id[]>;
  pinFavouriteProduct(productId: Id, categoryId?: Id | null): Promise<void>;
  unpinFavouriteProduct(productId: Id, categoryId?: Id | null): Promise<void>;

  /** The category tree the till browses by (client changes v2, section 4). */
  listPosCategories(): Promise<PosCategory[]>;

  /** A Petty Cash In booked ahead (0128). Admin only. */
  listScheduledPettyCash(): Promise<ScheduledPettyCash[]>;
  schedulePettyCash(input: {
    date: string;
    amount: number;
    note: string;
  }): Promise<ScheduledPettyCash>;
  cancelScheduledPettyCash(id: Id): Promise<void>;

  /** Past end-of-day cash-ups, newest first, each with its stored breakdown. */
  listDayCloses(): Promise<DayClose[]>;
  /**
   * Close today. The server computes the expected figure and the breakdown —
   * the caller sends only the count. Throws ApiError 409 if this shop day has
   * already been closed.
   */
  createDayClose(input: DayCloseInput): Promise<DayClose>;
  /** Today's petty cash for the caller's shop (0121). */
  getPettyCash(): Promise<PettyCash>;
  /** What each of the shop's card machines should show today (0132). Card figures only. */
  getCardMachinesToday(): Promise<CardMachinesToday>;
  listRefunds(): Promise<Refund[]>;
  /**
   * Record a return. Throws if a supplied reference is unknown, if the amount
   * exceeds what was paid, or if the sale is outside the window / has no
   * receipt and `override` is false. Also posts money out to the ledger and —
   * when `restock` is true — puts the returned line items back into stock.
   */
  createRefund(input: RefundInput): Promise<Refund>;

  // ---- Trade-ins / buy-ins -------------------------------------------------
  /* ---- Trade-in queue (staff) --------------------------------------------
   * Every one of these is gated on `tradein.manage` server-side. Quotes are
   * always a person's figure: the server stamps who and when from the
   * session, and there is no pricing formula anywhere in this path.
   */
  listSellRequestPage(query?: SellRequestQuery): Promise<SellRequestPage>;
  getSellRequest(id: Id): Promise<SellRequest>;
  /** Sets the amount AND moves the request to `quoted`, in one call. */
  quoteSellRequest(id: Id, amount: number): Promise<SellRequest>;
  setSellRequestStatus(id: Id, status: SellStatus): Promise<SellRequest>;
  /**
   * Issues the customer's one-time acceptance link. The plaintext token comes
   * back exactly once, here — only its hash is stored — so it must be shown
   * and never persisted client-side.
   */
  createSellAcceptToken(id: Id): Promise<SellAcceptToken>;
  /** Guest-facing: redeem the token from the link. No auth; the token is the proof. */
  /** Read-only: what the link is for (offer, device, reference). Does not spend the token. */
  previewSellAcceptance(token: string): Promise<SellAcceptPreview>;
  acceptSellRequest(token: string): Promise<SellRequest>;

  listTradeInPayoutPage(query?: TradeInPayoutQuery): Promise<TradeInPayoutPage>;
  /** Walk-in buy-in, no prior request. */
  createTradeInPayoutFor(sellRequestId: Id, input: TradeInPayoutInput): Promise<TradeInPayout>;
  /** Manual, never automatic — the recorded cost is the payout amount. */
  restockPayout(payoutId: Id, input: RestockInput): Promise<RestockedProduct>;

  /**
   * Record a device bought in from a customer. Posts a NEGATIVE `trade-in`
   * transaction so the payout is deducted from revenue for the period.
   */
  createTradeInPayout(input: TradeInPayoutInput): Promise<TradeInPayout>;

  // ---- Staff ---------------------------------------------------------------
  listStaff(): Promise<Staff[]>;
  createStaff(input: StaffInput): Promise<Staff>;
  updateStaff(id: Id, input: StaffInput): Promise<Staff>;

  // ---- Label templates -----------------------------------------------------
  listLabelTemplates(): Promise<LabelTemplate[]>;
  /** Upsert: with `id` updates that template, without it creates a new one. */
  saveLabelTemplate(input: LabelTemplateInput & { id?: Id }): Promise<LabelTemplate>;
  deleteLabelTemplate(id: Id): Promise<void>;

  // ---- Reviews (admin) -------------------------------------------------------
  // `listReviews()` above is the public, published-only read the storefront
  // uses. These are the management equivalents — every row, published or
  // not — mirroring the label-template shape exactly.
  listAdminReviews(): Promise<AdminReview[]>;
  /** Upsert: with `id` updates that review, without it creates a new one. */
  saveReview(input: AdminReviewInput & { id?: Id }): Promise<AdminReview>;
  deleteReview(id: Id): Promise<void>;

  // ---- Product reviews (Round 5 Phase 4 #21) --------------------------------
  // DELIBERATELY separate from Reviews (above) — see 0062_product_reviews.sql.
  /** Approved reviews on one product's own page — public, no auth. */
  listProductReviews(productId: Id): Promise<ProductReview[]>;
  /** Signed-in only — whether THIS customer may submit a review, or already
   * has one (and its state). Server checks real order history; never
   * trust a client-side "you bought this" assumption. */
  getReviewEligibility(productId: Id): Promise<ReviewEligibility>;
  /** Throws ApiError with the server's own message on refusal (not
   * purchased, already reviewed, rate-limited) — the same posture as every
   * other write in this app. */
  submitProductReview(productId: Id, input: ProductReviewInput): Promise<void>;
  /** Moderation queue, every product. `status` narrows to pending/approved;
   * omitted returns everything. */
  listAdminProductReviews(status?: 'pending' | 'approved'): Promise<AdminProductReview[]>;
  approveProductReview(id: Id): Promise<AdminProductReview>;
  deleteProductReview(id: Id): Promise<void>;

  // ---- Device models (admin) -------------------------------------------------
  // Round 4 #FEAT-01. `listDevices()` above is the public, active-only read
  // Repair/Sell-In use. Same shape as reviews: full list here (active and
  // not), one upsert, and `deleteDevice` is a soft-delete — see the
  // deviceInputBodySchema comment on why nothing hard-deletes a device.
  listAdminDevices(): Promise<AdminDevice[]>;
  saveDevice(input: AdminDeviceInput & { id?: Id }): Promise<AdminDevice>;
  deleteDevice(id: Id): Promise<void>;
  /** One device's repair price list (0109). */
  getDevicePrices(id: Id): Promise<DevicePrice[]>;
  /** Products matching a name or barcode, for a repair price to follow. */
  searchPriceProducts(query: string): Promise<PriceProduct[]>;
  /** The repairs whose price follows this product. */
  getRepairPriceLinks(productId: Id): Promise<RepairPriceLink[]>;
  listAdminRepairSubTypes(): Promise<AdminRepairSubType[]>;
  saveRepairSubType(input: RepairSubTypeInput & { id?: Id }): Promise<AdminRepairSubType>;
  /** Soft delete: past jobs keep it; it stops being offered anywhere. */
  deleteRepairSubType(id: Id): Promise<void>;

  // ---- Repair types (admin) -------------------------------------------------
  // Round 5 #33 (admin half). `listRepairTypes()` above is the public,
  // active-only read /repair uses. Same shape as devices immediately above:
  // full list here (active and not), one upsert, and `deleteRepairType` is a
  // soft-delete for the same reason.
  listAdminRepairTypes(): Promise<AdminRepairType[]>;
  saveRepairType(input: AdminRepairTypeInput & { id?: Id }): Promise<AdminRepairType>;
  deleteRepairType(id: Id): Promise<void>;

  // ---- Repair-stage texts (0105) ----
  /**
   * The texts for the shop in the switcher (or the defaults on All shops). `defaults` asks for
   * the shared defaults whatever the switcher says — how the owner edits them, since All shops
   * is view only (C-4).
   */
  getSmsTemplates(defaults?: boolean): Promise<SmsTemplatesScreen>;
  saveSmsTemplate(
    status: JobStatus,
    input: { enabled: boolean; body: string },
    defaults?: boolean,
  ): Promise<SmsTemplatesScreen>;
  /** The shop goes back to the default text for this stage. */
  resetSmsTemplate(status: JobStatus): Promise<SmsTemplatesScreen>;
  listJobSms(jobId: Id): Promise<JobSms[]>;
  resendJobSms(jobId: Id): Promise<JobSms[]>;
  setJobSmsUpdates(jobId: Id, smsUpdates: boolean): Promise<Job>;

  // ---- Inventory logs (0103/0104) — two logs, never combined ----
  /** The till's own recent deliveries. */
  listTillStockIntakes(): Promise<StockIntake[]>;
  createStockIntake(input: StockIntakeInput): Promise<StockIntake>;
  listStockIntakesPage(query: InventoryLogQuery & PageRequest): Promise<PagedStockIntakes>;
  /** The quick "new product" form on Goods in (0123): a till-only product, no stock yet. */
  createGoodsInProduct(input: GoodsInProductInput): Promise<GoodsInCreatedProduct>;
  /** Barcodes from deliveries waiting for their product, in the till's shop. */
  listToLinkBarcodes(): Promise<ToLinkBarcode[]>;
  /** Links one: the barcode is registered on the product and its quantity received. */
  linkToLinkBarcode(id: Id, productId: Id, variantId?: Id | null): Promise<void>;
  dismissToLinkBarcode(id: Id): Promise<void>;
  /** The Goods in barcode register — the audit report. */
  listRegisteredBarcodesPage(
    query: InventoryLogQuery & { status?: BarcodeRegisterFilter } & PageRequest,
  ): Promise<PagedRegisteredBarcodes>;
  downloadBarcodeRegisterPdf(
    query: InventoryLogQuery & { status?: BarcodeRegisterFilter },
  ): Promise<Blob>;
  listInventoryChangesPage(query: InventoryLogQuery & PageRequest): Promise<PagedInventoryChanges>;
  /** One log as a PDF file, filtered exactly as its page is. */
  downloadInventoryLogPdf(log: 'goods-in' | 'changes', query: InventoryLogQuery): Promise<Blob>;
  /**
   * The Stock Take sheet as a PDF: one shop's products with barcodes and an empty Remarks box.
   * `shopId` only from All shops, where the sheet has to be told which shop to count.
   */
  getStockTakePdf(filter: {
    categoryId?: string;
    supplier: SupplierFilter;
    shopId?: string;
  }): Promise<Blob>;
  /** Check or flag one change-log entry, or clear it (`null`) — 0120. */
  reviewInventoryChange(id: Id, status: 'checked' | 'flagged' | null): Promise<ChangeReview | null>;

  // ---- Delivery (0102): rates, remote postcodes, free-delivery threshold. Owner writes. ----
  getAdminDelivery(): Promise<AdminDelivery>;
  updateFreeDeliveryThreshold(pence: number): Promise<AdminDelivery>;
  saveDeliveryRate(id: Id, input: { price: number; available: boolean }): Promise<AdminDelivery>;
  addDeliveryPrefix(input: { prefix: string; zoneId: Id }): Promise<AdminDelivery>;
  removeDeliveryPrefix(prefix: string): Promise<AdminDelivery>;

  // ---- Printing ------------------------------------------------------------
  /**
   * Ask the shop's print agent for a piece of paper.
   *
   * Takes an ENTITY ID, never content — the server loads the sale (or refund,
   * or product) and builds the payload itself. A client that could post a
   * finished payload could print any total it liked onto shop letterhead.
   *
   * A repeated `dedupeKey` is a SUCCESS, not an error: pressing Print twice
   * must be a no-op, not two receipts and a scary message.
   */
  enqueuePrintJob(input: PrintEnqueueInput): Promise<PrintEnqueueResult>;
  /** `attention` narrows to the jobs waiting on a human: unconfirmed + failed. */
  listPrintQueue(opts?: { attention?: boolean }): Promise<PrintJob[]>;
  /**
   * Answer the one question the system cannot: did paper actually come out?
   * `printed` closes the job; `reprint` puts it back on the queue.
   */
  resolvePrintJob(id: Id, outcome: PrintResolveOutcome): Promise<void>;
  /** The agents, their two printers, and health judged against opening hours. */
  listPrintAgents(): Promise<PrintAgent[]>;
  /** Is this shop's till PC listening? For the Print button; any staff member may ask. */
  getPrintStatus(): Promise<PrintStatus>;
  /** The shop's Windows printer names (label and receipt). */
  getPrinterNames(): Promise<PrinterNames>;
  savePrinterNames(input: { label: string | null; receipt: string | null }): Promise<PrinterNames>;
  /** Registers a print agent; the token comes back ONCE and can never be shown again. */
  createPrintAgent(input: {
    name: string;
    primary?: boolean;
  }): Promise<{ id: string; name: string; isPrimary: boolean; token: string }>;
  /** Switches an agent's token off for good. */
  revokePrintAgent(id: string): Promise<void>;

  // ---- Settings ------------------------------------------------------------
  getSettings(): Promise<ShopSettings>;
  /**
   * PUBLIC shop details. Unauthenticated on purpose — the storefront has no
   * session and counter staff don't hold `settings.manage`, so this is the
   * only way either of them can read the shop_settings row that 0009 says
   * every screen, receipt and policy page must read.
   */
  getShopDetails(): Promise<ShopDetails>;
  updateSettings(patch: ShopSettingsPatch): Promise<ShopSettings>;

  // ==========================================================================
  // EMPLOYEE POS (item 8)
  // ==========================================================================

  /**
   * Complete a counter sale: validates the split-payment sum, deducts stock,
   * records one settled transaction per payment portion, returns the sale
   * for the receipt. Throws with a human message on any rule violation.
   */
  completeSale(input: SaleInput): Promise<Sale>;
  /**
   * Is this ticket at or below cost? Answered by the server — the till operator is not sent cost
   * prices (costs.view), so the browser cannot work it out, and only a yes/no comes back.
   */
  checkBelowCost(input: { lines: SaleInput['lines']; discount: number }): Promise<boolean>;

  /** TODAY's sales total + count only — the one figure employees may see. */
  getTodaySummary(): Promise<TodaySummary>;

  /**
   * TODAY's fuller picture for the employee day panel — total, distinct sales,
   * payment mix and the day's sales list. Scoped hard to the current trading
   * day: no history, no cost/margin (permission `sales.today`).
   */
  getTodayReport(): Promise<TodayReport>;

  /**
   * Change request item 10 — misc sale lines rung through with no cost price.
   * A filtered read of sale_lines, not a new table. `costs.view`: this is
   * margin data, and the till operator who rang the sale does not
   * automatically get to see what the shop paid.
   */
  /**
   * Change request item 5. Asked before the card is run, never after — the
   * till charges the physical terminal before it posts the sale, so a limit
   * checked at sale time would refuse money that had already been taken.
   */
  checkCardLimit(tender: 'pos1' | 'pos2', amount: number): Promise<CardLimitCheck>;

  listPendingCostLines(): Promise<PendingCostLine[]>;
  setJobPartCost(id: Id, costPrice: number): Promise<void>;
  setSaleLineCost(id: Id, costPrice: number): Promise<void>;

  // ==========================================================================
  // AUTH — sign-in is apps/api's own (user_accounts / auth_sessions)
  // ==========================================================================

  getSession(): Promise<AuthUser | null>;
  signIn(input: SignInInput): Promise<AuthUser>;
  /**
   * Real email verification: no
   * session is minted here any more — `verificationRequired: true` means
   * exactly that, and the caller shows a "check your email" screen instead
   * of treating this as a completed sign-in.
   */
  signUp(input: SignUpInput): Promise<{ email: string; verificationRequired: boolean }>;
  /**
   * Starts Google sign-in. This is a REDIRECT flow, not a synchronous
   * exchange — the browser navigates to Google and back, so this can never
   * resolve with an `AuthUser` the way `signIn`/`signUp` do. It resolves
   * once the redirect has been kicked off (or rejects if it couldn't be
   * started, e.g. the provider isn't configured); the actual session is
   * established by the API's own /auth/google/callback, which then sends
   * the browser to `/auth/callback` here.
   *
   * Resolving means a full-page navigation to Google is already in flight —
   * nothing has signed in yet, and the caller must not navigate itself:
   * doing so raced the browser handoff and won, landing the visitor back on
   * the homepage before Google was ever reached.
   *
   * `redirectTo` carries where sign-in should land once it's done — threaded
   * through as `?next=` on the `/auth/callback` URL and read back there.
   */
  signInWithGoogle(redirectTo?: string): Promise<void>;
  /** Uses the token from a confirmation email; signs the customer in. */
  confirmEmail(token: string): Promise<AuthUser>;
  /** Whether a password-reset link is still usable — asked before showing the form. */
  checkPasswordResetToken(token: string): Promise<boolean>;
  /** Sets a new password from a reset link. Signs the account out everywhere. */
  completePasswordReset(token: string, password: string): Promise<void>;
  /** Staff sign-in (separate route). */
  staffSignIn(input: SignInInput): Promise<AuthUser>;
  requestPasswordReset(email: string): Promise<void>;
  signOut(): Promise<void>;

  // ---- Saved address (Round 5 #30) ------------------------------------------
  // Signed-in customers only — the caller (checkout) never invokes these for
  // a guest. `null` means no saved address yet, not an error.
  getCustomerAddress(): Promise<CustomerAddress | null>;
  saveCustomerAddress(input: CustomerAddress): Promise<void>;
}
