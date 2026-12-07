import type { OutputProperty, ToolResponse } from '@/tools/types'

/** SearchResult read from a PriceBell API response. */
export interface PriceBellSearchResult {
  googleProductId: string | null
  title: string | null
  image: string | null
  price: number | null
  currency: string | null
  rating: number | null
  reviewsCount: number | null
}

/** PricePoint read from a PriceBell API response. */
export interface PriceBellPricePoint {
  price: number | null
  inStock: boolean | null
  seller: string | null
  checkedAt: string | null
}

/** Tracked product read from a PriceBell API response. */
export interface PriceBellProduct {
  productId: string | null
  googleProductId: string | null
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
export interface PriceBellTrackedProduct extends PriceBellProduct {
  trend: number[]
}

export const PRICEBELL_SEARCH_RESULT_OUTPUT_PROPERTIES = {
  googleProductId: {
    type: 'string',
    description:
      'Google Shopping product ID (the number after catalogid: in a Google Shopping link), to track or read its history',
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
  price: {
    type: 'number',
    description: 'Price shown in the results',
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

export const PRICEBELL_PRICE_POINT_OUTPUT_PROPERTIES = {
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
    description: 'When Google Shopping was read',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

export const PRICEBELL_PRODUCT_OUTPUT_PROPERTIES = {
  productId: {
    type: 'string',
    description: 'Id of this watchlist entry',
    optional: true,
  },
  googleProductId: {
    type: 'string',
    description:
      'Google Shopping product ID (the number after catalogid: in a Google Shopping link)',
    optional: true,
  },
  marketplace: {
    type: 'string',
    description: 'Google Shopping country',
    optional: true,
  },
  url: {
    type: 'string',
    description: 'Product page on Google Shopping',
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
    description: 'Brand shown by Google Shopping',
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
    description: "Google Shopping's availability text",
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
      'Email when the price drops or the product is offered again (on the free plan, for the first 5 products with an alert)',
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

export const PRICEBELL_TRACKED_PRODUCT_OUTPUT_PROPERTIES = {
  ...PRICEBELL_PRODUCT_OUTPUT_PROPERTIES,
  trend: {
    type: 'array',
    description: 'Up to 30 prices of the last 30 days, oldest first',
    optional: true,
    items: { type: 'number' },
  },
} as const satisfies Record<string, OutputProperty>

export interface PriceBellSearchProductsParams {
  apiKey: string
  query: string
  marketplace?: string
}

export interface PriceBellSearchProductsResponse extends ToolResponse {
  output: {
    results: PriceBellSearchResult[]
  }
}

export interface PriceBellGetPriceHistoryParams {
  apiKey: string
  googleProductId: string
  marketplace?: string
  days?: number
}

export interface PriceBellGetPriceHistoryResponse extends ToolResponse {
  output: {
    googleProductId: string | null
    marketplace: string | null
    currency: string | null
    lowestPrice: number | null
    highestPrice: number | null
    averagePrice: number | null
    historyDays: number | null
    historyLimited: boolean | null
    history: PriceBellPricePoint[]
  }
}

export interface PriceBellTrackProductParams {
  apiKey: string
  product: string
  marketplace?: string
  targetPrice?: number
  intervalMinutes?: number
  wait?: boolean
}

export interface PriceBellTrackProductResponse extends ToolResponse {
  output: PriceBellProduct
}

export interface PriceBellListProductsParams {
  apiKey: string
  filter?: string
  googleProductId?: string
  marketplace?: string
  page?: number
  limit?: number
}

export interface PriceBellListProductsResponse extends ToolResponse {
  output: {
    products: PriceBellTrackedProduct[]
    total: number | null
    page: number | null
  }
}

export interface PriceBellGetProductParams {
  apiKey: string
  productId: string
  days?: number
}

export interface PriceBellGetProductResponse extends ToolResponse {
  output: PriceBellProduct & {
    historyDays: number | null
    historyLimited: boolean | null
    history: PriceBellPricePoint[]
  }
}

export interface PriceBellUpdateProductParams {
  apiKey: string
  productId: string
  targetPrice?: number
  intervalMinutes?: number
  alertOnDrop?: boolean
  paused?: boolean
}

export interface PriceBellUpdateProductResponse extends ToolResponse {
  output: PriceBellProduct
}

export interface PriceBellCheckProductParams {
  apiKey: string
  productId: string
  wait?: boolean
}

export interface PriceBellCheckProductResponse extends ToolResponse {
  output: PriceBellProduct
}

export interface PriceBellUntrackProductParams {
  apiKey: string
  productId: string
}

export interface PriceBellUntrackProductResponse extends ToolResponse {
  output: {
    deleted: boolean | null
    productId: string | null
  }
}
