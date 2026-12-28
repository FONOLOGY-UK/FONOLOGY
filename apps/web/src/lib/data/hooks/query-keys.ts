import type {
  SellRequestQuery,
  TradeInPayoutQuery,
  AnalyticsQuery,
  TransactionsQuery,
  JobQuery,
  ProductQuery,
} from '../types';

/**
 * Centralised query-key factory. Every hook derives its key from here so cache
 * invalidation stays consistent and typo-free.
 */
export const queryKeys = {
  products: {
    all: ['products'] as const,
    list: (query?: ProductQuery) => ['products', 'list', query ?? {}] as const,
    detail: (slug: string) => ['products', 'detail', slug] as const,
  },
  categories: ['categories'] as const,
  repair: {
    devices: ['repair', 'devices'] as const,
    types: ['repair', 'types'] as const,
    /** Item 2 — per-repair-type intake requirements. Staff-only. */
    conversionFields: ['repair', 'conversion-fields'] as const,
    subTypes: ['repair', 'sub-types'] as const,
    /** What one device can be repaired for, and at what price (0109). */
    offers: (deviceId: string) => ['repair', 'offers', deviceId] as const,
  },
  reviews: ['reviews'] as const,
  orders: {
    all: ['orders'] as const,
    detail: (reference: string) => ['orders', 'detail', reference] as const,
    deliveryQuote: (linesKey: string, delivery: string, postcode: string) =>
      ['orders', 'delivery-quote', linesKey, delivery, postcode] as const,
    documents: (reference: string) => ['orders', 'documents', reference] as const,
  },
  bookings: {
    all: ['bookings'] as const,
  },
  sellRequests: {
    all: ['sell-requests'] as const,
    /** Filters are part of the key so switching status refetches rather than reusing. */
    page: (query?: SellRequestQuery) =>
      [
        'sell-requests',
        'page',
        query?.status?.join(',') ?? '',
        query?.search ?? '',
        query?.sort ?? '',
        query?.limit ?? 0,
        query?.offset ?? 0,
      ] as const,
    detail: (id: string) => ['sell-requests', 'detail', id] as const,
  },
  // Round 5 Phase 3 #23 — ID-only now, no email pairing.
  orderTracking: (reference: string) => ['order-tracking', reference] as const,
  orderPaymentStatus: (reference: string, intentId: string) =>
    ['order-payment-status', reference, intentId] as const,

  // ---- admin (item 7) ----
  analytics: (query: AnalyticsQuery) => ['analytics', query.from, query.to] as const,
  // Under 'analytics' so a sale, return or repair payment refreshes it with the Overview.
  soldItems: (query: AnalyticsQuery) => ['analytics', 'sold-items', query.from, query.to] as const,
  counterSale: (id: string) => ['analytics', 'counter-sale', id] as const,
  repairDetail: (jobId: string) => ['analytics', 'repair', jobId] as const,
  jobs: {
    all: ['jobs'] as const,
    // Board filters are part of the key: two different column sets are two
    // different server queries, not one list filtered twice in the browser.
    page: (query: JobQuery) =>
      [
        'jobs',
        'page',
        query.status?.join(',') ?? '',
        query.source ?? '',
        query.search ?? '',
        query.limit ?? 0,
        query.offset ?? 0,
      ] as const,
    detail: (id: string) => ['jobs', 'detail', id] as const,
    parts: (id: string) => ['jobs', 'parts', id] as const,
    outstanding: (id: string) => ['jobs', 'outstanding', id] as const,
  },
  adminProducts: { all: ['admin-products'] as const },
  inventorySummary: { all: ['inventory-summary'] as const },
  lowStockProducts: { all: ['low-stock-products'] as const },
  productVariants: (productId: string) => ['product-variants', productId] as const,
  adminCategories: { all: ['admin-categories'] as const },
  promotions: { all: ['promotions'] as const },
  promotionGroups: { all: ['promotion-groups'] as const },
  // staffId/tender included — without them, two different filter
  // combinations for the same date range would collide on one cache entry
  // and silently serve each other's results (FEATURE-13).
  transactions: (query: TransactionsQuery) =>
    ['transactions', query.from, query.to, query.staffId ?? null, query.tender ?? null] as const,
  cashEntries: ['cash-entries'] as const,
  dayCloses: ['day-closes'] as const,
  shopDay: ['shop-day'] as const,
  refunds: ['refunds'] as const,
  tradeInPayouts: ['trade-in-payouts'] as const,
  tradeInPayoutPage: (query?: TradeInPayoutQuery) =>
    [
      'trade-in-payout-page',
      query?.restocked ?? 'all',
      query?.sellRequestId ?? '',
      query?.search ?? '',
      query?.limit ?? 0,
      query?.offset ?? 0,
    ] as const,
  staff: ['staff'] as const,
  labelTemplates: ['label-templates'] as const,
  adminReviews: ['admin-reviews'] as const,
  productReviews: (productId: string) => ['product-reviews', productId] as const,
  reviewEligibility: (productId: string) => ['review-eligibility', productId] as const,
  adminProductReviews: (status?: 'pending' | 'approved') =>
    ['admin-product-reviews', status ?? 'all'] as const,
  adminRepairSubTypes: ['admin-repair-sub-types'] as const,
  devicePrices: (deviceId: string) => ['admin-device-prices', deviceId] as const,
  priceProducts: (query: string) => ['admin-price-products', query] as const,
  repairPriceLinks: (productId: string) => ['admin-repair-price-links', productId] as const,
  adminDevices: ['admin-devices'] as const,
  shops: ['shops'] as const,
  adminShops: ['admin-shops'] as const,
  adminRepairTypes: ['admin-repair-types'] as const,
  adminDelivery: ['admin-delivery'] as const,
  printAgents: ['print-agents'] as const,
  printerNames: ['printer-names'] as const,
  /** GET /print/status — the Print button's 'is the till PC listening?' check. */
  printStatus: ['print-status'] as const,
  /** Keyed on the filter: the attention list and the full list are separate caches. */
  printQueue: (attention: boolean) => ['print-queue', attention] as const,
  settings: ['settings'] as const,
  shopDetails: ['shop-details'] as const,

  // ---- POS + auth (items 8–9) ----
  todaySummary: ['today-summary'] as const,
  /** Change request item 10 — misc lines with no cost price yet. */
  pendingCostLines: ['pos', 'pending-cost-lines'] as const,
  /** Item 4 — accounts offered on the till lock screen. */
  switchableStaff: ['staff', 'switchable'] as const,
  todayReport: ['today-report'] as const,
  session: ['session'] as const,
  customerAddress: ['customer-address'] as const,
  favouriteProductIds: (folderId: string | null = null) =>
    ['favourite-product-ids', folderId ?? 'all'] as const,
  /** Every pin list, whichever place it is for (the prefix of the key above). */
  favouriteProductIdsAll: ['favourite-product-ids'] as const,
  posCategories: ['pos-categories'] as const,
  scheduledPettyCash: ['scheduled-petty-cash'] as const,
  myOrders: ['my-orders'] as const,
  myBookings: ['my-bookings'] as const,
  addressBook: ['address-book'] as const,
} as const;
