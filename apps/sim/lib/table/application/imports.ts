import { AuditAction, AuditResourceType } from '@sim/audit'
import { type Principal, resolvePrincipalAttribution } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import {
  authorizeWorkspaceOperation,
  capabilityGovernedPrincipalUserId,
  type WorkspaceUseCaseAuditEntry,
} from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { MAX_FOLDERS_PER_WORKSPACE } from '@/lib/folders/constants'
import { withFolderTreeLock } from '@/lib/folders/locks'
import { ROOT_FOLDER_PATH } from '@/lib/folders/paths'
import { loadActiveFolderPathIndex, resolveFolderPathFromIndex } from '@/lib/folders/queries'
import { assertWorkspaceCapability } from '@/lib/permission-groups/capability-assertions'
import { principalHoldsGrants } from '@/lib/permission-groups/governed-subject'
import {
  type TableAuthorizationContext,
  tableDelegationPolicy,
} from '@/lib/table/application/authorization'
import { defineAuthorizedTableUseCase } from '@/lib/table/application/authorized-table-use-case'
import {
  resolveActiveTableContext,
  resolveTableWorkspaceContext,
} from '@/lib/table/application/context'
import { tableOperations } from '@/lib/table/application/operations'
import {
  abortAuthorizedTableImportUpload,
  cancelTableImportResource,
  createAuthorizedTableImportResource,
  type CreateTableImportRequest,
  type CreateTableImportResult as CreateTableImportResourceResult,
  findTableImportResource,
  getPrincipalTableImportUpload,
  getTableImportResource,
  startUploadedTableImport,
  tableImportBodyFromUpload,
  type TableImportResource,
  tableImportResourceFromUpload,
} from '@/lib/table/orchestration/import-resource'
import {
  getWorkspaceFile,
  type WorkspaceFileRecord,
} from '@/lib/uploads/contexts/workspace/file-manager'
import { requestOrigin } from '@/lib/uploads/upload-session/application'
import {
  assertUploadSessionAuthBinding,
  completeUploadSession,
  createUploadPartUrls,
  type UploadSessionRecord,
} from '@/lib/uploads/upload-session/service'

const logger = createLogger('TableImportApplication')

export interface CreateTableImportInput {
  body: CreateTableImportRequest
}

interface TableImportResourceInput {
  importId: string
  workspaceId: string
}

export interface TableImportUploadInput extends TableImportResourceInput {
  uploadToken: string
}

export interface CreateTableImportPartsInput extends TableImportUploadInput {
  partNumbers: number[]
}

export interface ReadTableImportInput extends TableImportResourceInput {
  uploadToken?: string
}

export interface CancelTableImportInput extends TableImportResourceInput {
  uploadToken?: string
}

export interface CreateTableImportResult {
  import: CreateTableImportResourceResult
}

export interface TableImportResult {
  import: TableImportResource
}

export interface CreateTableImportPartsResult {
  parts: Awaited<ReturnType<typeof createUploadPartUrls>>
}

interface TableImportContext extends TableAuthorizationContext {
  importId: string
  record: TableImportResource
}

interface TableImportUploadContext extends TableAuthorizationContext {
  importId: string
  upload: UploadSessionRecord
}

async function resolveCreateTableImportContext(input: CreateTableImportInput) {
  if (input.body.target.type === 'existing') {
    const { tableId: _tableId, ...context } = await resolveActiveTableContext({
      tableId: input.body.target.tableId,
      assertedWorkspaceId: input.body.workspaceId,
    })
    return context
  }
  return resolveTableWorkspaceContext(input.body.workspaceId)
}

async function resolveTableImportContext(
  input: TableImportResourceInput
): Promise<TableImportContext> {
  const record = await getTableImportResource({
    importId: input.importId,
    assertedWorkspaceId: input.workspaceId,
  })
  const workspace = await resolveTableWorkspaceContext(record.workspaceId)
  return {
    ...workspace,
    importId: record.id,
    record,
  }
}

async function resolveTableImportUploadContext(
  principal: Principal,
  input: TableImportUploadInput
): Promise<TableImportUploadContext> {
  const upload = await getPrincipalTableImportUpload({
    importId: input.importId,
    assertedWorkspaceId: input.workspaceId,
    principal,
    uploadToken: input.uploadToken,
  })
  const body = tableImportBodyFromUpload(upload)
  const workspace = await resolveTableWorkspaceContext(body.workspaceId)
  return {
    ...workspace,
    importId: upload.id,
    upload,
  }
}

