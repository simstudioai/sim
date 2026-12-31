import { mapLargeArrayManifest } from '@/lib/execution/payloads/large-array-manifest'
import {
  collectLargeExecutionValues,
  replaceLargeExecutionValues,
} from '@/lib/execution/payloads/large-execution-value'
import { isLargeValueRef, type LargeValueRef } from '@/lib/execution/payloads/large-value-ref'
import { MAX_DURABLE_LARGE_VALUE_BYTES } from '@/lib/execution/payloads/limits'
import { unavailableLargeValueError } from '@/lib/execution/payloads/materialization.server'
import {
  type LargeValueStoreContext,
  materializeLargeValueRef,
  storeLargeValue,
} from '@/lib/execution/payloads/store'

interface CopyLargeValuesScopes {
  /** The run that may read the values now. */
  from: LargeValueStoreContext
  /** The run that owns the copies. */
  to: LargeValueStoreContext
}

/**
 * Hands `value` from one run to another by storing each large value in it again as the receiving
 * run's own. A run in another workspace may never read the originals, so passing their references
 * across would leave it holding a value it is refused. Copies one stored value at a time, an array
 * chunk by chunk.
 */
export async function copyLargeValues<T>(value: T, scopes: CopyLargeValuesScopes): Promise<T> {
  const copies = new Map<object, unknown>()
  for (const found of collectLargeExecutionValues(value)) {
    copies.set(
      found,
      isLargeValueRef(found)
        ? await copyRef(found, scopes)
        : await mapLargeArrayManifest(found, (items) => copyLargeValues(items, scopes), {
            read: readContext(scopes.from),
            write: scopes.to,
          })
    )
  }
  return copies.size > 0 ? (replaceLargeExecutionValues(value, copies) as T) : value
}

function readContext(from: LargeValueStoreContext): LargeValueStoreContext {
  return { ...from, trackReference: false, maxBytes: MAX_DURABLE_LARGE_VALUE_BYTES }
}

async function copyRef(ref: LargeValueRef, scopes: CopyLargeValuesScopes): Promise<LargeValueRef> {
  const stored = await materializeLargeValueRef(ref, readContext(scopes.from))
  if (stored === undefined) throw unavailableLargeValueError(ref)
  const copy = await copyLargeValues(stored, scopes)
  const json = JSON.stringify(copy)
  return storeLargeValue(copy, json, Buffer.byteLength(json, 'utf8'), {
    ...scopes.to,
    requireDurable: true,
  })
}
