import type { OutputProperty, ToolResponse } from '@/tools/types'

/** SearchResult read from a Watchlog API response. */
export interface WatchlogSearchResult {
  watchId: string | null
  title: string | null
  image: string | null
  price: number | null
  currency: string | null
}

/** PricePoint read from a Watchlog API response. */
export interface WatchlogPricePoint {
  price: number | null
  inStock: boolean | null
  seller: string | null
  checkedAt: string | null
}

/** Tracked product read from a Watchlog API response. */
export interface WatchlogProduct {
  productId: string | null
  watchId: string | null
  marketplace: string | null
  url: string | null
  title: string | null
  image: string | null
  brand: string | null
  currency: string | null
  price: number | null
  firstPrice: number | null
  lowestPrice: number | null
  highestPrice: number | null
  inStock: boolean | null
  stock: string | null
  seller: string | null
  targetPrice: number | null
  alertOnDrop: boolean | null
  alertsPaused: boolean | null
  intervalMinutes: number | null
  status: string | null
  pauseReason: string | null
  lastError: string | null
  checking: boolean | null
  lastCheckedAt: string | null
  nextCheckAt: string | null
  createdAt: string | null
}

/** Tracked product as a list returns it, with its recent prices. */
export interface WatchlogTrackedProduct extends WatchlogProduct {
  trend: number[]
}