async function resolveImportFolderId(
  workspaceId: string,
  body: CreateTableImportRequest
): Promise<string | null | undefined> {
  if (body.target.type !== 'new') return undefined
  const path = body.target.folderPath ?? ROOT_FOLDER_PATH
  return withFolderTreeLock(workspaceId, 'table', async (tx) => {
    const index = await loadActiveFolderPathIndex(workspaceId, 'table', tx, {
      maxRows: MAX_FOLDERS_PER_WORKSPACE,
    })
    const folderId = resolveFolderPathFromIndex(index, path)
    if (folderId === undefined) {
      throw new OrchestrationError('not_found', 'Folder not found')
    }
    return folderId
  })
}

async function loadAuthorizedTableImportWorkspaceFile(
  workspaceId: string,
  fileId: string
): Promise<WorkspaceFileRecord> {
  const file = await getWorkspaceFile(workspaceId, fileId, { throwOnError: true })
  if (!file) throw new OrchestrationError('not_found', 'File not found')
  return file
}

/**
 * The one entry an import records, when its job starts: the job runs apart from the request, and a
 * replace deletes rows even when it later fails. Completing an upload again reports the same
 * import, so the entry is keyed to it.
 */
function tableImportAudit(started: TableImportResource): WorkspaceUseCaseAuditEntry[] {
  if (!started.tableId) return []
  const { target } = started
  const shared = {
    resourceType: AuditResourceType.TABLE,
    resourceId: started.tableId,
    idempotencyKey: `table-import:${started.id}`,
  }
  const metadata = { importId: started.id, sourceType: started.source.type }
  if (target.type === 'new') {
    return [
      {
        ...shared,
        action: AuditAction.TABLE_CREATED,
        resourceName: target.name,
        description: `Created table "${target.name}" from a CSV`,
        metadata: { op: 'csv_create', ...metadata },
      },
    ]
  }
  return [
    {
      ...shared,
      action: AuditAction.TABLE_UPDATED,
      description:
        target.mode === 'replace'
          ? 'Started replacing the rows of a table from a CSV'
          : 'Started importing rows from a CSV into a table',
      metadata: { op: `csv_${target.mode}`, ...metadata },
    },
  ]
}

export const createTableImportUseCase = defineAuthorizedTableUseCase({
  operation: tableOperations.createImport,
  resolveContext: ({ input }: { input: CreateTableImportInput }) =>
    resolveCreateTableImportContext(input),
  async execute({ principal, input, context, request }): Promise<CreateTableImportResult> {
    /**
     * permission-group-enforced: tables.create — an import targeting `new`
     * creates a table, but one targeting `existing` only fills one, and the
     * operation cannot tell them apart: the target is request input the
     * authorization funnel never sees. Keyed to the governed subject, which
     * names nobody for an actorless run and nobody for an executor delegation —
     * the funnel exempts a run from capabilities even when it carries the
     * subject of whoever triggered it. A copilot delegation stays governed.
     */
    if (input.body.target.type === 'new') {
      const actingUserId = capabilityGovernedPrincipalUserId(principal)
      if (actingUserId) {
        await assertWorkspaceCapability(actingUserId, context.workspaceId, 'tables.create', {
          grants: principalHoldsGrants(principal, actingUserId),
        })
      }
    }
    const attribution = resolvePrincipalAttribution(principal, {
      workspaceBillingOwnerUserId: context.billedAccountUserId,
    })
    const folderId = await resolveImportFolderId(context.workspaceId, input.body)
    const workspaceFile =
      input.body.source.type === 'workspace_file'
        ? await loadAuthorizedTableImportWorkspaceFile(
            context.workspaceId,
            input.body.source.fileId
          )
        : undefined
    if (input.body.source.type === 'upload' && !request) {
      throw new Error('Table import upload creation requires a request context')
    }
    const created = await createAuthorizedTableImportResource({
      body: input.body,
      userId: attribution.attributedUserId,
      principal,
      localOrigin: request ? requestOrigin(request) : undefined,
      resolvedFolderId: folderId,
      workspaceFile,
    })
    logger.info('Created table import', {
      importId: created.record.id,
      workspaceId: context.workspaceId,
      sourceType: input.body.source.type,
      targetType: input.body.target.type,
      principalKind: principal.kind,
    })
    return { import: created }
  },
  /** An upload has not started its job yet; completing it records the import. */
  projectAudit: ({ result }) =>
    result.import.upload ? [] : tableImportAudit(result.import.record),
})

