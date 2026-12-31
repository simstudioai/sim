import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { recordContentUse } from '@/lib/content-use/record'
import { type ContentView, mustClassifyContent } from '@/lib/core/application'
import {
  type ClassifiableFile,
  requireAdmittedWorkspaceFile,
} from '@/lib/workspace-files/application/admit-file-content'
import {
  assertFileReadReceiptCurrent,
  type FileReadReceipt,
  recheckFileReadReceipt,
} from '@/lib/workspace-files/read-receipt'

/**
 * Recheck current application authority and byte identities before publishing; dispose rejected
 * streams. Only a classified principal gets the delivered files' current provenance back: no other
 * caller's admission reads it. `admit` names the delivered file whose final content admission runs
 * here against that provenance, so a caller cannot publish bytes without it; it is `null` only for a
 * delivery whose content was admitted before its bytes were read and that has no final admission.
 *
 * Only a delivery that passes every check is recorded as a use, and it counts every file the
 * receipt names: the file itself and every file its rendered bytes used, embedded images and data
 * files read to compute it included.
 */
export async function finishFileDelivery(input: {
  principal: Principal
  authorize(): Promise<void>
  receipt: FileReadReceipt
  stream?: ReadableStream<Uint8Array>
  admit: { workspaceId: string; file: ClassifiableFile; view: ContentView } | null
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
    if (input.admit)
      await requireAdmittedWorkspaceFile(
        input.principal,
        input.admit.workspaceId,
        input.admit.file,
        input.admit.view,
        provenance
      )
    recordContentUse({ fileIds: input.receipt.files.map((file) => file.id) })
    return provenance
  } catch (error) {
    await input.stream?.cancel(error).catch(() => undefined)
    throw error
  }
}
