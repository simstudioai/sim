import { db } from '@sim/db'
import { customBlock } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { generateShortId } from '@sim/utils/id'
import { and, eq, inArray, isNotNull } from 'drizzle-orm'
import type { DbTransaction } from '@/lib/db/types'
import { getServeStoragePrefix } from '@/lib/uploads/config'
import { buildStorageKeySegment } from '@/lib/uploads/core/storage-key'
import { downloadFile, uploadFile } from '@/lib/uploads/core/storage-service'
import { getFileMetadataByKey } from '@/lib/uploads/server/metadata'
import { storageKeyOfStoredValue } from '@/lib/uploads/utils/file'

const logger = createLogger('MovedCustomBlockIcons')

const ICON_CONTEXT = 'workspace-logos'

/** Largest icon the move copies; an upload is far smaller. */
const MAX_ICON_BYTES = 10 * 1024 * 1024

/** A custom block's icon as the move found it, and where it points once the move commits. */
export interface MovedCustomBlockIcon {
  customBlockId: string
  from: string
  /** The copy in the target workspace, or null when the icon could not be read. */
  to: string | null
}

/**
 * Copies the icons of custom blocks published from the workflows into the target workspace, ahead
 * of the transaction, which must not wait on object storage. An uploaded icon is stored under the
 * workspace it was uploaded in and deleted with it, so one kept in the source would vanish with the
 * retired workspace. Icons stored elsewhere (a link, another workspace) are left as they are; one
 * that cannot be read is dropped, and the block shows the default icon. A copy whose move then
 * fails stays unused in the target's storage.
 */
export async function copyCustomBlockIcons(input: {
  sourceWorkspaceId: string
  targetWorkspaceId: string
  ownerId: string
  workflowIds: readonly string[]
}): Promise<MovedCustomBlockIcon[]> {
  if (input.workflowIds.length === 0) return []
  const blocks = await db
    .select({ id: customBlock.id, iconUrl: customBlock.iconUrl })
    .from(customBlock)
    .where(
      and(inArray(customBlock.workflowId, [...input.workflowIds]), isNotNull(customBlock.iconUrl))
    )
  const sourcePrefix = `${ICON_CONTEXT}/${input.sourceWorkspaceId}/`
  const icons: MovedCustomBlockIcon[] = []
  for (const block of blocks) {
    if (!block.iconUrl) continue
    const key = storageKeyOfStoredValue(block.iconUrl)
    if (!key?.startsWith(sourcePrefix)) continue
    icons.push({
      customBlockId: block.id,
      from: block.iconUrl,
      to: await copyIcon(key, input).catch((error: unknown) => {
        logger.warn('Could not copy a moved custom block icon; it falls back to the default', {
          customBlockId: block.id,
          error: toError(error).message,
        })
        return null
      }),
    })
  }
  return icons
}

async function copyIcon(
  key: string,
  { targetWorkspaceId, ownerId }: { targetWorkspaceId: string; ownerId: string }
): Promise<string | null> {
  const source = await getFileMetadataByKey(key, ICON_CONTEXT)
  if (!source) return null
  const bytes = await downloadFile({ key, context: ICON_CONTEXT, maxBytes: MAX_ICON_BYTES })
  const copyKey = `${ICON_CONTEXT}/${targetWorkspaceId}/${buildStorageKeySegment(
    `${generateShortId(12)}-`,
    source.originalName
  )}`
  const copied = await uploadFile({
    file: bytes,
    fileName: copyKey,
    contentType: source.contentType,
    context: ICON_CONTEXT,
    preserveKey: true,
    customKey: copyKey,
    metadata: {
      workspaceId: targetWorkspaceId,
      userId: ownerId,
      originalName: source.originalName,
    },
  })
  return `/api/files/serve/${getServeStoragePrefix()}/${encodeURIComponent(copied.key)}?context=${ICON_CONTEXT}`
}

/** Points each block at its copied icon, unless the block's icon changed since it was read. */
export async function repointCustomBlockIcons(
  tx: DbTransaction,
  icons: readonly MovedCustomBlockIcon[]
): Promise<void> {
  for (const icon of icons) {
    await tx
      .update(customBlock)
      .set({ iconUrl: icon.to, updatedAt: new Date() })
      .where(and(eq(customBlock.id, icon.customBlockId), eq(customBlock.iconUrl, icon.from)))
  }
}
