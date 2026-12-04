import type { OutputProperty, ToolResponse } from '@/tools/types'

/** SearchResult read from a Waltrack API response. */
export interface WaltrackSearchResult {
  itemId: string | null
  title: string | null
  image: string | null
  price: number | null
  currency: string | null
  rating: number | null
  reviewsCount: number | null
}

/** PricePoint read from a Waltrack API response. */
export interface WaltrackPricePoint {
  price: number | null
  inStock: boolean | null
  seller: string | null
  checkedAt: string | null
}

/** Tracked product read from a Waltrack API response. */
export interface WaltrackProduct {
  productId: string | null
  itemId: string | null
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
export interface WaltrackTrackedProduct extends WaltrackProduct {
  trend: number[]
}

export const WALTRACK_SEARCH_RESULT_OUTPUT_PROPERTIES = {
  itemId: {
    type: 'string',
    description:
      'Walmart item ID (the number at the end of a walmart.com/ip/ link), to track or read its history',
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

export const WALTRACK_PRICE_POINT_OUTPUT_PROPERTIES = {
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
    description: 'When Walmart was read',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

export const WALTRACK_PRODUCT_OUTPUT_PROPERTIES = {
  productId: {
    type: 'string',
    description: 'Id of this watchlist entry',
    optional: true,
  },
  itemId: {
    type: 'string',
    description: 'Walmart item ID (the number at the end of a walmart.com/ip/ link)',
    optional: true,
  },
  marketplace: {
    type: 'string',
    description: 'Walmart store',
    optional: true,
  },
  url: {
    type: 'string',
    description: 'Product page on Walmart',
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
    description: 'Brand shown by Walmart',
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
    description: "Walmart's availability text",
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

export const WALTRACK_TRACKED_PRODUCT_OUTPUT_PROPERTIES = {
  ...WALTRACK_PRODUCT_OUTPUT_PROPERTIES,
  trend: {
    type: 'array',
    description: 'Up to 30 prices of the last 30 days, oldest first',
    optional: true,
    items: { type: 'number' },
  },
} as const satisfies Record<string, OutputProperty>

export interface WaltrackSearchProductsParams {
  apiKey: string
  query: string
}

export interface WaltrackSearchProductsResponse extends ToolResponse {
  output: {
    results: WaltrackSearchResult[]
  }
}

export interface WaltrackGetPriceHistoryParams {
  apiKey: string
  itemId: string
  days?: number
}

export interface WaltrackGetPriceHistoryResponse extends ToolResponse {
  output: {
    itemId: string | null
    marketplace: string | null
    currency: string | null
    lowestPrice: number | null
    highestPrice: number | null
    averagePrice: number | null
    historyDays: number | null
    historyLimited: boolean | null
    history: WaltrackPricePoint[]
  }
}

export interface WaltrackTrackProductParams {
  apiKey: string
  product: string
  targetPrice?: number
  intervalMinutes?: number
  wait?: boolean
}

export interface WaltrackTrackProductResponse extends ToolResponse {
  output: WaltrackProduct
}

export interface WaltrackListProductsParams {
  apiKey: string
  filter?: string
  itemId?: string
  page?: number
  limit?: number
}

export interface WaltrackListProductsResponse extends ToolResponse {
  output: {
    products: WaltrackTrackedProduct[]
    total: number | null
    page: number | null
  }
}

export interface WaltrackGetProductParams {
  apiKey: string
  productId: string
  days?: number
}

export interface WaltrackGetProductResponse extends ToolResponse {
  output: WaltrackProduct & {
    historyDays: number | null
    historyLimited: boolean | null
    history: WaltrackPricePoint[]
  }
}

export interface WaltrackUpdateProductParams {
  apiKey: string
  productId: string
  targetPrice?: number
  intervalMinutes?: number
  alertOnDrop?: boolean
  paused?: boolean
}

export interface WaltrackUpdateProductResponse extends ToolResponse {
  output: WaltrackProduct
}

export interface WaltrackCheckProductParams {
  apiKey: string
  productId: string
  wait?: boolean
}

export interface WaltrackCheckProductResponse extends ToolResponse {
  output: WaltrackProduct
}

export interface WaltrackUntrackProductParams {
  apiKey: string
  productId: string
}

export interface WaltrackUntrackProductResponse extends ToolResponse {
  output: {
    deleted: boolean | null
    productId: string | null
  }
}
