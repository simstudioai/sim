import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecordOrNull } from '@sim/utils/object'
import type {
  ZalTrackPricePoint,
  ZalTrackProduct,
  ZalTrackTrackedProduct,
} from '@/tools/zaltrack/types'

/** Reads a `ZalTrackPricePoint` from an untyped ZalTrack API payload. */
export function mapZalTrackPricePoint(value: unknown): ZalTrackPricePoint | null {
  const record = toRecordOrNull(value)
  if (!record) return null
  return {
    price: toNumberOrNull(record.price),
    inStock: toBooleanOrNull(record.in_stock),
    seller: toStringOrNull(record.seller),
    checkedAt: toStringOrNull(record.checked_at),
  }
}

/** Reads the tracked product fields of an untyped ZalTrack API payload; missing fields read as null. */
export function mapZalTrackProduct(value: unknown): ZalTrackProduct {
  const record = toRecordOrNull(value) ?? {}
  return {
    productId: toStringOrNull(record.product_id),
    articleId: toStringOrNull(record.article_id),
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

/** Reads a `ZalTrackTrackedProduct` from an untyped ZalTrack API list item. */
export function mapZalTrackTrackedProduct(value: unknown): ZalTrackTrackedProduct | null {
  const record = toRecordOrNull(value)
  if (!record) return null
  return {
    ...mapZalTrackProduct(record),
    trend: toArray(record.trend)
      .map(toNumberOrNull)
      .filter((item): item is number => item !== null),
  }
}
