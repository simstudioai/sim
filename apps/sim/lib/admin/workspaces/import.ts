import { db } from '@sim/db'
import { folder as folderTable } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage, getPostgresErrorCode } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { and, eq, isNull } from 'drizzle-orm'
import { type AdminUseCaseArgs, defineAdminUseCase } from '@/lib/admin/operation'
import { createImportedWorkflow } from '@/lib/admin/workflows/import'
import { adminWorkspaceOperations } from '@/lib/admin/workspaces/operations'
import { requireAdminWorkspace } from '@/lib/admin/workspaces/records'
import { asOrchestrationError, OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'
import { withFolderTreeLock } from '@/lib/folders/locks'
import { assertFolderCollectionHasRoom } from '@/lib/folders/queries'
import {
  extractWorkflowName,
  extractWorkflowsFromZip,
  parseWorkflowJson,
} from '@/lib/workflows/operations/import-export'

const logger = createLogger('AdminWorkspaceImport')

interface ImportedWorkflowSource {
  content: string
  name: string
  folderPath: string[]
}

/** What the adapter read from the request body: parsed JSON entries or a ZIP archive. */
export type AdminWorkspaceImportSource =
  | { kind: 'workflows'; workflows: ImportedWorkflowSource[] }
  | { kind: 'zip'; archive: ArrayBuffer }

interface AdminWorkspaceImportInput {
  workspaceId: string
  createFolders: boolean
  rootFolderName?: string
  readSource: () => Promise<AdminWorkspaceImportSource>
}

interface ImportResult {
  workflowId: string
  name: string
  success: boolean
  error?: string
}

/** The active workflow folder named `name` under `parentId`, or undefined. */
async function findImportFolder(
  executor: DbOrTx,
  workspaceId: string,
  name: string,
  parentId: string | null
): Promise<string | undefined> {
  const [existing] = await executor
    .select({ id: folderTable.id })
    .from(folderTable)
    .where(
      and(
        eq(folderTable.workspaceId, workspaceId),
        eq(folderTable.resourceType, 'workflow'),
        eq(folderTable.name, name),
        parentId ? eq(folderTable.parentId, parentId) : isNull(folderTable.parentId),
        isNull(folderTable.deletedAt)
      )
    )
    .limit(1)
  return existing?.id
}

/**
 * The id of the active workflow folder named `name` under `parentId`, created if absent (`mkdir
 * -p`). The `folder` table enforces active sibling-name uniqueness, so reusing an existing folder
 * keeps a second import of "Reports/2026" in one tree instead of failing on a unique violation.
 */
async function ensureImportFolder(
  workspaceId: string,
  userId: string,
  name: string,
  parentId: string | null
): Promise<string> {
  const existing = await findImportFolder(db, workspaceId, name, parentId)
  if (existing) return existing

  try {
    /**
     * Under the workspace's folder mutation lock the ceiling count and the insert are atomic
     * against every other folder writer; the lookup above is only a lock-free fast path.
     */
    return await withFolderTreeLock(workspaceId, 'workflow', async (tx) => {
      const concurrent = await findImportFolder(tx, workspaceId, name, parentId)
      if (concurrent) return concurrent

      await assertFolderCollectionHasRoom(workspaceId, 'workflow', tx)

      const folderId = generateId()
      await tx.insert(folderTable).values({
        id: folderId,
        resourceType: 'workflow',
        name,
        userId,
        workspaceId,
        parentId,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      return folderId
    })
  } catch (error) {
    /**
     * A writer that skips the folder lock can take this server-chosen name between the check and
     * the insert: adopt the folder that won rather than fail the import. The recovery read runs
     * on `db`, not the rolled-back transaction.
     */
    if (getPostgresErrorCode(error) !== '23505') throw error
    const concurrent = await findImportFolder(db, workspaceId, name, parentId)
    if (!concurrent) throw error
    return concurrent
  }
}

async function importSingleWorkflow(
  source: ImportedWorkflowSource,
  workspaceId: string,
  ownerId: string,
  createFolders: boolean,
  rootFolderId: string | undefined,
  folderMap: Map<string, string>
): Promise<ImportResult> {
  try {
    const { data: workflowData, errors } = parseWorkflowJson(source.content)
    if (!workflowData || errors.length > 0) {
      return {
        workflowId: '',
        name: source.name,
        success: false,
        error: `Parse error: ${errors.join(', ')}`,
      }
    }

    const workflowName = extractWorkflowName(source.content, source.name)
    let targetFolderId: string | null = rootFolderId || null

    if (createFolders && source.folderPath.length > 0) {
      let parentId = rootFolderId || null
      for (let i = 0; i < source.folderPath.length; i++) {
        const pathSegment = source.folderPath.slice(0, i + 1).join('/')
        const fullPath = rootFolderId ? `root/${pathSegment}` : pathSegment
        let folderId = folderMap.get(fullPath)
        if (!folderId) {
          folderId = await ensureImportFolder(workspaceId, ownerId, source.folderPath[i], parentId)
          folderMap.set(fullPath, folderId)
        }
        parentId = folderId
      }

      const fullFolderPath = rootFolderId
        ? `root/${source.folderPath.join('/')}`
        : source.folderPath.join('/')
      targetFolderId = folderMap.get(fullFolderPath) || parentId
    }

    const { workflowId, created } = await createImportedWorkflow({
      workflowData,
      userId: ownerId,
      workspaceId,
      folderId: targetFolderId,
      name: workflowName,
      description: workflowData.metadata?.description || 'Imported via Admin API',
    })

    if (!created.success) {
      return {
        workflowId: '',
        name: workflowName,
        success: false,
        error: `Failed to save state: ${created.error}`,
      }
    }
    return { workflowId, name: created.workflow.name, success: true }
  } catch (error) {
    /**
     * A full folder tree is a property of the workspace, not of this workflow: recording it as
     * one of N per-workflow failures would bury it in a 200, so it fails the whole import.
     */
    if (asOrchestrationError(error)?.code === 'conflict') throw error
    return {
      workflowId: '',
      name: source.name,
      success: false,
      error: getErrorMessage(error, 'Unknown error'),
    }
  }
}

export const importAdminWorkspace = defineAdminUseCase(
  adminWorkspaceOperations.import,
  async ({ input }: AdminUseCaseArgs<AdminWorkspaceImportInput>) => {
    const { workspaceId, createFolders, rootFolderName } = input
    const workspaceData = await requireAdminWorkspace(workspaceId, { includeArchived: false })
    /** Read only once the caller and the workspace check out, since the body can be large. */
    const source = await input.readSource()

    const workflowsToImport =
      source.kind === 'workflows'
        ? source.workflows
        : (
            await extractWorkflowsFromZip(
              new File([new Blob([source.archive], { type: 'application/zip' })], 'import.zip', {
                type: 'application/zip',
              })
            )
          ).workflows
    if (workflowsToImport.length === 0) {
      throw new OrchestrationError('validation', 'No workflows found to import')
    }

    let rootFolderId: string | undefined
    if (rootFolderName && createFolders) {
      rootFolderId = await ensureImportFolder(
        workspaceId,
        workspaceData.ownerId,
        rootFolderName,
        null
      )
    }

    const folderMap = new Map<string, string>()
    const results: ImportResult[] = []
    for (const entry of workflowsToImport) {
      const result = await importSingleWorkflow(
        entry,
        workspaceId,
        workspaceData.ownerId,
        createFolders,
        rootFolderId,
        folderMap
      )
      results.push(result)
      if (!result.success) {
        logger.warn('Failed to import workflow', { name: result.name, error: result.error })
      }
    }

    const imported = results.filter((result) => result.success).length
    return { imported, failed: results.length - imported, results }
  }
)
