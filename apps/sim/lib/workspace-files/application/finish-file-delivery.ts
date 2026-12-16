import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { recordContentUse } from '@/lib/content-use/record'
import { mustClassifyContent } from '@/lib/core/application'
import {
  assertFileReadReceiptCurrent,
  type FileReadReceipt,
  recheckFileReadReceipt,
} from '@/lib/workspace-files/read-receipt'

/**
 * Recheck current application authority and byte identities before publishing; dispose rejected
 * streams. Only a classified principal gets the delivered files' current provenance back: no other
 * caller's admission reads it. Every file the receipt names is then recorded as used.
 */
export async function finishFileDelivery(input: {
  principal: Principal
  authorize(): Promise<void>
  receipt: FileReadReceipt
  stream?: ReadableStream<Uint8Array>
}) {
  try {
    const classified = mustClassifyContent(input.principal)
    await input.authorize()
    const provenance = await db.transaction(
      async (tx) => {
        if (classified) return recheckFileReadReceipt(tx, input.receipt)
        await assertFileReadReceiptCurrent(tx, input.receipt)
        return undefined
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' }
    )
    // Every file the delivered bytes carry, embedded images included, is shown to the reader.
    recordContentUse({ fileIds: input.receipt.files.map((file) => file.id) })
    return provenance
  } catch (error) {
    await input.stream?.cancel(error).catch(() => undefined)
    throw error
  }
}
