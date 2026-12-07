import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecordOrNull } from '@sim/utils/object'
import type {
  PriceBellPricePoint,
  PriceBellProduct,
  PriceBellTrackedProduct,
} from '@/tools/pricebell/types'

/** Reads a `PriceBellPricePoint` from an untyped PriceBell API payload. */
export function mapPriceBellPricePoint(value: unknown): PriceBellPricePoint | null {
  const record = toRecordOrNull(value)
  if (!record) return null
  return {
    price: toNumberOrNull(record.price),
    inStock: toBooleanOrNull(record.in_stock),
    seller: toStringOrNull(record.seller),
    checkedAt: toStringOrNull(record.checked_at),
  }
}

/** Reads the tracked product fields of an untyped PriceBell API payload; missing fields read as null. */
export function mapPriceBellProduct(value: unknown): PriceBellProduct {
  const record = toRecordOrNull(value) ?? {}
  return {
    productId: toStringOrNull(record.product_id),
    googleProductId: toStringOrNull(record.google_product_id),
    marketplace: toStringOrNull(record.marketplace),
    url: toStringOrNull(record.url),
    title: toStringOrNull(record.title),
    image: toStringOrNull(record.image),
    brand: toStringOrNull(record.brand),
    currency: toStringOrNull(record.currency),
    price: toNumberOrNull(record.price),
    firstPrice: toNumberOrNull(record.first_price),
    lowestPrice: toNumberOrNull(record.lowest_price),
    highestPrice: toNumberOrNull(record.highest_price),
    inStock: toBooleanOrNull(record.in_stock),
    stock: toStringOrNull(record.stock),
    seller: toStringOrNull(record.seller),
    targetPrice: toNumberOrNull(record.target_price),
    alertOnDrop: toBooleanOrNull(record.alert_on_drop),
    alertsPaused: toBooleanOrNull(record.alerts_paused),
    intervalMinutes: toNumberOrNull(record.interval_minutes),
    status: toStringOrNull(record.status),
    pauseReason: toStringOrNull(record.pause_reason),
    lastError: toStringOrNull(record.last_error),
    checking: toBooleanOrNull(record.checking),
    lastCheckedAt: toStringOrNull(record.last_checked_at),
    nextCheckAt: toStringOrNull(record.next_check_at),
    createdAt: toStringOrNull(record.created_at),
  }
}

/** Reads a `PriceBellTrackedProduct` from an untyped PriceBell API list item. */
export function mapPriceBellTrackedProduct(value: unknown): PriceBellTrackedProduct | null {
  const record = toRecordOrNull(value)
  if (!record) return null
  return {
    ...mapPriceBellProduct(record),
    trend: toArray(record.trend)
      .map(toNumberOrNull)
      .filter((item): item is number => item !== null),
  }
}