export const WATCHLOG_SEARCH_RESULT_OUTPUT_PROPERTIES = {
  watchId: {
    type: 'string',
    description:
      "watch reference number (126610LN), optionally narrowed to a condition and sellers' region (126610LN:used:europe), or listing id (id49860660), to track or read its history",
    optional: true,
  },
  title: {
    type: 'string',
    description: 'Model or listing name',
    optional: true,
  },
  image: {
    type: 'string',
    description: 'Main product image',
    optional: true,
  },
  price: {
    type: 'number',
    description:
      "A model's lowest asking price last seen across the whole market, or the listing's asking price",
    optional: true,
  },
  currency: {
    type: 'string',
    description: 'ISO 4217 code of the marketplace',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

export const WATCHLOG_PRICE_POINT_OUTPUT_PROPERTIES = {
  price: {
    type: 'number',
    description: 'Price read; null when there was no offer',
    optional: true,
  },
  inStock: {
    type: 'boolean',
    description: 'Whether it was in stock',
    optional: true,
  },
  seller: {
    type: 'string',
    description:
      "Country code of the seller (US, DE, UK…): of the cheapest matching listing for a model, of the listing's seller for a listing",
    optional: true,
  },
  checkedAt: {
    type: 'string',
    description: 'When the watch market was read',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

export const WATCHLOG_PRODUCT_OUTPUT_PROPERTIES = {
  productId: {
    type: 'string',
    description: 'Id of this watchlist entry',
    optional: true,
  },
  watchId: {
    type: 'string',
    description:
      "A watch model's reference number (126610LN), optionally followed by a condition (:new, :used) and where its sellers are (:europe, :north-america, :asia-pacific, :middle-east, or a country such as :de or :uk): 126610LN:used:europe",
    optional: true,
  },
  marketplace: {
    type: 'string',
    description: 'Currency: com (USD), eu (EUR), co.uk (GBP)',
    optional: true,
  },
  url: {
    type: 'string',
    description: "Link to the watch's listings (a model) or to the listing",
    optional: true,
  },
  title: {
    type: 'string',
    description: 'null until the first check',
    optional: true,
  },
  image: {
    type: 'string',
    description: 'Main product image',
    optional: true,
  },
  brand: {
    type: 'string',
    description: 'Watch brand',
    optional: true,
  },
  currency: {
    type: 'string',
    description: 'ISO code, e.g',
    optional: true,
  },
  price: {
    type: 'number',
    description:
      "Latest price: a model's lowest asking price among the listings matching its filters, or the listing's; null when none has a price",
    optional: true,
  },
  firstPrice: {
    type: 'number',
    description: 'Price at the first check',
    optional: true,
  },
  lowestPrice: {
    type: 'number',
    description: 'Lowest price seen',
    optional: true,
  },
  highestPrice: {
    type: 'number',
    description: 'Highest price seen',
    optional: true,
  },
  inStock: {
    type: 'boolean',
    description: 'null until the first check',
    optional: true,
  },
  stock: {
    type: 'string',
    description:
      'How many listings match a model ("42 listings"), or "For sale" / "Sold" for a listing',
    optional: true,
  },
  seller: {
    type: 'string',
    description:
      "Country code of the seller (US, DE, UK…): of the cheapest matching listing for a model, of the listing's seller for a listing",
    optional: true,
  },
  targetPrice: {
    type: 'number',
    description: 'Alert threshold',
    optional: true,
  },
  alertOnDrop: {
    type: 'boolean',
    description:
      'Email when the price drops or the product is back in stock (on the free plan, for the first 5 products with an alert)',
    optional: true,
  },
  alertsPaused: {
    type: 'boolean',
    description:
      "true when the product has an alert set (alert_on_drop or target_price) but no email goes: past the free plan's 5 products with an alert",
    optional: true,
  },
  intervalMinutes: {
    type: 'number',
    description: 'Minutes between two checks',
    optional: true,
  },
  status: {
    type: 'string',
    description: "Paused products aren't checked",
    optional: true,
  },
  pauseReason: {
    type: 'string',
    description:
      'Who paused it: user (you, resumed with paused: false) or team (our team: only we resume it, write to us; paused: false answers paused_by_team)',
    optional: true,
  },
  lastError: {
    type: 'string',
    description: "Why the last check didn't go through, if it didn't",
    optional: true,
  },
  checking: {
    type: 'boolean',
    description: "A check is due or running; poll until it's false",
    optional: true,
  },
  lastCheckedAt: {
    type: 'string',
    description: 'When the last check ran',
    optional: true,
  },
  nextCheckAt: {
    type: 'string',
    description: 'When the next one is due',
    optional: true,
  },
  createdAt: {
    type: 'string',
    description: 'When it was added',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

export const WATCHLOG_TRACKED_PRODUCT_OUTPUT_PROPERTIES = {
  ...WATCHLOG_PRODUCT_OUTPUT_PROPERTIES,
  trend: {
    type: 'array',
    description: 'Up to 30 prices of the last 30 days, oldest first',
    optional: true,
    items: { type: 'number' },
  },
} as const satisfies Record<string, OutputProperty>

export interface WatchlogSearchProductsParams {
  apiKey: string
  query: string
  marketplace?: string
}

export interface WatchlogSearchProductsResponse extends ToolResponse {
  output: {
    results: WatchlogSearchResult[]
  }
}

export interface WatchlogGetPriceHistoryParams {
  apiKey: string
  watchId: string
  marketplace?: string
  days?: number
}

export interface WatchlogGetPriceHistoryResponse extends ToolResponse {
  output: {
    watchId: string | null
    marketplace: string | null
    currency: string | null
    lowestPrice: number | null
    highestPrice: number | null
    averagePrice: number | null
    historyDays: number | null
    historyLimited: boolean | null
    history: WatchlogPricePoint[]
  }
}

export interface WatchlogTrackProductParams {
  apiKey: string
  product: string
  marketplace?: string
  targetPrice?: number
  intervalMinutes?: number
  wait?: boolean
}

export interface WatchlogTrackProductResponse extends ToolResponse {
  output: WatchlogProduct
}

export interface WatchlogListProductsParams {
  apiKey: string
  filter?: string
  watchId?: string
  marketplace?: string
  page?: number
  limit?: number
}

export interface WatchlogListProductsResponse extends ToolResponse {
  output: {
    products: WatchlogTrackedProduct[]
    total: number | null
    page: number | null
  }
}

export interface WatchlogGetProductParams {
  apiKey: string
  productId: string
  days?: number
}

export interface WatchlogGetProductResponse extends ToolResponse {
  output: WatchlogProduct & {
    historyDays: number | null
    historyLimited: boolean | null
    history: WatchlogPricePoint[]
  }
}

export interface WatchlogUpdateProductParams {
  apiKey: string
  productId: string
  targetPrice?: number
  intervalMinutes?: number
  alertOnDrop?: boolean
  paused?: boolean
}

export interface WatchlogUpdateProductResponse extends ToolResponse {
  output: WatchlogProduct
}

export interface WatchlogCheckProductParams {
  apiKey: string
  productId: string
  wait?: boolean
}

export interface WatchlogCheckProductResponse extends ToolResponse {
  output: WatchlogProduct
}

export interface WatchlogUntrackProductParams {
  apiKey: string
  productId: string
}

export interface WatchlogUntrackProductResponse extends ToolResponse {
  output: {
    deleted: boolean | null
    productId: string | null
  }
}
