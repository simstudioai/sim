import type { Principal } from '@sim/auth/principal'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { asOrchestrationError } from '@/lib/core/orchestration/types'
import { MATERIALIZE_CONCURRENCY } from '@/lib/core/utils/concurrency'
import type { MarkdownExportAsset } from '@/lib/uploads/server/markdown-export'
import { storedFileId } from '@/lib/uploads/utils/embedded-image-ref'
import { downloadWorkspaceFileRecord } from '@/lib/workspace-files/application/read-workspace-file-record'

/**
 * The embedded files a Markdown export of a document in `workspaceId` bundles. Each is read as a
 * download of its own, so one the caller may not download, or one from another workspace, is left
 * out and keeps its original link.
 */
export async function resolveMarkdownExportAssets(
  principal: Principal,
  workspaceId: string,
  imageIds: string[]
): Promise<MarkdownExportAsset[]> {
  const assets = await mapWithConcurrency(imageIds, MATERIALIZE_CONCURRENCY, async (imageId) => {
    try {
      const { file } = await downloadWorkspaceFileRecord.execute({
        principal,
        input: { fileId: storedFileId(imageId), assertedWorkspaceId: workspaceId },
      })
      return {
        imageId,
        key: file.key,
        context: file.storageContext ?? 'workspace',
        originalName: file.name,
        size: file.size,
      }
    } catch (error) {
      const code = asOrchestrationError(error)?.code
      if (code === 'not_found' || code === 'forbidden') return null
      throw error
    }
  })
  return assets.filter((asset) => asset !== null)
}
