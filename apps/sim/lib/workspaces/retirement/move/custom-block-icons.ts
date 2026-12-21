import { db } from '@sim/db'
import { customBlock } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { generateShortId } from '@sim/utils/id'
import { and, eq, inArray, isNotNull } from 'drizzle-orm'
import type { DbTransaction } from '@/lib/db/types'
import { getServeStoragePrefix } from '@/lib/uploads/config'
import { buildStorageKeySegment } from '@/lib/uploads/core/storage-key'
import { deleteFile, downloadFile, uploadFile } from '@/lib/uploads/core/storage-service'
import {
  getFileMetadataByKey,
  getFileMetadataByKeys,
  insertImmutableFileMetadata,
} from '@/lib/uploads/server/metadata'
import { storageKeyOfStoredValue } from '@/lib/uploads/utils/file'
import type { MoveScope } from '@/lib/workspaces/retirement/move/scope'

const logger = createLogger('MovedCustomBlockIcons')

const ICON_CONTEXT = 'workspace-logos'

/** Largest icon the move copies; an upload is far smaller. */
const MAX_ICON_BYTES = 10 * 1024 * 1024

/** The bytes of an icon copied into the target, not yet recorded as one of its files. */
interface CopiedIcon {
  url: string
  key: string
  originalName: string
  contentType: string
  size: number
}

/** A custom block's icon as the move found it, and its copy in the target workspace. */
export interface MovedCustomBlockIcon {
  customBlockId: string
  from: string
  /** Null when the icon could not be read; the block then shows the default icon. */
  copy: CopiedIcon | null
}

/**
 * Copies the icons of custom blocks published from the workflows into the target workspace, ahead
 * of the transaction, which must not wait on object storage. An uploaded icon is stored under the
 * workspace it was uploaded in and deleted with it, so one kept in the source would vanish with the
 * retired workspace. Icons stored elsewhere (a link, another workspace) are left as they are; one
 * that cannot be read is dropped, and the block shows the default icon.
 *
 * Only the bytes are written here. The file row that makes them the target's is written in the
 * move's transaction ({@link repointCustomBlockIcons}); a move that does not commit deletes them
 * with {@link discardUnrecordedIconCopies}.
 */
export async function copyCustomBlockIcons(input: {
  sourceWorkspaceId: string
  targetWorkspaceId: string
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
      copy: await copyIcon(key, input).catch((error: unknown) => {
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
  { targetWorkspaceId }: { targetWorkspaceId: string }
): Promise<CopiedIcon | null> {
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
    persistMetadata: false,
  })
  return {
    url: `/api/files/serve/${getServeStoragePrefix()}/${encodeURIComponent(copied.key)}?context=${ICON_CONTEXT}`,
    key: copied.key,
    originalName: source.originalName,
    contentType: source.contentType,
    size: bytes.length,
  }
}

/**
 * Deletes the copies no file row names, for a move that was refused or failed: each attempt copies
 * under a new key, so they would pile up in the target's storage for as long as it lives. A copy a
 * row names is kept, in case the move committed after all. Best effort: a copy that cannot be
 * deleted is logged and left to the target's storage sweep once the workspace is erased.
 */
export async function discardUnrecordedIconCopies(
  icons: readonly MovedCustomBlockIcon[]
): Promise<void> {
  const keys = icons.flatMap((icon) => (icon.copy ? [icon.copy.key] : []))
  if (keys.length === 0) return
  const recorded = new Set(
    (await getFileMetadataByKeys(keys, ICON_CONTEXT, db, { includeDeleted: true })).map(
      (row) => row.key
    )
  )
  for (const key of keys) {
    if (recorded.has(key)) continue
    await deleteFile({ key, context: ICON_CONTEXT }).catch((error: unknown) => {
      logger.warn('Could not delete the icon copy of a move that did not happen', {
        key,
        error: toError(error).message,
      })
    })
  }
}

/**
 * Points each block at its copied icon and records the copy as a file of the target workspace,
 * owned by its billing owner, unless the block's icon changed since it was read.
 */
export async function repointCustomBlockIcons(
  tx: DbTransaction,
  { targetWorkspaceId, ownerId }: Pick<MoveScope, 'targetWorkspaceId' | 'ownerId'>,
  icons: readonly MovedCustomBlockIcon[]
): Promise<void> {
  for (const icon of icons) {
    const repointed = await tx
      .update(customBlock)
      .set({ iconUrl: icon.copy?.url ?? null, updatedAt: new Date() })
      .where(and(eq(customBlock.id, icon.customBlockId), eq(customBlock.iconUrl, icon.from)))
      .returning({ id: customBlock.id })
    if (repointed.length === 0 || !icon.copy) continue
    await insertImmutableFileMetadata(
      {
        key: icon.copy.key,
        userId: ownerId,
        workspaceId: targetWorkspaceId,
        context: ICON_CONTEXT,
        originalName: icon.copy.originalName,
        contentType: icon.copy.contentType,
        size: icon.copy.size,
      },
      tx
    )
  }
}
