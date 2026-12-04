import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecordOrNull } from '@sim/utils/object'
import type {
  WaltrackPricePoint,
  WaltrackProduct,
  WaltrackTrackedProduct,
} from '@/tools/waltrack/types'

/** Reads a `WaltrackPricePoint` from an untyped Waltrack API payload. */
export function mapWaltrackPricePoint(value: unknown): WaltrackPricePoint | null {
  const record = toRecordOrNull(value)
  if (!record) return null
  return {
    price: toNumberOrNull(record.price),
    inStock: toBooleanOrNull(record.in_stock),
    seller: toStringOrNull(record.seller),
    checkedAt: toStringOrNull(record.checked_at),
  }
}

/** Reads the tracked product fields of an untyped Waltrack API payload; missing fields read as null. */
export function mapWaltrackProduct(value: unknown): WaltrackProduct {
  const record = toRecordOrNull(value) ?? {}
  return {
    productId: toStringOrNull(record.product_id),
    itemId: toStringOrNull(record.item_id),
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

/** Reads a `WaltrackTrackedProduct` from an untyped Waltrack API list item. */
export function mapWaltrackTrackedProduct(value: unknown): WaltrackTrackedProduct | null {
  const record = toRecordOrNull(value)
  if (!record) return null
  return {
    ...mapWaltrackProduct(record),
    trend: toArray(record.trend)
      .map(toNumberOrNull)
      .filter((item): item is number => item !== null),
  }
}
