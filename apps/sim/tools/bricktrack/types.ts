import type { OutputProperty, ToolResponse } from '@/tools/types'

/** SearchResult read from a BrickTrack API response. */
export interface BrickTrackSearchResult {
  setNumber: string | null
  title: string | null
  image: string | null
  currency: string | null
  rating: number | null
  reviewsCount: number | null
}

/** PricePoint read from a BrickTrack API response. */
export interface BrickTrackPricePoint {
  price: number | null
  inStock: boolean | null
  seller: string | null
  checkedAt: string | null
}

/** Tracked product read from a BrickTrack API response. */
export interface BrickTrackProduct {
  productId: string | null
  setNumber: string | null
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
  foundOn: string[]
  checking: boolean | null
  lastCheckedAt: string | null
  nextCheckAt: string | null
  createdAt: string | null
}

/** Tracked product as a list returns it, with its recent prices. */
export interface BrickTrackTrackedProduct extends BrickTrackProduct {
  trend: number[]
}

export const BRICKTRACK_SEARCH_RESULT_OUTPUT_PROPERTIES = {
  setNumber: {
    type: 'string',
    description: 'LEGO set number (4 to 7 digits, like 75192), to track or read its history',
    optional: true,
  },
  title: {
    type: 'string',
    description: 'Product title',
    optional: true,
  },
  image: {
    type: 'string',
    description: 'Main product image',
    optional: true,
  },
  currency: {
    type: 'string',
    description: 'ISO 4217 code of the marketplace',
    optional: true,
  },
  rating: {
    type: 'number',
    description: 'Average rating out of 5',
    optional: true,
  },
  reviewsCount: {
    type: 'number',
    description: 'Number of reviews',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

export const BRICKTRACK_PRICE_POINT_OUTPUT_PROPERTIES = {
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
    description: 'Seller of the offer shown (Buy Box)',
    optional: true,
  },
  checkedAt: {
    type: 'string',
    description: 'When LEGO was read',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

export const BRICKTRACK_PRODUCT_OUTPUT_PROPERTIES = {
  productId: {
    type: 'string',
    description: 'Id of this watchlist entry',
    optional: true,
  },
  setNumber: {
    type: 'string',
    description: "LEGO's set number (4 to 7 digits, printed on the box and in the set's name)",
    optional: true,
  },
  marketplace: {
    type: 'string',
    description: 'LEGO store',
    optional: true,
  },
  url: {
    type: 'string',
    description: 'Product page on LEGO',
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
    description: 'Brand shown by LEGO',
    optional: true,
  },
  currency: {
    type: 'string',
    description: 'ISO code, e.g',
    optional: true,
  },
  price: {
    type: 'number',
    description: 'Latest price; null when there is no offer',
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
    description: "LEGO's availability text",
    optional: true,
  },
  seller: {
    type: 'string',
    description: 'Seller of the offer shown (Buy Box)',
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
  foundOn: {
    type: 'array',
    description: 'Marketplaces where the set number exists, when it was not found',
    optional: true,
    items: { type: 'string' },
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

export const BRICKTRACK_TRACKED_PRODUCT_OUTPUT_PROPERTIES = {
  ...BRICKTRACK_PRODUCT_OUTPUT_PROPERTIES,
  trend: {
    type: 'array',
    description: 'Up to 30 prices of the last 30 days, oldest first',
    optional: true,
    items: { type: 'number' },
  },
} as const satisfies Record<string, OutputProperty>

export interface BrickTrackSearchProductsParams {
  apiKey: string
  query: string
  marketplace?: string
}

export interface BrickTrackSearchProductsResponse extends ToolResponse {
  output: {
    results: BrickTrackSearchResult[]
  }
}

export interface BrickTrackGetPriceHistoryParams {
  apiKey: string
  setNumber: string
  marketplace?: string
  days?: number
}

export interface BrickTrackGetPriceHistoryResponse extends ToolResponse {
  output: {
    setNumber: string | null
    marketplace: string | null
    currency: string | null
    lowestPrice: number | null
    highestPrice: number | null
    averagePrice: number | null
    historyDays: number | null
    historyLimited: boolean | null
    history: BrickTrackPricePoint[]
  }
}

export interface BrickTrackTrackProductParams {
  apiKey: string
  product: string
  marketplace?: string
  targetPrice?: number
  intervalMinutes?: number
  wait?: boolean
}

export interface BrickTrackTrackProductResponse extends ToolResponse {
  output: BrickTrackProduct
}

export interface BrickTrackListProductsParams {
  apiKey: string
  filter?: string
  setNumber?: string
  marketplace?: string
  page?: number
  limit?: number
}

export interface BrickTrackListProductsResponse extends ToolResponse {
  output: {
    products: BrickTrackTrackedProduct[]
    total: number | null
    page: number | null
  }
}

export interface BrickTrackGetProductParams {
  apiKey: string
  productId: string
  days?: number
}

export interface BrickTrackGetProductResponse extends ToolResponse {
  output: BrickTrackProduct & {
    historyDays: number | null
    historyLimited: boolean | null
    history: BrickTrackPricePoint[]
  }
}

export interface BrickTrackUpdateProductParams {
  apiKey: string
  productId: string
  targetPrice?: number
  intervalMinutes?: number
  alertOnDrop?: boolean
  paused?: boolean
}

export interface BrickTrackUpdateProductResponse extends ToolResponse {
  output: BrickTrackProduct
}

export interface BrickTrackCheckProductParams {
  apiKey: string
  productId: string
  wait?: boolean
}

export interface BrickTrackCheckProductResponse extends ToolResponse {
  output: BrickTrackProduct
}

export interface BrickTrackUntrackProductParams {
  apiKey: string
  productId: string
}

export interface BrickTrackUntrackProductResponse extends ToolResponse {
  output: {
    deleted: boolean | null
    productId: string | null
  }
}
