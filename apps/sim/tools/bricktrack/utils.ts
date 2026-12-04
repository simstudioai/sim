import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecordOrNull } from '@sim/utils/object'
import type {
  BrickTrackPricePoint,
  BrickTrackProduct,
  BrickTrackTrackedProduct,
} from '@/tools/bricktrack/types'

/** Reads a `BrickTrackPricePoint` from an untyped BrickTrack API payload. */
export function mapBrickTrackPricePoint(value: unknown): BrickTrackPricePoint | null {
  const record = toRecordOrNull(value)
  if (!record) return null
  return {
    price: toNumberOrNull(record.price),
    inStock: toBooleanOrNull(record.in_stock),
    seller: toStringOrNull(record.seller),
    checkedAt: toStringOrNull(record.checked_at),
  }
}

/** Reads the tracked product fields of an untyped BrickTrack API payload; missing fields read as null. */
export function mapBrickTrackProduct(value: unknown): BrickTrackProduct {
  const record = toRecordOrNull(value) ?? {}
  return {
    productId: toStringOrNull(record.product_id),
    setNumber: toStringOrNull(record.set_number),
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
    foundOn: toArray(record.found_on)
      .map(toStringOrNull)
      .filter((item): item is string => item !== null),
    checking: toBooleanOrNull(record.checking),
    lastCheckedAt: toStringOrNull(record.last_checked_at),
    nextCheckAt: toStringOrNull(record.next_check_at),
    createdAt: toStringOrNull(record.created_at),
  }
}

/** Reads a `BrickTrackTrackedProduct` from an untyped BrickTrack API list item. */
export function mapBrickTrackTrackedProduct(value: unknown): BrickTrackTrackedProduct | null {
  const record = toRecordOrNull(value)
  if (!record) return null
  return {
    ...mapBrickTrackProduct(record),
    trend: toArray(record.trend)
      .map(toNumberOrNull)
      .filter((item): item is number => item !== null),
  }
}