/**
 * Reads an import, including while its upload is still in flight.
 *
 * An upload-sourced import has no durable job row until the upload completes,
 * so a caller holding the upload token is resolved against the session instead —
 * the same branch `cancelTableImportUseCase` takes. The job is still preferred
 * once it exists: the upload session lingers in a completed state after the
 * runner starts, and reporting `uploading` for an import that is already
 * processing would strand a poller.
 */
export const readTableImportUseCase = defineAuthorizedTableUseCase({
  operation: tableOperations.readImport,
  async resolveContext({
    principal,
    input,
  }: {
    principal: Principal
    input: ReadTableImportInput
  }) {
    return input.uploadToken
      ? resolveTableImportUploadContext(principal, { ...input, uploadToken: input.uploadToken })
      : resolveTableImportContext(input)
  },
  async execute({ context }): Promise<TableImportResult> {
    if (!('upload' in context)) return { import: context.record }
    const started = await findTableImportResource({
      importId: context.upload.id,
      assertedWorkspaceId: context.workspaceId,
    })
    return { import: started ?? tableImportResourceFromUpload(context.upload) }
  },
})

export const createTableImportPartsUseCase = defineAuthorizedTableUseCase({
  operation: tableOperations.createImportParts,
  resolveContext: ({
    principal,
    input,
  }: {
    principal: Principal
    input: CreateTableImportPartsInput
  }) => resolveTableImportUploadContext(principal, input),
  async execute({ input, context, request }): Promise<CreateTableImportPartsResult> {
    if (!request) throw new Error('Table import part creation requires a request context')
    return {
      parts: await createUploadPartUrls({
        session: context.upload,
        partNumbers: input.partNumbers,
        localOrigin: requestOrigin(request),
      }),
    }
  },
})

export const completeTableImportUseCase = defineAuthorizedTableUseCase({
  operation: tableOperations.completeImport,
  resolveContext: ({ principal, input }: { principal: Principal; input: TableImportUploadInput }) =>
    resolveTableImportUploadContext(principal, input),
  async execute({ principal, context }): Promise<TableImportResult> {
    const existing = await findTableImportResource({
      importId: context.upload.id,
      assertedWorkspaceId: context.workspaceId,
    })
    if (existing) return { import: existing }

    const completed = await completeUploadSession({
      session: context.upload,
      finalize: async (claimed) => {
        assertUploadSessionAuthBinding(claimed, principal)
        await authorizeWorkspaceOperation(principal, tableOperations.completeImport, context, {
          delegation: tableDelegationPolicy,
        })
        /**
         * permission-group-enforced: tables.create — the same assertion
         * `createTableImportUseCase` makes, repeated here because the two are
         * separate requests: an upload started before the group withheld
         * creation would otherwise still land a table when it completed. Read
         * from the claimed session so the target is the one the upload was
         * created for, and keyed to the governed subject for the reason the
         * create path is: an actorless run and an executor delegation are both
         * ungoverned, a copilot delegation is not.
         */
        if (tableImportBodyFromUpload(claimed).target.type === 'new') {
          const actingUserId = capabilityGovernedPrincipalUserId(principal)
          if (actingUserId) {
            await assertWorkspaceCapability(actingUserId, context.workspaceId, 'tables.create', {
              grants: principalHoldsGrants(principal, actingUserId),
            })
          }
        }
        return { value: null }
      },
    })
    const started = await startUploadedTableImport(completed.session)
    logger.info('Completed table import upload', {
      importId: started.id,
      workspaceId: context.workspaceId,
      tableId: started.tableId,
      principalKind: principal.kind,
    })
    return { import: started }
  },
  projectAudit: ({ result }) => tableImportAudit(result.import),
})

export const cancelTableImportUseCase = defineAuthorizedTableUseCase({
  operation: tableOperations.cancelImport,
  async resolveContext({
    principal,
    input,
  }: {
    principal: Principal
    input: CancelTableImportInput
  }) {
    return input.uploadToken
      ? resolveTableImportUploadContext(principal, {
          ...input,
          uploadToken: input.uploadToken,
        })
      : resolveTableImportContext(input)
  },
  async execute({ principal, context }): Promise<TableImportResult> {
    const record =
      'upload' in context
        ? await abortAuthorizedTableImportUpload(context.upload, principal)
        : await cancelTableImportResource(context.record)
    logger.info('Canceled table import', {
      importId: record.id,
      workspaceId: context.workspaceId,
      tableId: record.tableId,
      principalKind: principal.kind,
    })
    return { import: record }
  },
})
