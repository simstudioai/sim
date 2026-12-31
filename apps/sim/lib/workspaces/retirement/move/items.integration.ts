/**
 * Moving files, knowledge bases and tables out of a retired workspace, against real PostgreSQL and local
 * object storage.
 */
import { mkdtempSync } from 'node:fs'
import { readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Principal, SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  activityRollupDirty,
  activityRollupState,
  chat,
  credential,
  customBlock,
  document,
  executionLargeValues,
  knowledgeBase,
  knowledgeBaseImport,
  knowledgeConnector,
  member,
  organization,
  organizationApiKey,
  outboxEvent,
  pausedExecutions,
  permissions,
  pinnedItem,
  publicShare,
  resumeQueue,
  retiredWorkspaceItemOutcome,
  subscription,
  tableJobs,
  tableRowExecutions,
  tableRunDispatches,
  tableViews,
  user,
  userStats,
  userTableDefinitions,
  userTableRows,
  webhook,
  workflow,
  workflowBlocks,
  workflowDeploymentVersion,
  workflowExecutionLogs,
  workflowExecutionSnapshots,
  workflowMcpServer,
  workflowMcpTool,
  workflowSchedule,
  workspace,
  workspaceEnvironment,
  workspaceFiles,
  workspaceFileSearchRevision,
  workspaceFileVersion,
} from '@sim/db/schema'
import { sealBlockSubBlocks } from '@sim/db/sealed-json'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createLogger } from '@sim/logger'
import { isSealed } from '@sim/security/encryption'
import { createDelegatedPrincipal } from '@sim/testing/factories/principal.factory'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import { envFlagsMock, resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { sleep } from '@sim/utils/helpers'
import { generateId, generateShortId } from '@sim/utils/id'
import { saveWorkflowToNormalizedTables } from '@sim/workflow-persistence/save'
import type { BlockState } from '@sim/workflow-types/workflow'
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const storage = vi.hoisted(() => ({ root: '' }))
/** A provider whose subscriptions this suite tears down, recording what each teardown was given. */
const FIXTURE_PROVIDER = 'retired-move-fixture'
/** A provider whose teardown always fails, as one resting on a departed member's account does. */
const FAILING_PROVIDER = 'retired-move-failing'
const providerCalls = vi.hoisted(() => ({ deleted: [] as Record<string, unknown>[] }))
vi.mock('@/lib/webhooks/providers', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/webhooks/providers')>()
  return {
    ...original,
    getProviderHandler: (provider: string) =>
      provider === 'retired-move-failing'
        ? {
            deleteSubscription: async () => {
              throw new Error('The account behind this subscription is no longer usable')
            },
          }
        : provider === 'retired-move-fixture'
          ? {
              deleteSubscription: async ({
                webhook,
                workflow,
              }: {
                webhook: { providerConfig: Record<string, unknown> }
                workflow: Record<string, unknown>
              }) => {
                providerCalls.deleted.push({
                  apiKey: webhook.providerConfig.apiKey,
                  workspaceId: workflow.workspaceId,
                  userId: workflow.userId,
                })
              },
            }
          : original.getProviderHandler(provider),
  }
})
const session = vi.hoisted(() => ({ userId: '' }))
/** Runs once right after run admission reads the workflow, to race a change against the rest. */
const admission = vi.hoisted(() => ({
  afterWorkflowRead: undefined as (() => Promise<void>) | undefined,
}))
vi.mock('@sim/platform-authz/workflow', async (importOriginal) => {
  const original = await importOriginal<typeof import('@sim/platform-authz/workflow')>()
  return {
    ...original,
    getActiveWorkflowRecord: async (workflowId: string) => {
      const record = await original.getActiveWorkflowRecord(workflowId)
      const race = admission.afterWorkflowRead
      admission.afterWorkflowRead = undefined
      await race?.()
      return record
    },
  }
})
vi.mock('@sim/audit', () => auditMock)
vi.mock('@/lib/uploads/core/setup.server', () => ({
  get UPLOAD_DIR_SERVER() {
    return storage.root
  },
}))
vi.mock('@/lib/core/config/env-flags', () => envFlagsMock)
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  getSession: async () => ({ user: { id: session.userId }, session: { id: 'session-fixture' } }),
}))

import { generateOrganizationApiKey, hashApiKey } from '@/lib/api-key/crypto'
import type { RetiredItemBlocker } from '@/lib/api/contracts/v2/retired-workspaces'
import { resolveBillingAttribution } from '@/lib/billing/core/attribution'
import { processOutboxEventById } from '@/lib/core/outbox/service'
import { encryptSecret } from '@/lib/core/security/encryption'
import { createWorkspaceEnvCredentials } from '@/lib/credentials/environment'
import { processInputFileFields } from '@/lib/execution/files'
import { clearLargeValueCacheForTests } from '@/lib/execution/payloads/cache'
import { unreferencedLargeValuePredicate } from '@/lib/execution/payloads/large-value-metadata'
import { LARGE_VALUE_THRESHOLD_BYTES } from '@/lib/execution/payloads/large-value-ref'
import {
  materializeLargeValueRef,
  storeExecutionTraceArchive,
  storeLargeValue,
} from '@/lib/execution/payloads/store'
import { preprocessExecution } from '@/lib/execution/preprocessing'
import { restoreDetachedConnector } from '@/lib/knowledge/connectors/restorable'
import { materializeExecutionData, TRACE_STORE_REF_KEY } from '@/lib/logs/execution/trace-store'
import {
  createTableExportUseCase,
  downloadTableExportUseCase,
} from '@/lib/table/application/exports'
import { queryTableRows } from '@/lib/table/application/rows'
import { updateColumnConstraints } from '@/lib/table/columns/service'
import { readTableEventsSince } from '@/lib/table/events'
import { markTableJobRunningInWorkspace, updateJobProgress } from '@/lib/table/jobs/service'
import { readCurrentRowsVersion } from '@/lib/table/row-changes'
import type { WorkflowGroup } from '@/lib/table/types'
import {
  updateWorkspaceFileContent,
  uploadWorkspaceFile,
} from '@/lib/uploads/contexts/workspace/file-manager'
import { downloadFile, uploadFile } from '@/lib/uploads/core/storage-service'
import { storeCompiledDoc } from '@/lib/uploads/documents/compiled-store'
import { fileDocumentInputIdentity } from '@/lib/uploads/documents/input-identity'
import { storageKeyOfStoredValue } from '@/lib/uploads/utils/file'
import { downloadServableFileFromStorage } from '@/lib/uploads/utils/file.server'
import { cleanupWebhooksForWorkflow } from '@/lib/webhooks/deploy'
import {
  executeManualWorkflowFromBlockOperation,
  executeManualWorkflowOperation,
} from '@/lib/workflows/application/execute-manual-workflow'
import { getWorkflowExecutionLogStatus } from '@/lib/workflows/executor/execution-state'
import { PauseResumeManager } from '@/lib/workflows/executor/human-in-the-loop-manager'
import { archiveWorkflow } from '@/lib/workflows/lifecycle'
import { StartBlockPath } from '@/lib/workflows/triggers/triggers'
import { revertWorkspaceFileVersion } from '@/lib/workspace-files/application/file-versions'
import { moveRetiredWorkspaceItems } from '@/lib/workspaces/application/move-retired-workspace-items'
import { archiveWorkspace } from '@/lib/workspaces/lifecycle'
import { listRetiredWorkspaceReportItems } from '@/lib/workspaces/member-workspaces/report'
import { restoreMemberWorkspace } from '@/lib/workspaces/member-workspaces/retired'
import { RetiredItemsNotMovableError } from '@/lib/workspaces/retirement/move/errors'
import { itemMoveOutboxHandlers, restampTableRows } from '@/lib/workspaces/retirement/move/restamp'
import { movedWebhookCleanupOutboxHandlers } from '@/lib/workspaces/retirement/move/webhook-cleanup'
import { MOVED_WEBHOOK_CLEANUP_EVENT } from '@/lib/workspaces/retirement/move/webhook-cleanup-event'
import { verifyFileAccess } from '@/app/api/files/authorization'
import { GET as openPublicImage } from '@/app/api/files/public/[token]/inline/route'
import { GET as serveFile } from '@/app/api/files/serve/[...path]/route'
import { POST as moveRoute } from '@/app/api/v2/organizations/[organizationId]/retired-workspaces/[workspaceId]/move/route'
import { GET as openImage } from '@/app/api/workspaces/[id]/files/inline/route'
import { runRowCascadeLoop } from '@/background/workflow-column-execution'
import { buildStartBlockOutput } from '@/executor/utils/start-block'
import {
  createPublicFileContentSource,
  createWorkspaceFileContentSource,
  type FileContentSource,
} from '@/hooks/use-file-content-source'
import type { SerializedBlock } from '@/serializer/types'

/** The smallest bytes a share recognizes as a raster image. */
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

/** A column that calls a data provider, which every workspace can. */
const ENRICHMENT: WorkflowGroup = {
  id: 'group-enrichment',
  workflowId: '',
  type: 'enrichment',
  enrichmentId: 'work-email',
  outputs: [],
}

/** Longer than any live worker stays silent. */
const LONG_AGO = new Date('2026-01-01T00:00:00.000Z')

type Item = { kind: 'file' | 'knowledge_base' | 'table' | 'workflow'; id: string }

describe('moving items out of a retired workspace', () => {
  let organizationId: string
  let ownerId: string
  /** Owns the retired workspace; has left the organization. */
  let leaverId: string
  /** Can read the retired workspace and nothing else. */
  let readerId: string
  let recipientId: string
  let sourceId: string
  let targetId: string
  const organizationIds: string[] = []
  const userIds: string[] = []

  beforeAll(() => {
    storage.root = mkdtempSync(path.join(tmpdir(), 'sim-retired-move-'))
  })

  afterAll(() => rm(storage.root, { recursive: true, force: true }))

  async function insertUsers(count: number): Promise<string[]> {
    const ids = Array.from({ length: count }, () => generateId())
    userIds.push(...ids)
    const now = new Date()
    await db.insert(user).values(
      ids.map((id) => ({
        id,
        name: 'Move fixture',
        email: `${id}@retired-move.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db
      .insert(userStats)
      .values(ids.map((id) => ({ id: generateId(), userId: id, billingBlocked: false })))
    return ids
  }

  async function insertOrganization(ownerUserId: string): Promise<string> {
    const id = generateId()
    organizationIds.push(id)
    const now = new Date()
    await db.insert(organization).values({ id, name: 'Move fixture', slug: id, createdAt: now })
    await db.insert(subscription).values({
      id: generateId(),
      plan: 'enterprise',
      referenceId: id,
      status: 'active',
      seats: 100,
      metadata: { plan: 'enterprise', referenceId: id, seats: 100, monthlyPrice: 100 },
      periodStart: now,
      periodEnd: new Date(now.getTime() + 24 * 60 * 60 * 1000),
    })
    await db
      .insert(member)
      .values({ id: generateId(), userId: ownerUserId, organizationId: id, role: 'owner' })
    return id
  }

  async function insertWorkspace(
    values: Partial<typeof workspace.$inferInsert> = {}
  ): Promise<string> {
    const id = generateId()
    await insertWorkspaceFixture(db, {
      id,
      name: 'Move fixture',
      ownerId,
      billedAccountUserId: ownerId,
      workspaceMode: 'organization',
      organizationId,
      ...values,
    })
    return id
  }

  async function grant(userId: string, workspaceId: string, permissionType: 'read' | 'write') {
    const now = new Date()
    await db.insert(permissions).values({
      id: generateId(),
      userId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType,
      createdAt: now,
      updatedAt: now,
    })
  }

  beforeEach(async () => {
    vi.stubEnv('DB_TX_TRIPWIRE', 'throw')
    setEnvFlags({ isBillingEnabled: true, isHosted: true })
    ;[ownerId, leaverId, readerId, recipientId] = await insertUsers(4)
    organizationId = await insertOrganization(ownerId)
    await db.insert(member).values(
      [readerId, recipientId].map((userId) => ({
        id: generateId(),
        userId,
        organizationId,
        role: 'member',
      }))
    )
    sourceId = await insertWorkspace({ ownerId: leaverId, memberUserId: leaverId })
    targetId = await insertWorkspace()
    await grant(readerId, sourceId, 'read')
    await grant(recipientId, targetId, 'write')
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    resetEnvFlagsMock()
    const ids = organizationIds.splice(0)
    const workspaces = await db
      .select({ id: workspace.id })
      .from(workspace)
      .where(inArray(workspace.organizationId, ids))
    await db.delete(workspaceFiles).where(
      inArray(
        workspaceFiles.workspaceId,
        workspaces.map((row) => row.id)
      )
    )
    await deleteWorkspaceFixture(db, inArray(workspace.organizationId, ids))
    await db.delete(subscription).where(inArray(subscription.referenceId, ids))
    await db.delete(organization).where(inArray(organization.id, ids))
    await db.delete(user).where(inArray(user.id, userIds.splice(0)))
  })

  /** Retires the source; everything in it is created before this, as in production. */
  async function retire(workspaceId = sourceId) {
    await db
      .update(workspace)
      .set({ retiredAt: sql`now()` })
      .where(eq(workspace.id, workspaceId))
  }

  async function upload(content: string | Buffer, name: string, contentType = 'text/plain') {
    const { id, key } = await uploadWorkspaceFile(
      sourceId,
      leaverId,
      Buffer.from(content),
      name,
      contentType,
      { notifyWorkspaceChange: false }
    )
    return { kind: 'file' as const, id, key }
  }

  async function insertKnowledgeBase(
    values: Partial<typeof knowledgeBase.$inferInsert> = {}
  ): Promise<Item> {
    const id = generateId()
    await db
      .insert(knowledgeBase)
      .values({ id, userId: leaverId, workspaceId: sourceId, name: 'Playbooks', ...values })
    return { kind: 'knowledge_base', id }
  }

  async function insertConnector(
    base: Item,
    values: Partial<typeof knowledgeConnector.$inferInsert> = {}
  ): Promise<string> {
    const id = generateId()
    await db.insert(knowledgeConnector).values({
      id,
      knowledgeBaseId: base.id,
      connectorType: 'confluence',
      sourceConfig: {},
      ...values,
    })
    return id
  }

  async function insertCredential(owner: { workspaceId: string } | { organizationId: string }) {
    const id = generateId()
    await db.insert(credential).values({
      id,
      ...owner,
      type: 'service_account',
      displayName: 'Team wiki',
      providerId: 'atlassian-service-account',
      encryptedServiceAccountKey: 'fixture',
      createdBy: leaverId,
    })
    return id
  }

  /** A table of five rows, with `groups` as its workflow and enrichment columns. */
  async function insertTable(groups: WorkflowGroup[] = [], name = 'leads'): Promise<Item> {
    const id = generateId()
    await db.insert(userTableDefinitions).values({
      id,
      workspaceId: sourceId,
      name,
      createdBy: leaverId,
      schema: { columns: [{ id: 'note', name: 'note', type: 'string' }], workflowGroups: groups },
    })
    await db.insert(userTableRows).values(
      Array.from({ length: 5 }, (_, position) => ({
        id: `${id}-${position}`,
        tableId: id,
        workspaceId: sourceId,
        position,
        orderKey: `a${position}`,
        data: { note: `row ${position}` },
      }))
    )
    return { kind: 'table', id }
  }

  async function insertWorkflow(values: Partial<typeof workflow.$inferInsert> = {}) {
    const id = generateId()
    const now = new Date()
    await db.insert(workflow).values({
      id,
      userId: leaverId,
      workspaceId: sourceId,
      name: 'Lead router',
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
      ...values,
    })
    return id
  }

  async function insertCell(
    table: Item,
    values: Partial<typeof tableRowExecutions.$inferInsert> = {}
  ) {
    await db.insert(tableRowExecutions).values({
      tableId: table.id,
      rowId: `${table.id}-0`,
      groupId: ENRICHMENT.id,
      status: 'pending',
      workflowId: '',
      ...values,
    })
  }

  /** The workspace each row still names, by position. */
  async function stampsOf(table: Item) {
    const rows = await db
      .select({ workspaceId: userTableRows.workspaceId })
      .from(userTableRows)
      .where(eq(userTableRows.tableId, table.id))
      .orderBy(asc(userTableRows.position))
    return rows.map((row) => row.workspaceId)
  }

  /** The table's rows as `userId` reads them in a workspace. */
  function readRows(table: Item, userId: string, workspaceId: string) {
    return queryTableRows.execute({
      principal: asUser(userId),
      input: { tableId: table.id, assertedWorkspaceId: workspaceId, limit: 10, includeTotal: true },
    })
  }

  async function restamps(table: Item) {
    return db
      .select({ id: outboxEvent.id })
      .from(outboxEvent)
      .where(sql`${outboxEvent.payload}->>'itemId' = ${table.id}`)
      .orderBy(asc(outboxEvent.createdAt))
  }

  function asUser(userId: string): SessionPrincipal {
    return { kind: 'session', userId, sessionId: generateId() }
  }

  function asOwner(): SessionPrincipal {
    return asUser(ownerId)
  }

  function move(items: Item[], targetWorkspaceId = targetId, clearCredentials = false) {
    return moveRetiredWorkspaceItems.execute({
      principal: asOwner(),
      input: {
        organizationId,
        workspaceId: sourceId,
        targetWorkspaceId,
        items: items.map(({ kind, id }) => ({ kind, id })),
        clearCredentials,
      },
    })
  }

  /** The items a refused move names. */
  async function refusal(items: Item[], targetWorkspaceId = targetId, clearCredentials = false) {
    const error = await move(items, targetWorkspaceId, clearCredentials).then(
      () => null,
      (reason: unknown) => reason
    )
    if (!(error instanceof RetiredItemsNotMovableError)) throw error ?? new Error('it moved')
    return error.details.items
  }

  function blocked(
    item: Item,
    reason: RetiredItemBlocker['reason'],
    missing: RetiredItemBlocker['missing'] = []
  ) {
    return expect.objectContaining({ kind: item.kind, id: item.id, reason, missing })
  }

  async function workspaceOf(item: Item) {
    const table = {
      file: workspaceFiles,
      knowledge_base: knowledgeBase,
      table: userTableDefinitions,
      workflow,
    }[item.kind]
    const [row] = await db
      .select({ workspaceId: table.workspaceId })
      .from(table)
      .where(eq(table.id, item.id))
    return row?.workspaceId
  }

  function outcomes() {
    return db
      .select({
        kind: retiredWorkspaceItemOutcome.itemKind,
        id: retiredWorkspaceItemOutcome.itemId,
        outcome: retiredWorkspaceItemOutcome.outcome,
        targetWorkspaceId: retiredWorkspaceItemOutcome.targetWorkspaceId,
        actorKind: retiredWorkspaceItemOutcome.actorKind,
        actorId: retiredWorkspaceItemOutcome.actorId,
      })
      .from(retiredWorkspaceItemOutcome)
      .where(eq(retiredWorkspaceItemOutcome.sourceWorkspaceId, sourceId))
  }

  /** A stored file as `userId` opens it in the app. */
  async function open(key: string, userId: string) {
    session.userId = userId
    const response = await serveFile(
      new NextRequest(`http://localhost:3000/api/files/serve/${key}?context=workspace`),
      { params: Promise.resolve({ path: key.split('/') }) }
    )
    return { status: response.status, body: response.ok ? await response.text() : null }
  }

  /** Each workspace's ledger beside a recount of what it stores. */
  async function ledgers() {
    const rows = await db.execute<{ id: string; ledger: number; stored: number }>(sql`
      SELECT w.id, w.storage_used_bytes::int AS ledger, (
        COALESCE((SELECT sum(size_bytes) FROM workspace_files f
          WHERE f.workspace_id = w.id AND f.context = 'workspace'), 0)
        + COALESCE((SELECT sum(d.file_size) FROM document d
          JOIN knowledge_base k ON k.id = d.knowledge_base_id
          WHERE k.workspace_id = w.id AND d.connector_id IS NULL AND d.deleted_at IS NULL), 0)
      )::int AS stored
      FROM workspace w WHERE w.id IN (${sourceId}, ${targetId})`)
    return Object.fromEntries(rows.map(({ id, ledger, stored }) => [id, { ledger, stored }]))
  }

  describe('a file', () => {
    it('keeps its id, bytes and every version, and belongs to the destination alone', async () => {
      const file = await upload('first', 'notes.txt')
      for (const content of ['second', 'third and last']) {
        await updateWorkspaceFileContent(
          sourceId,
          file.id,
          leaverId,
          Buffer.from(content),
          undefined,
          { version: { source: 'user', authorUserId: leaverId }, syncLiveDoc: false }
        )
      }
      const versions = () =>
        db
          .select({
            id: workspaceFileVersion.id,
            version: workspaceFileVersion.version,
            key: workspaceFileVersion.key,
            authorUserIds: workspaceFileVersion.authorUserIds,
          })
          .from(workspaceFileVersion)
          .where(eq(workspaceFileVersion.fileId, file.id))
          .orderBy(asc(workspaceFileVersion.version))
      const history = await versions()
      const key = history[2].key
      await db.insert(publicShare).values({
        id: generateId(),
        resourceType: 'file',
        resourceId: file.id,
        workspaceId: sourceId,
        createdBy: leaverId,
        token: generateId(),
      })
      await db.insert(pinnedItem).values({
        id: generateId(),
        userId: leaverId,
        workspaceId: sourceId,
        resourceType: 'file',
        resourceId: file.id,
      })
      await retire()
      expect(await open(key, readerId)).toEqual({ status: 200, body: 'third and last' })
      expect((await open(key, recipientId)).status).toBe(404)

      const result = await move([file])

      expect(result.items).toEqual([
        { kind: 'file', id: file.id, name: 'notes.txt', clearedCredentials: [] },
      ])
      expect(await open(key, recipientId)).toEqual({ status: 200, body: 'third and last' })
      expect((await open(key, readerId)).status).toBe(404)
      expect(await versions()).toEqual(history)
      const [row] = await db.select().from(workspaceFiles).where(eq(workspaceFiles.id, file.id))
      expect(row).toMatchObject({ workspaceId: targetId, userId: ownerId, key, folderId: null })
      const owners = await db
        .selectDistinct({ workspaceId: workspaceFileVersion.workspaceId })
        .from(workspaceFileVersion)
        .where(eq(workspaceFileVersion.fileId, file.id))
      expect(owners).toEqual([{ workspaceId: targetId }])
      expect(await db.$count(publicShare, eq(publicShare.resourceId, file.id))).toBe(0)
      expect(await db.$count(pinnedItem, eq(pinnedItem.resourceId, file.id))).toBe(0)
      const [revision] = await db
        .select()
        .from(workspaceFileSearchRevision)
        .where(eq(workspaceFileSearchRevision.fileId, file.id))
      expect(revision).toMatchObject({ workspaceId: targetId, status: 'pending' })
      const { [sourceId]: source, [targetId]: target } = await ledgers()
      expect(source).toEqual({ ledger: 0, stored: 0 })
      expect(target).toEqual({ ledger: target.stored, stored: 'third and last'.length })
      const audited = auditMockFns.mockRecordAudit.mock.calls.map(([entry]) => entry)
      expect(audited).toEqual([
        expect.objectContaining({ workspaceId: targetId, resourceId: file.id, actorId: ownerId }),
        expect.objectContaining({ workspaceId: sourceId, resourceId: sourceId, actorId: ownerId }),
      ])
      expect(await outcomes()).toEqual([
        {
          kind: 'file',
          id: file.id,
          outcome: 'moved',
          targetWorkspaceId: targetId,
          actorKind: 'user',
          actorId: ownerId,
        },
      ])
    })

    it('still opens as the built document when its content is the source that generates one', async () => {
      setEnvFlags({ isDocSandboxEnabled: true })
      const source = 'doc.addSection({ children: [] })'
      const file = await upload(source, 'brief.docx', 'text/x-docxjs')
      await storeCompiledDoc(
        sourceId,
        source,
        'docx',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        Buffer.from('PK built document')
      )
      await retire()

      await move([file])

      expect(await open(file.key, recipientId)).toEqual({ status: 200, body: 'PK built document' })
    })

    it('keeps the published build of a document for whoever may read its input', async () => {
      setEnvFlags({ isDocSandboxEnabled: true })
      const image = await upload(PNG, 'chart.png', 'image/png')
      const source = `doc.addImage(await getFileBase64('${image.id}'))`
      const file = await upload(source, 'brief.docx', 'text/x-docxjs')
      const inputs = await db.select().from(workspaceFiles).where(eq(workspaceFiles.id, image.id))
      await storeCompiledDoc(
        sourceId,
        source,
        'docx',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        Buffer.from('PK built with chart'),
        fileDocumentInputIdentity({ entityType: 'workspace', entityId: sourceId }, inputs)
      )
      /** As an email attachment or a provider upload reads it. */
      const attached = async () => {
        const { buffer } = await downloadServableFileFromStorage(
          {
            id: file.id,
            key: file.key,
            name: 'brief.docx',
            type: 'text/x-docxjs',
            size: source.length,
            url: '',
          },
          'request',
          createLogger('MoveFixture'),
          { maxBytes: 1024, reader: asOwner }
        )
        return buffer.toString()
      }
      await retire()
      expect(await attached()).toBe('PK built with chart')

      await move([file, image])

      expect(await attached()).toBe('PK built with chart')
      await rm(path.join(storage.root, 'copilot-doc-compiled', sourceId), { recursive: true })
      expect(await attached()).toBe('PK built with chart')
      /** Found again under its inputs' identity, so the move left that unchanged. */
      expect(await open(file.key, recipientId)).toEqual({
        status: 200,
        body: 'PK built with chart',
      })
    })

    it('opens an earlier version of a generated document once the old workspace’s copies are gone', async () => {
      setEnvFlags({ isDocSandboxEnabled: true })
      const builds = ['first', 'second'].map((text) => ({
        source: `doc.addSection({ children: ['${text}'] })`,
        binary: `PK ${text} build`,
      }))
      for (const { source, binary } of builds) {
        await storeCompiledDoc(
          sourceId,
          source,
          'docx',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          Buffer.from(binary)
        )
      }
      const file = await upload(builds[0].source, 'brief.docx', 'text/x-docxjs')
      await updateWorkspaceFileContent(
        sourceId,
        file.id,
        leaverId,
        Buffer.from(builds[1].source),
        undefined,
        { version: { source: 'user', authorUserId: leaverId }, syncLiveDoc: false }
      )
      await retire()
      await move([file])
      /** As the storage sweep does once the departed member's account is deleted. */
      await rm(path.join(storage.root, 'copilot-doc-compiled', sourceId), { recursive: true })

      const { file: reverted } = await revertWorkspaceFileVersion.execute({
        principal: { kind: 'session', userId: recipientId, sessionId: generateId() },
        input: { fileId: file.id, assertedWorkspaceId: targetId, version: 1 },
      })

      expect(await open(reverted.key, recipientId)).toEqual({
        status: 200,
        body: builds[0].binary,
      })
    })

    it('refuses generated documents with more history than one move copies builds for, and moves six at their longest', async () => {
      const documents: Item[] = []
      for (let index = 0; index < 7; index++) {
        const file = await upload(
          `doc.addSection({ children: ['${index}'] })`,
          `brief-${index}.docx`,
          'text/x-docxjs'
        )
        /** The upload is version 1; retention keeps 500 superseded versions besides the current one. */
        await db.insert(workspaceFileVersion).values(
          Array.from({ length: 500 }, (_, offset) => ({
            id: generateId(),
            fileId: file.id,
            workspaceId: sourceId,
            version: offset + 2,
            key: `workspace/${sourceId}/history-${file.id}-${offset}.docx`,
            sizeBytes: 10,
            contentType: 'text/x-docxjs',
            contentHash: `${generateId()}${offset}`,
            supersededAt: new Date(),
            source: 'user' as const,
          }))
        )
        documents.push(file)
      }
      await retire()

      const refused = await refusal(documents)
      expect(new Map(refused.map(({ id, reason }) => [id, reason]))).toEqual(
        new Map(documents.map(({ id }) => [id, 'too_many_documents']))
      )
      expect(await Promise.all(documents.map(workspaceOf))).toEqual(documents.map(() => sourceId))
      await move(documents.slice(0, 6))
      expect(await Promise.all(documents.map(workspaceOf))).toEqual([
        ...documents.slice(0, 6).map(() => targetId),
        sourceId,
      ])
    })

    it('moves uploaded documents with long histories, which have no builds to copy', async () => {
      const uploads: Item[] = []
      for (let index = 0; index < 7; index++) {
        const file = await upload(`%PDF-1.7 ${index}`, `scan-${index}.pdf`, 'application/pdf')
        await db.insert(workspaceFileVersion).values(
          Array.from({ length: 500 }, (_, offset) => ({
            id: generateId(),
            fileId: file.id,
            workspaceId: sourceId,
            version: offset + 2,
            key: `workspace/${sourceId}/scan-${file.id}-${offset}.pdf`,
            sizeBytes: 10,
            contentType: 'application/pdf',
            contentHash: `${generateId()}${offset}`,
            supersededAt: new Date(),
            source: 'user' as const,
          }))
        )
        uploads.push(file)
      }
      await retire()

      await move(uploads)

      expect(await Promise.all(uploads.map(workspaceOf))).toEqual(uploads.map(() => targetId))
    })

    it('shows the images that moved with it in the app and on a new public link, and no others', async () => {
      const image = await upload(PNG, 'chart.png', 'image/png')
      const left = await upload(PNG, 'left.png', 'image/png')
      const spellings = ({ id, key }: { id: string; key: string }) => [
        `/api/files/view/${id}`,
        `/api/files/serve/${encodeURIComponent(key)}?context=workspace`,
        `/workspace/${sourceId}/files/${id}`,
        `sim:file/${id}?workspace=${sourceId}`,
      ]
      const report = await upload(
        spellings(image)
          .map((src) => `![chart](${src})`)
          .join('\n\n'),
        'report.md',
        'text/markdown'
      )
      await retire()
      await move([report, image])
      /** Now only the workspace can hide the one left: the document names it and the reader may open it. */
      await updateWorkspaceFileContent(
        targetId,
        report.id,
        recipientId,
        Buffer.from(
          [...spellings(image), ...spellings(left)].map((src) => `![chart](${src})`).join('\n\n')
        ),
        undefined,
        {
          version: { source: 'user', authorUserId: recipientId },
          secretProvenancePolicy: { mode: 'preserve' },
          syncLiveDoc: false,
        }
      )
      await grant(recipientId, sourceId, 'read')
      const token = generateId()
      await db.insert(publicShare).values({
        id: generateId(),
        resourceType: 'file',
        resourceId: report.id,
        workspaceId: targetId,
        createdBy: ownerId,
        token,
      })
      const request = (url: string) =>
        new NextRequest(`http://localhost:3000${url}`, {
          headers: { 'x-forwarded-for': '127.0.0.1' },
        })
      /** Resolves `src` as the viewer does, then fetches the URL it displays. */
      const statuses = async (
        source: FileContentSource,
        get: (request: NextRequest) => Response | Promise<Response>,
        srcs: string[]
      ) =>
        Promise.all(
          srcs.map(async (src) => {
            const url = source.resolveImageSrc(src)
            return url ? (await get(request(url))).status : 'hidden'
          })
        )
      const inApp = (srcs: string[]) => {
        session.userId = recipientId
        return statuses(
          createWorkspaceFileContentSource(targetId),
          (req) => openImage(req, { params: Promise.resolve({ id: targetId }) }),
          srcs
        )
      }
      const shared = (srcs: string[]) =>
        statuses(
          createPublicFileContentSource(token, '', { entityType: 'workspace', entityId: targetId }),
          (req) => openPublicImage(req, { params: Promise.resolve({ token }) }),
          srcs
        )

      expect(await inApp(spellings(image))).toEqual([200, 200, 200, 200])
      expect(await shared(spellings(image))).toEqual([200, 200, 200, 200])
      expect(await inApp(spellings(left))).toEqual([404, 404, 404, 404])
      expect(await shared(spellings(left))).toEqual([404, 404, 404, 404])
    })

    it('can be a workflow’s input where it is now, and no longer where it was', async () => {
      const file = await upload('text', 'notes.txt')
      await retire()
      await move([file])
      const block: SerializedBlock = {
        id: 'start',
        position: { x: 0, y: 0 },
        metadata: { id: 'start_trigger', name: 'Start' },
        config: { tool: '', params: {} },
        inputs: {},
        outputs: {},
        enabled: true,
      }
      /** What the Start block of a run in `workspaceId` outputs for a caller naming the file. */
      const run = async (workspaceId: string) => {
        const resolvedFileKeys: string[] = []
        const workflowInput = await processInputFileFields(
          { files: [{ key: file.key }] },
          [block],
          { workspaceId, workflowId: 'workflow', executionId: 'execution' },
          'request',
          recipientId,
          block.id,
          ({ key }) => resolvedFileKeys.push(key),
          'workspace'
        )
        return buildStartBlockOutput({
          resolution: { blockId: block.id, block, path: StartBlockPath.UNIFIED },
          workflowInput,
          workspaceId,
          resolvedFileKeys,
        }).files
      }

      expect(await run(targetId)).toMatchObject([
        { id: file.id, key: file.key, context: 'workspace', size: 4 },
      ])
      await expect(run(sourceId)).rejects.toThrow('File not found in this workspace')
    })

    it('moves only with the images its content displays', async () => {
      const image = await upload('png', 'chart.png', 'image/png')
      const keyed = await upload('png', 'logo.png', 'image/png')
      const linked = await upload('text', 'appendix.txt')
      const markdown = await upload(
        [
          `![chart](/api/files/view/${image.id})`,
          `<img src="/api/files/serve/${keyed.key}">`,
          `[appendix](/workspace/${sourceId}/files/${linked.id})`,
        ].join('\n\n'),
        'report.md',
        'text/markdown'
      )
      const page = await upload(
        `---\ntitle: Status\n---\n\n![chart](sim:file/${image.id})`,
        'Status',
        'text/x-sim-page'
      )
      /** Stored without a type, as a browser that does not know one uploads it. */
      const html = await upload(
        `<div>\n\n    <img src="/api/files/view/${image.id}">\n\n</div>`,
        'board.html',
        'application/octet-stream'
      )
      await retire()

      const refused = await refusal([markdown, page, html])
      expect(
        new Map(refused.map(({ id, missing }) => [id, missing.map(({ name }) => name)]))
      ).toEqual(
        new Map([
          [markdown.id, ['chart.png', 'logo.png']],
          [page.id, ['chart.png']],
          [html.id, ['chart.png']],
        ])
      )

      await move([markdown, page, image, keyed])
      const opened = await open(page.key, recipientId)
      expect(opened.body).toContain(
        `data:image/png;base64,${Buffer.from('png').toString('base64')}`
      )
      expect(await workspaceOf(linked)).toBe(sourceId)
    })

    it('refuses one whose content cannot be checked to its end for what it displays', async () => {
      const image = await upload(PNG, 'chart.png', 'image/png')
      /** The longer the document, the fewer open tags the scan follows. */
      const nested = `${'<b>'.repeat(500)}${'text '.repeat(1_000_000)}<img src="/api/files/view/${image.id}">`
      const html = await upload(nested, 'board.html', 'text/html')
      const markdown = await upload(nested, 'board.md', 'text/markdown')
      const page = await upload(
        `---\ntitle: Gallery\n---\n\n${Array.from(
          { length: 257 },
          (_, index) => `![image](sim:file/missing-${index})`
        ).join('\n\n')}\n\n![chart](sim:file/${image.id})`,
        'Gallery',
        'text/x-sim-page'
      )
      await retire()
      expect(
        new Map((await refusal([html, markdown, page])).map(({ id, reason }) => [id, reason]))
      ).toEqual(new Map([html, markdown, page].map(({ id }) => [id, 'unchecked_content'])))
    })

    it('refuses one too large to check for what it displays', async () => {
      const file = await upload('# Notes', 'notes.md', 'text/markdown')
      await db
        .update(workspaceFiles)
        .set({ sizeBytes: 11 * 1024 * 1024 })
        .where(eq(workspaceFiles.id, file.id))
      await retire()
      expect(await refusal([file])).toEqual([blocked(file, 'too_large')])
    })
  })

  describe('a knowledge base', () => {
    it('takes its documents, their files and their storage usage', async () => {
      const base = await insertKnowledgeBase()
      const key = `kb/${generateId()}-playbook.txt`
      await uploadFile({
        file: Buffer.from('playbook'),
        fileName: key,
        contentType: 'text/plain',
        context: 'knowledge-base',
        customKey: key,
        preserveKey: true,
        metadata: { workspaceId: sourceId, userId: leaverId, originalName: 'playbook.txt' },
      })
      await db.insert(document).values({
        id: generateId(),
        knowledgeBaseId: base.id,
        filename: 'playbook.txt',
        fileUrl: `/api/files/serve/${key}?context=knowledge-base`,
        storageKey: key,
        fileSize: 8,
        mimeType: 'text/plain',
        processingStatus: 'completed',
      })
      await db.update(workspace).set({ storageUsedBytes: 8 }).where(eq(workspace.id, sourceId))
      await retire()
      const canRead = (userId: string) =>
        verifyFileAccess(key, userId, undefined, 'knowledge-base', { knowledgeAccess: 'user' })
      expect([await canRead(readerId), await canRead(recipientId)]).toEqual([true, false])

      await move([base])

      expect([await canRead(readerId), await canRead(recipientId)]).toEqual([false, true])
      const [row] = await db.select().from(knowledgeBase).where(eq(knowledgeBase.id, base.id))
      expect(row).toMatchObject({ workspaceId: targetId, userId: ownerId, name: 'Playbooks' })
      const [file] = await db.select().from(workspaceFiles).where(eq(workspaceFiles.key, key))
      expect(file).toMatchObject({ workspaceId: targetId, userId: ownerId })
      expect(await ledgers()).toEqual({
        [sourceId]: { ledger: 0, stored: 0 },
        [targetId]: { ledger: 8, stored: 8 },
      })
    })

    it('is refused while a connector needs an account of the old workspace, and only then', async () => {
      const needsAccount = await insertKnowledgeBase({ name: 'Needs account' })
      const credentialId = await insertCredential({ workspaceId: sourceId })
      await insertConnector(needsAccount, { credentialId })
      const sharedAccount = await insertKnowledgeBase({ name: 'Shared account' })
      await insertConnector(sharedAccount, {
        credentialId: await insertCredential({ organizationId }),
      })
      const ownKey = await insertKnowledgeBase({ name: 'Own key' })
      const ownKeyConnector = await insertConnector(ownKey, { encryptedApiKey: 'sealed' })
      await retire()

      expect(await refusal([needsAccount, sharedAccount, ownKey])).toEqual([
        blocked(needsAccount, 'missing_dependency', [
          { kind: 'credential', id: credentialId, name: 'Team wiki' },
        ]),
      ])
      await move([sharedAccount, ownKey])
      const [connector] = await db
        .select({ encryptedApiKey: knowledgeConnector.encryptedApiKey })
        .from(knowledgeConnector)
        .where(eq(knowledgeConnector.id, ownKeyConnector))
      expect(connector.encryptedApiKey).toBe('sealed')
    })

    it('never lets a disconnected connector restored later use the old workspace’s account', async () => {
      const base = await insertKnowledgeBase()
      const restorable = {
        status: 'paused',
        detachedAt: new Date(),
        restorableUntil: new Date(Date.now() + 60 * 60 * 1000),
      }
      const oldAccount = await insertConnector(base, {
        ...restorable,
        credentialId: await insertCredential({ workspaceId: sourceId }),
      })
      const sharedCredentialId = await insertCredential({ organizationId })
      const sharedAccount = await insertConnector(base, {
        ...restorable,
        credentialId: sharedCredentialId,
      })
      await retire()

      await move([base])

      for (const connectorId of [oldAccount, sharedAccount]) {
        await restoreDetachedConnector({ knowledgeBaseId: base.id, connectorId })
      }
      const restored = await db
        .select({ id: knowledgeConnector.id, credentialId: knowledgeConnector.credentialId })
        .from(knowledgeConnector)
        .where(
          and(
            eq(knowledgeConnector.knowledgeBaseId, base.id),
            isNull(knowledgeConnector.detachedAt)
          )
        )
      expect(new Map(restored.map((row) => [row.id, row.credentialId]))).toEqual(
        new Map([
          [oldAccount, null],
          [sharedAccount, sharedCredentialId],
        ])
      )
    })

    it('is refused as the search index, under source permissions, and while work on it runs', async () => {
      const searchIndex = await insertKnowledgeBase({ name: 'Search', isSearchIndex: true })
      const mirrored = await insertKnowledgeBase({ name: 'Mirrored' })
      await insertConnector(mirrored, { accessMode: 'admin', encryptedApiKey: 'sealed' })
      const syncing = await insertKnowledgeBase({ name: 'Syncing' })
      const syncingConnector = await insertConnector(syncing, {
        encryptedApiKey: 'sealed',
        status: 'syncing',
        syncLockToken: generateId(),
        syncLockLeaseAt: new Date(),
      })
      const queued = await insertKnowledgeBase({ name: 'Queued' })
      const queuedConnector = await insertConnector(queued, {
        encryptedApiKey: 'sealed',
        status: 'pending',
        syncLockToken: generateId(),
        syncLockLeaseAt: new Date(),
      })
      const importing = await insertKnowledgeBase({ name: 'Importing' })
      await db.insert(knowledgeBaseImport).values({
        id: generateId(),
        workspaceId: sourceId,
        userId: leaverId,
        sourceKey: 'bundle',
        knowledgeBaseId: importing.id,
      })
      await retire()

      const refused = await refusal([searchIndex, mirrored, syncing, queued, importing])
      expect(new Map(refused.map(({ id, reason }) => [id, reason]))).toEqual(
        new Map([
          [searchIndex.id, 'search_index'],
          [mirrored.id, 'source_permissions'],
          [syncing.id, 'busy'],
          [queued.id, 'busy'],
          [importing.id, 'busy'],
        ])
      )
      /** A sync that died, running or still queued, must not block the base until it is deleted. */
      await db
        .update(knowledgeConnector)
        .set({ syncLockLeaseAt: new Date(Date.now() - 24 * 60 * 60 * 1000) })
        .where(inArray(knowledgeConnector.id, [syncingConnector, queuedConnector]))
      await move([syncing, queued])
    })
  })

  it('is refused while its documents are being indexed, but not for work that died', async () => {
    const ago = (milliseconds: number) => new Date(Date.now() - milliseconds)
    const dayAgo = ago(24 * 60 * 60 * 1000)
    const holding = async (name: string, values: Partial<typeof document.$inferInsert>) => {
      const base = await insertKnowledgeBase({ name })
      await db.insert(document).values({
        id: generateId(),
        knowledgeBaseId: base.id,
        filename: 'playbook.txt',
        fileUrl: '/api/files/serve/kb/playbook.txt',
        fileSize: 0,
        mimeType: 'text/plain',
        uploadedAt: dayAgo,
        ...values,
      })
      return base
    }
    const active = [
      await holding('Just uploaded', { processingStatus: 'pending', uploadedAt: new Date() }),
      await holding('Queued', { processingStatus: 'pending', processingQueuedAt: ago(60_000) }),
      await holding('Deferred', {
        processingStatus: 'pending',
        processingQueuedAt: dayAgo,
        processingDeferredUntil: new Date(Date.now() + 60_000),
      }),
      await holding('Running', {
        processingStatus: 'processing',
        processingStartedAt: ago(60_000),
      }),
    ]
    const settled = [
      await holding('Never queued', { processingStatus: 'pending' }),
      await holding('Queue lost', { processingStatus: 'pending', processingQueuedAt: dayAgo }),
      await holding('Died', { processingStatus: 'processing', processingStartedAt: dayAgo }),
      await holding('Died unstamped', { processingStatus: 'processing' }),
      await holding('Failed', { processingStatus: 'failed', processingQueuedAt: ago(60_000) }),
      await holding('Deleted', {
        processingStatus: 'pending',
        processingQueuedAt: ago(60_000),
        deletedAt: new Date(),
      }),
    ]
    await retire()

    const refused = await refusal([...active, ...settled])
    expect(new Map(refused.map(({ id, reason }) => [id, reason]))).toEqual(
      new Map(active.map(({ id }) => [id, 'busy']))
    )
    await move(settled)
    expect(await Promise.all(settled.map(workspaceOf))).toEqual(settled.map(() => targetId))
  })

  it('refuses more stored documents than one move may carry, in one base or in several', async () => {
    const [large, half, otherHalf] = [
      await insertKnowledgeBase({ name: 'Large' }),
      await insertKnowledgeBase({ name: 'Half' }),
      await insertKnowledgeBase({ name: 'Other half' }),
    ]
    const empty = await insertKnowledgeBase({ name: 'Empty' })
    for (const [base, stored] of [
      [large, 50_001],
      [half, 25_000],
      [otherHalf, 25_001],
    ] as const) {
      await db.execute(sql`
        INSERT INTO document (id, knowledge_base_id, filename, file_url, storage_key, file_size, mime_type, processing_status)
        SELECT ${base.id} || '-' || n, ${base.id}, 'page.txt', 'kb/page', 'kb/' || ${base.id} || n, 1, 'text/plain', 'completed'
        FROM generate_series(1, ${stored}::int) AS n`)
    }
    await retire()

    const reasons = async (items: Item[]) =>
      new Map((await refusal(items)).map(({ id, reason }) => [id, reason]))
    expect(await reasons([large, half, empty])).toEqual(new Map([[large.id, 'too_large']]))
    expect(await reasons([half, otherHalf, empty])).toEqual(
      new Map([
        [half.id, 'too_many_documents'],
        [otherHalf.id, 'too_many_documents'],
      ])
    )
    await move([half, empty])
    await move([otherHalf])
  })

  describe('a table', () => {
    it('is in the destination with every row at once, and in the old workspace no more', async () => {
      const table = await insertTable()
      await db.insert(tableViews).values({
        id: generateId(),
        tableId: table.id,
        workspaceId: sourceId,
        name: 'Open',
        createdBy: leaverId,
      })
      await db.insert(pinnedItem).values({
        id: generateId(),
        userId: leaverId,
        workspaceId: sourceId,
        resourceType: 'table',
        resourceId: table.id,
      })
      await retire()
      expect((await readRows(table, readerId, sourceId)).totalCount).toBe(5)

      const result = await move([table])

      expect(result.items).toEqual([
        { kind: 'table', id: table.id, name: 'leads', clearedCredentials: [] },
      ])
      expect(new Set(await stampsOf(table))).toEqual(new Set([sourceId]))
      const read = await readRows(table, recipientId, targetId)
      expect(read.totalCount).toBe(5)
      expect(read.rows.map((row) => row.data)).toEqual(
        [0, 1, 2, 3, 4].map((position) => ({ note: `row ${position}` }))
      )
      for (const workspaceId of [sourceId, targetId])
        await expect(readRows(table, readerId, workspaceId)).rejects.toMatchObject({
          code: expect.stringMatching(/not_found|forbidden/),
        })
      const [definition] = await db
        .select()
        .from(userTableDefinitions)
        .where(eq(userTableDefinitions.id, table.id))
      expect(definition).toMatchObject({
        workspaceId: targetId,
        createdBy: ownerId,
        folderId: null,
      })
      const views = await db.select().from(tableViews).where(eq(tableViews.tableId, table.id))
      expect(views).toMatchObject([{ name: 'Open', workspaceId: targetId, createdBy: leaverId }])
      expect(await db.$count(pinnedItem, eq(pinnedItem.resourceId, table.id))).toBe(0)
      expect(await outcomes()).toMatchObject([
        { kind: 'table', id: table.id, outcome: 'moved', targetWorkspaceId: targetId },
      ])
    })

    it('has its rows re-stamped from where that stopped, for wherever it has moved since', async () => {
      const table = await insertTable()
      const elsewhere = await insertWorkspace()
      await db
        .insert(member)
        .values({ id: generateId(), userId: leaverId, organizationId, role: 'member' })
      await retire()
      const version = await readCurrentRowsVersion(table.id)
      const changes = () =>
        db
          .select({ updatedAt: userTableRows.updatedAt })
          .from(userTableRows)
          .where(eq(userTableRows.tableId, table.id))
          .orderBy(asc(userTableRows.id))
      const before = await changes()
      await move([table])
      const { lastId: half } = await restampTableRows(table.id, '', 2)
      expect(await stampsOf(table)).toEqual([targetId, targetId, sourceId, sourceId, sourceId])

      /** The member returns, which takes nothing back, and the destination is retired in turn. */
      await restoreMemberWorkspace({ organizationId, userId: leaverId })
      expect(await workspaceOf(table)).toBe(targetId)
      await retire(targetId)
      await moveRetiredWorkspaceItems.execute({
        principal: asOwner(),
        input: {
          organizationId,
          workspaceId: targetId,
          targetWorkspaceId: elsewhere,
          items: [{ kind: 'table', id: table.id }],
        },
      })
      await restampTableRows(table.id, half ?? '', 2)
      expect(await stampsOf(table)).toEqual([targetId, targetId, elsewhere, elsewhere, sourceId])

      const events = await restamps(table)
      expect(events).toHaveLength(2)
      for (const { id } of events)
        expect(await processOutboxEventById(id, itemMoveOutboxHandlers)).toBe('completed')
      expect(new Set(await stampsOf(table))).toEqual(new Set([elsewhere]))
      expect(await readCurrentRowsVersion(table.id)).toBe(version)
      expect(await changes()).toEqual(before)
    })

    it('is refused with a column that runs a workflow of the old workspace, deleted or not', async () => {
      const workflowId = await insertWorkflow()
      const deleted = await insertWorkflow({ name: 'Old router', archivedAt: new Date() })
      const column = (id: string): WorkflowGroup => ({
        id: `group-${id}`,
        workflowId: id,
        outputs: [],
      })
      const bound = await insertTable([column(workflowId), ENRICHMENT])
      const restorable = await insertTable([column(deleted)], 'restorable')
      const unbound = await insertTable([column(generateId()), ENRICHMENT], 'others')
      await retire()

      expect(await refusal([bound, restorable, unbound])).toHaveLength(2)
      expect(await refusal([bound, restorable, unbound])).toEqual(
        expect.arrayContaining([
          blocked(bound, 'missing_dependency', [
            { kind: 'workflow', id: workflowId, name: 'Lead router' },
          ]),
          blocked(restorable, 'missing_dependency', [
            { kind: 'workflow', id: deleted, name: 'Old router' },
          ]),
        ])
      )
      expect((await move([unbound])).items).toHaveLength(1)
    })

    it('never runs a column whose workflow is in another workspace than the table', async () => {
      const workflowId = await insertWorkflow({ workspaceId: targetId })
      const table = await insertTable([
        { id: 'group-run', workflowId, outputs: [], deploymentMode: 'live' },
      ])
      await insertCell(table, { groupId: 'group-run', workflowId })
      await runRowCascadeLoop({
        tableId: table.id,
        tableName: 'leads',
        rowId: `${table.id}-0`,
        groupId: 'group-run',
        workflowId,
        workspaceId: sourceId,
        executionId: generateId(),
        capabilityGovernedUserId: null,
        capabilityGovernedHoldsGrants: false,
        billingAttribution: await resolveBillingAttribution({
          actorUserId: ownerId,
          workspaceId: sourceId,
        }),
      })
      const [cell] = await db
        .select({ status: tableRowExecutions.status, error: tableRowExecutions.error })
        .from(tableRowExecutions)
        .where(eq(tableRowExecutions.tableId, table.id))
      expect(cell).toEqual({ status: 'error', error: 'Workflow not found' })
    })

    it('refuses a unique column over duplicates in rows not yet re-stamped', async () => {
      const table = await insertTable()
      await db
        .update(userTableRows)
        .set({ data: { note: 'same' } })
        .where(inArray(userTableRows.id, [`${table.id}-3`, `${table.id}-4`]))
      await retire()
      await move([table])
      await restampTableRows(table.id, '', 2)
      expect(await stampsOf(table)).toEqual([targetId, targetId, sourceId, sourceId, sourceId])

      await expect(
        updateColumnConstraints({ tableId: table.id, columnName: 'note', unique: true }, 'test')
      ).rejects.toThrow('Cannot set column "note" as unique: duplicate values exist')
      const [definition] = await db
        .select({ schema: userTableDefinitions.schema })
        .from(userTableDefinitions)
        .where(eq(userTableDefinitions.id, table.id))
      expect(definition.schema).toEqual({
        columns: [{ id: 'note', name: 'note', type: 'string' }],
        workflowGroups: [],
      })
    })

    it('corrects rows a batch stamped before a later move, and waits out a busy row', async () => {
      const table = await insertTable()
      await retire()
      await move([table])
      /** As if a batch read the destination while the table was moving on to another workspace. */
      const elsewhere = await insertWorkspace()
      await db
        .update(userTableDefinitions)
        .set({ workspaceId: elsewhere })
        .where(eq(userTableDefinitions.id, table.id))
      await db
        .update(userTableRows)
        .set({ workspaceId: targetId })
        .where(eq(userTableRows.tableId, table.id))
      const [first] = await restamps(table)
      await db
        .update(outboxEvent)
        .set({
          payload: { kind: 'table', itemId: table.id, afterId: `${table.id}-9`, changed: true },
        })
        .where(eq(outboxEvent.id, first.id))

      const held = createDeferred<void>()
      const locked = createDeferred<void>()
      const holder = db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT 1 FROM ${userTableRows} WHERE id = ${`${table.id}-2`} FOR UPDATE`
        )
        locked.resolve()
        await held.promise
      })
      await locked.promise
      try {
        expect(await processOutboxEventById(first.id, itemMoveOutboxHandlers)).toBe('pending')
        const [waiting] = await db.select().from(outboxEvent).where(eq(outboxEvent.id, first.id))
        expect(waiting.attempts).toBe(0)
      } finally {
        held.resolve()
        await holder
      }

      await db
        .update(outboxEvent)
        .set({ availableAt: new Date() })
        .where(eq(outboxEvent.id, first.id))
      expect(await processOutboxEventById(first.id, itemMoveOutboxHandlers)).toBe('completed')
      expect(new Set(await stampsOf(table))).toEqual(new Set([elsewhere]))
    })

    it.each(['import', 'export', 'delete'] as const)(
      'is refused while its %s runs, and ends one that died',
      async (type) => {
        const table = await insertTable()
        const jobId = generateId()
        await markTableJobRunningInWorkspace(table.id, sourceId, jobId, type)
        await retire()
        expect(await refusal([table])).toEqual([blocked(table, 'busy')])

        await db.update(tableJobs).set({ updatedAt: LONG_AGO }).where(eq(tableJobs.id, jobId))
        await move([table])

        /** A worker that was only silent asks this before it touches another row. */
        expect(await updateJobProgress(table.id, 1, jobId)).toBe(false)
        const [job] = await db.select().from(tableJobs).where(eq(tableJobs.id, jobId))
        expect(job).toMatchObject({ status: 'failed', workspaceId: targetId })
      }
    )

    it('is refused while a cell is running, and ends runs that wait or died', async () => {
      const table = await insertTable([ENRICHMENT])
      await insertCell(table, { status: 'running', executionId: 'run-1' })
      await insertCell(table, { rowId: `${table.id}-1` })
      await insertCell(table, { rowId: `${table.id}-2`, status: 'completed' })
      const dispatch = {
        id: generateId(),
        tableId: table.id,
        workspaceId: sourceId,
        requestId: 'test',
        mode: 'all',
        scope: { groupIds: [ENRICHMENT.id] },
      }
      await db.insert(tableRunDispatches).values(dispatch)
      await retire()
      expect(await refusal([table])).toEqual([blocked(table, 'busy')])

      await db
        .update(tableRowExecutions)
        .set({ updatedAt: LONG_AGO })
        .where(eq(tableRowExecutions.tableId, table.id))
      await move([table])

      const cells = await db
        .select({ status: tableRowExecutions.status })
        .from(tableRowExecutions)
        .where(eq(tableRowExecutions.tableId, table.id))
        .orderBy(asc(tableRowExecutions.rowId))
      expect(cells.map((cell) => cell.status)).toEqual(['cancelled', 'cancelled', 'completed'])
      const announced = await readTableEventsSince(table.id, 0)
      expect(announced.status === 'ok' ? announced.events.map((entry) => entry.event) : []).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: 'dispatch',
            dispatchId: dispatch.id,
            status: 'cancelled',
          }),
          expect.objectContaining({ kind: 'cell', rowId: `${table.id}-0`, status: 'cancelled' }),
          expect.objectContaining({ kind: 'cell', rowId: `${table.id}-1`, status: 'cancelled' }),
        ])
      )
      const [run] = await db
        .select()
        .from(tableRunDispatches)
        .where(eq(tableRunDispatches.id, dispatch.id))
      expect(run).toMatchObject({ status: 'cancelled', workspaceId: targetId })
    })

    it('holds a running cell while runs have no time limit', async () => {
      setEnvFlags({ isBillingEnabled: false })
      const table = await insertTable([ENRICHMENT])
      await insertCell(table, { status: 'running', executionId: 'run-1', updatedAt: LONG_AGO })
      await retire()
      expect(await refusal([table])).toEqual([blocked(table, 'busy')])
    })

    it('drops a cell queued before it moved, leaving it cancelled', async () => {
      const table = await insertTable([ENRICHMENT])
      const billingAttribution = await resolveBillingAttribution({
        actorUserId: ownerId,
        workspaceId: sourceId,
      })
      await insertCell(table)
      await retire()
      await move([table])

      await expect(
        runRowCascadeLoop({
          tableId: table.id,
          tableName: 'leads',
          rowId: `${table.id}-0`,
          groupId: ENRICHMENT.id,
          workflowId: '',
          enrichmentId: ENRICHMENT.enrichmentId,
          workspaceId: sourceId,
          executionId: generateId(),
          capabilityGovernedUserId: null,
          capabilityGovernedHoldsGrants: false,
          billingAttribution,
        })
      ).resolves.toBeUndefined()
      const [cell] = await db
        .select({ status: tableRowExecutions.status })
        .from(tableRowExecutions)
        .where(eq(tableRowExecutions.tableId, table.id))
      expect(cell.status).toBe('cancelled')
    })

    it('keeps a finished export for the destination, out of reach of the old workspace', async () => {
      const table = await insertTable()
      const made = await createTableExportUseCase.execute({
        principal: asUser(readerId),
        input: { tableId: table.id, workspaceId: sourceId, format: 'csv' },
      })
      expect(made.export.status).toBe('ready')
      await retire()
      const download = (userId: string, workspaceId: string) =>
        downloadTableExportUseCase.execute({
          principal: asUser(userId),
          input: { exportId: made.export.id, workspaceId },
        })
      expect((await download(readerId, sourceId)).fileName).toBe('leads.csv')

      await move([table])

      expect((await download(recipientId, targetId)).fileName).toBe('leads.csv')
      for (const workspaceId of [sourceId, targetId])
        await expect(download(readerId, workspaceId)).rejects.toMatchObject({
          code: expect.stringMatching(/not_found|forbidden/),
        })
      const { resultKey } = made.export.payload as { resultKey: string }
      expect(await verifyFileAccess(resultKey, readerId)).toBe(false)
    })

    it('takes a numbered name that a table may have', async () => {
      const first = await insertTable()
      await retire()
      await move([first])
      sourceId = await insertWorkspace({ ownerId: leaverId })
      const long = 'l'.repeat(128)
      const tables = [await insertTable(), await insertTable([], long)]
      await db.insert(userTableDefinitions).values({
        id: generateId(),
        workspaceId: targetId,
        name: long,
        schema: { columns: [] },
        createdBy: ownerId,
      })
      await retire()
      expect((await move(tables)).items.map((item) => item.name)).toEqual([
        'leads_2',
        `${'l'.repeat(126)}_2`,
      ])
    })

    it('says in the report whether its changes start a workflow that would stay behind', async () => {
      const watched = await insertTable()
      const other = await insertTable([], 'others')
      const workflowId = await insertWorkflow({ isDeployed: true })
      const deploymentVersionId = generateId()
      await db.insert(workflowDeploymentVersion).values({
        id: deploymentVersionId,
        workflowId,
        version: 1,
        state: {},
        isActive: true,
      })
      const trigger = (tableId: string, isActive: boolean) => ({
        id: generateId(),
        workflowId,
        deploymentVersionId,
        blockId: null,
        path: generateId(),
        provider: 'table',
        providerConfig: { tableId: '', tableSelector: tableId },
        isActive,
      })
      await db.insert(webhook).values([trigger(watched.id, true), trigger(other.id, false)])
      await retire()
      const report = await listRetiredWorkspaceReportItems.execute({
        principal: asOwner(),
        input: {
          organizationId,
          workspaceId: sourceId,
          kind: 'table',
          sortOrder: 'asc',
          limit: 50,
        },
      })
      expect(report.data).toMatchObject([
        { id: watched.id, startsWorkflows: true },
        { id: other.id, startsWorkflows: false },
      ])
    })

    it('counts its rows in the report, before they are folded into the stored count', async () => {
      const table = await insertTable()
      await retire()
      const report = await listRetiredWorkspaceReportItems.execute({
        principal: asOwner(),
        input: {
          organizationId,
          workspaceId: sourceId,
          kind: 'table',
          sortOrder: 'asc',
          limit: 50,
        },
      })
      expect(report.data).toMatchObject([{ id: table.id, rowCount: 5 }])
    })
  })

  describe('a workflow', () => {
    /** A block row of the workflow's draft. */
    async function addBlock(
      workflowId: string,
      id: string,
      type: string,
      subBlocks: Record<string, unknown>
    ) {
      await db.insert(workflowBlocks).values({
        id: `${workflowId}-${id}`,
        workflowId,
        type,
        name: id,
        positionX: '0',
        positionY: '0',
        /** Sealed as the editor stores them, including the type's own secret fields. */
        subBlocks: sealBlockSubBlocks(
          type,
          Object.fromEntries(
            Object.entries(subBlocks).map(([key, value]) => [
              key,
              { id: key, type: 'short-input', value },
            ])
          )
        ),
      })
    }

    /** Deploys the workflow with `blocks` as its live version, returning the version id. */
    async function deploy(workflowId: string, blocks: Record<string, unknown> = {}) {
      const id = generateId()
      await db.insert(workflowDeploymentVersion).values({
        id,
        workflowId,
        version: 1,
        isActive: true,
        state: { blocks, edges: [], loops: {}, parallels: {} },
      })
      await db
        .update(workflow)
        .set({ isDeployed: true, deployedAt: new Date(), isPublicApi: true })
        .where(eq(workflow.id, workflowId))
      return id
    }

    async function insertLog(
      workflowId: string,
      values: Partial<typeof workflowExecutionLogs.$inferInsert> = {}
    ) {
      const snapshotId = generateId()
      await db.insert(workflowExecutionSnapshots).values({
        id: snapshotId,
        workflowId,
        stateHash: snapshotId,
        stateData: { blocks: {}, edges: [], loops: {}, parallels: {} },
      })
      const executionId = generateId()
      await db.insert(workflowExecutionLogs).values({
        id: generateId(),
        workflowId,
        workspaceId: sourceId,
        executionId,
        stateSnapshotId: snapshotId,
        level: 'info',
        status: 'completed',
        trigger: 'api',
        startedAt: new Date(),
        ...values,
      })
      return executionId
    }

    async function asItem(values: Partial<typeof workflow.$inferInsert> = {}): Promise<Item> {
      return { kind: 'workflow', id: await insertWorkflow(values) }
    }

    /** Runs the move's webhook cleanup for the workflow until it settles, retrying as it backs off. */
    async function runWebhookCleanups(item: Item) {
      const events = await db
        .select({ id: outboxEvent.id })
        .from(outboxEvent)
        .where(
          and(
            eq(outboxEvent.eventType, MOVED_WEBHOOK_CLEANUP_EVENT),
            sql`${outboxEvent.payload}->>'workflowId' = ${item.id}`
          )
        )
      for (const { id } of events) {
        for (let attempt = 0; attempt < 10; attempt++) {
          await db
            .update(outboxEvent)
            .set({ availableAt: new Date() })
            .where(eq(outboxEvent.id, id))
          if (
            (await processOutboxEventById(id, movedWebhookCleanupOutboxHandlers)) === 'completed'
          ) {
            break
          }
        }
      }
    }

    async function runRestamps(item: Item) {
      for (const { id } of await restamps(item)) {
        expect(await processOutboxEventById(id, itemMoveOutboxHandlers)).toBe('completed')
      }
    }

    it('arrives undeployed with its history, and everything that served it is off', async () => {
      const router = await asItem()
      await addBlock(router.id, 'start', 'starter', {})
      const versionId = await deploy(router.id)
      const scheduleId = generateId()
      await db.insert(workflowSchedule).values({
        id: scheduleId,
        workflowId: router.id,
        deploymentVersionId: versionId,
        blockId: 'schedule',
        triggerType: 'schedule',
        cronExpression: '0 9 * * 1',
        timezone: 'UTC',
        status: 'active',
      })
      const webhookId = generateId()
      await db.insert(webhook).values({
        id: webhookId,
        workflowId: router.id,
        blockId: 'trigger',
        path: `move-${generateId()}`,
        provider: 'generic',
        providerConfig: {},
        deploymentVersionId: versionId,
      })
      const identifier = `move-${generateId()}`
      await db.insert(chat).values({
        id: generateId(),
        workflowId: router.id,
        userId: leaverId,
        identifier,
        title: 'Support chat',
      })
      const serverId = generateId()
      await db.insert(workflowMcpServer).values({
        id: serverId,
        workspaceId: sourceId,
        createdBy: leaverId,
        name: 'Tools',
      })
      await db.insert(workflowMcpTool).values({
        id: generateId(),
        serverId,
        workflowId: router.id,
        toolName: 'route_lead',
      })
      await db.insert(pinnedItem).values({
        id: generateId(),
        userId: readerId,
        workspaceId: sourceId,
        resourceType: 'workflow',
        resourceId: router.id,
      })
      await retire()

      const moved = await move([router])

      expect(moved.items).toEqual([
        { kind: 'workflow', id: router.id, name: 'Lead router', clearedCredentials: [] },
      ])
      const [row] = await db.select().from(workflow).where(eq(workflow.id, router.id))
      expect(row).toMatchObject({
        workspaceId: targetId,
        userId: ownerId,
        folderId: null,
        isDeployed: false,
        deployedAt: null,
        isPublicApi: false,
      })
      const [version] = await db
        .select({ isActive: workflowDeploymentVersion.isActive })
        .from(workflowDeploymentVersion)
        .where(eq(workflowDeploymentVersion.id, versionId))
      expect(version).toEqual({ isActive: false })
      expect(
        await db.select().from(workflowSchedule).where(eq(workflowSchedule.workflowId, router.id))
      ).toEqual([])
      const [hook] = await db
        .select({ isActive: webhook.isActive })
        .from(webhook)
        .where(eq(webhook.id, webhookId))
      expect(hook).toEqual({ isActive: false })
      expect(await db.select().from(chat).where(eq(chat.workflowId, router.id))).toEqual([])
      const tools = await db
        .select({ archivedAt: workflowMcpTool.archivedAt })
        .from(workflowMcpTool)
        .where(eq(workflowMcpTool.workflowId, router.id))
      expect(tools.every((tool) => tool.archivedAt !== null)).toBe(true)
      expect(
        await db.select().from(pinnedItem).where(eq(pinnedItem.resourceId, router.id))
      ).toEqual([])
      /** The destination's first chat may take the old address: nothing answers on it. */
      await db.insert(chat).values({
        id: generateId(),
        workflowId: router.id,
        userId: ownerId,
        identifier,
        title: 'New chat',
      })
      const recorded = await outcomes()
      expect(recorded).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: 'workflow', id: router.id, outcome: 'moved' }),
          expect.objectContaining({ kind: 'schedule', id: scheduleId, outcome: 'moved' }),
          expect.objectContaining({ kind: 'deployment', id: router.id, outcome: 'moved' }),
          expect.objectContaining({ kind: 'deployment', id: webhookId, outcome: 'moved' }),
        ])
      )
    })

    it('unsubscribes its webhooks at the provider with the old workspace’s secrets', async () => {
      const router = await asItem()
      const versionId = await deploy(router.id)
      /** The billing account, which resolves the workspace's secrets for background work. */
      await grant(ownerId, sourceId, 'write')
      await db.insert(workspaceEnvironment).values({
        id: generateId(),
        workspaceId: sourceId,
        variables: { CRM_KEY: (await encryptSecret('source-secret')).encrypted },
      })
      await createWorkspaceEnvCredentials({
        workspaceId: sourceId,
        newKeys: ['CRM_KEY'],
        actingUserId: ownerId,
      })
      await db.insert(webhook).values({
        id: generateId(),
        workflowId: router.id,
        blockId: 'trigger',
        path: `move-${generateId()}`,
        provider: FIXTURE_PROVIDER,
        providerConfig: { apiKey: '{{CRM_KEY}}' },
        deploymentVersionId: versionId,
        registrationStatus: 'active',
        registrationGeneration: 1,
      })
      await retire()
      providerCalls.deleted.length = 0

      await move([router])
      /** The destination's own cleanup, as an undeploy or delete there runs it, finds nothing. */
      const [moved] = await db.select().from(workflow).where(eq(workflow.id, router.id))
      await cleanupWebhooksForWorkflow(router.id, moved, 'move-test', undefined, false, true)
      expect(providerCalls.deleted).toEqual([])
      await runWebhookCleanups(router)

      expect(providerCalls.deleted).toEqual([
        { apiKey: 'source-secret', workspaceId: sourceId, userId: leaverId },
      ])
      expect(await db.select().from(webhook).where(eq(webhook.workflowId, router.id))).toEqual([])
    })

    it('unsubscribes them with the old workspace’s secrets even once the destination deletes the workflow', async () => {
      const router = await asItem()
      const versionId = await deploy(router.id)
      await grant(ownerId, sourceId, 'write')
      await db.insert(workspaceEnvironment).values({
        id: generateId(),
        workspaceId: sourceId,
        variables: { CRM_KEY: (await encryptSecret('source-secret')).encrypted },
      })
      await createWorkspaceEnvCredentials({
        workspaceId: sourceId,
        newKeys: ['CRM_KEY'],
        actingUserId: ownerId,
      })
      await db.insert(webhook).values({
        id: generateId(),
        workflowId: router.id,
        blockId: 'trigger',
        path: `move-${generateId()}`,
        provider: FIXTURE_PROVIDER,
        providerConfig: { apiKey: '{{CRM_KEY}}' },
        deploymentVersionId: versionId,
      })
      await retire()
      providerCalls.deleted.length = 0

      await move([router])
      /** Deleted in the destination, then for good, before the move's cleanup runs. */
      await archiveWorkflow(router.id, { requestId: 'move-test', notifySocket: false })
      expect(providerCalls.deleted).toEqual([])
      await db.delete(workflow).where(eq(workflow.id, router.id))
      await runWebhookCleanups(router)

      expect(providerCalls.deleted).toEqual([
        { apiKey: 'source-secret', workspaceId: sourceId, userId: leaverId },
      ])
    })

    it('keeps a typed secret sealed in its cleanup job, and unsubscribes with it once the workflow is gone', async () => {
      const router = await asItem()
      const versionId = await deploy(router.id)
      await db.insert(webhook).values({
        id: generateId(),
        workflowId: router.id,
        blockId: 'trigger',
        path: `move-${generateId()}`,
        provider: FIXTURE_PROVIDER,
        providerConfig: { apiKey: 'typed-secret-value' },
        deploymentVersionId: versionId,
      })
      await retire()
      providerCalls.deleted.length = 0

      await move([router])
      const [job] = await db
        .select({ payload: outboxEvent.payload })
        .from(outboxEvent)
        .where(
          and(
            eq(outboxEvent.eventType, MOVED_WEBHOOK_CLEANUP_EVENT),
            sql`${outboxEvent.payload}->>'workflowId' = ${router.id}`
          )
        )
      expect(JSON.stringify(job.payload)).not.toContain('typed-secret-value')
      await archiveWorkflow(router.id, { requestId: 'move-test', notifySocket: false })
      await db.delete(workflow).where(eq(workflow.id, router.id))
      await runWebhookCleanups(router)

      expect(providerCalls.deleted).toEqual([
        { apiKey: 'typed-secret-value', workspaceId: sourceId, userId: leaverId },
      ])
    })

    it('gives up on a subscription it cannot remove, saying so, and keeps its row out of use', async () => {
      const router = await asItem()
      const versionId = await deploy(router.id)
      const webhookId = generateId()
      await db.insert(webhook).values({
        id: webhookId,
        workflowId: router.id,
        blockId: 'trigger',
        path: `move-${generateId()}`,
        provider: FAILING_PROVIDER,
        providerConfig: {},
        deploymentVersionId: versionId,
      })
      await retire()
      auditMockFns.mockRecordAudit.mockClear()

      await move([router])
      await runWebhookCleanups(router)

      const [row] = await db
        .select({
          archivedAt: webhook.archivedAt,
          isActive: webhook.isActive,
          failedCount: webhook.failedCount,
        })
        .from(webhook)
        .where(eq(webhook.id, webhookId))
      expect(row).toMatchObject({ isActive: false, failedCount: 5 })
      expect(row.archivedAt).not.toBeNull()
      expect(auditMockFns.mockRecordAudit).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceId: sourceId, resourceId: webhookId })
      )
    })

    it('takes its custom block’s uploaded icon along, so deleting the old workspace keeps it', async () => {
      const router = await asItem()
      const iconKey = `workspace-logos/${sourceId}/${generateShortId(8)}-icon.png`
      await uploadFile({
        file: PNG,
        fileName: iconKey,
        contentType: 'image/png',
        context: 'workspace-logos',
        preserveKey: true,
        customKey: iconKey,
        metadata: { workspaceId: sourceId, userId: leaverId, originalName: 'icon.png' },
      })
      const withIcon = generateId()
      const withoutIcon = generateId()
      const lostIcon = generateId()
      await db.insert(customBlock).values([
        {
          id: withIcon,
          organizationId,
          workflowId: router.id,
          type: `custom_block_${generateShortId(8).toLowerCase()}`,
          name: 'Router',
          iconUrl: `/api/files/serve/s3/${encodeURIComponent(iconKey)}?context=workspace-logos`,
        },
        {
          id: withoutIcon,
          organizationId,
          workflowId: router.id,
          type: `custom_block_${generateShortId(8).toLowerCase()}`,
          name: 'Router lite',
        },
        {
          id: lostIcon,
          organizationId,
          workflowId: router.id,
          type: `custom_block_${generateShortId(8).toLowerCase()}`,
          name: 'Router legacy',
          /** Names an upload of the old workspace that no longer exists. */
          iconUrl: `/api/files/serve/s3/${encodeURIComponent(`workspace-logos/${sourceId}/gone.png`)}?context=workspace-logos`,
        },
      ])
      /** Refused first: the table it reads stays behind. */
      const table = await insertTable()
      await addBlock(router.id, 'reads', 'function', { note: table.id })
      await retire()
      const targetIcons = () =>
        db
          .select({ id: workspaceFiles.id })
          .from(workspaceFiles)
          .where(sql`${workspaceFiles.key} LIKE ${`workspace-logos/${targetId}/%`}`)

      /** The bytes in the target's storage, whether or not a row names them. */
      const storedTargetIcons = () =>
        readdir(path.join(storage.root, 'workspace-logos', targetId)).catch(() => [])

      expect(await refusal([router])).toEqual([
        blocked(router, 'missing_dependency', [{ kind: 'table', id: table.id, name: 'leads' }]),
      ])
      expect(await targetIcons()).toEqual([])
      expect(await storedTargetIcons()).toEqual([])
      await move([router, table])
      await archiveWorkspace(sourceId, { requestId: 'move-test', actor: { kind: 'system' } })

      const blocks = await db
        .select({ id: customBlock.id, iconUrl: customBlock.iconUrl })
        .from(customBlock)
        .where(eq(customBlock.workflowId, router.id))
      const icons = new Map(blocks.map((block) => [block.id, block.iconUrl]))
      expect(icons.get(withoutIcon)).toBeNull()
      expect(icons.get(lostIcon)).toBeNull()
      const copyKey = storageKeyOfStoredValue(icons.get(withIcon) ?? '') ?? ''
      expect(copyKey.startsWith(`workspace-logos/${targetId}/`)).toBe(true)
      const [copy] = await db
        .select({ workspaceId: workspaceFiles.workspaceId, deletedAt: workspaceFiles.deletedAt })
        .from(workspaceFiles)
        .where(eq(workspaceFiles.key, copyKey))
      expect(copy).toEqual({ workspaceId: targetId, deletedAt: null })
      expect(await targetIcons()).toHaveLength(1)
      expect(await storedTargetIcons()).toHaveLength(1)
      expect(await downloadFile({ key: copyKey, context: 'workspace-logos' })).toEqual(PNG)
    })

    it('brings its old logs with their traces, which outlive the old workspace', async () => {
      const router = await asItem()
      const executionId = generateId()
      const trace = { traceSpans: [{ id: 'span', name: 'Agent' }], finalOutput: { answer: 42 } }
      const json = JSON.stringify(trace)
      const ref = await storeExecutionTraceArchive(trace, json, Buffer.byteLength(json), {
        workspaceId: sourceId,
        workflowId: router.id,
        executionId,
        userId: leaverId,
      })
      await insertLog(router.id, {
        executionId,
        executionData: { [TRACE_STORE_REF_KEY]: ref, hasTraceSpans: true },
        startedAt: new Date(Date.now() - 60_000),
      })
      const newer = await insertLog(router.id)
      await retire()

      await move([router])
      /** Archived first: its deletion marks the trace's file deleted, and the log keeps it. */
      await archiveWorkspace(sourceId, { requestId: 'move-test', actor: { kind: 'system' } })
      await runRestamps(router)

      const logs = await db
        .select({
          executionId: workflowExecutionLogs.executionId,
          workspaceId: workflowExecutionLogs.workspaceId,
          executionData: workflowExecutionLogs.executionData,
        })
        .from(workflowExecutionLogs)
        .where(eq(workflowExecutionLogs.workflowId, router.id))
      expect(new Set(logs.map((log) => log.workspaceId))).toEqual(new Set([targetId]))
      expect(logs.map((log) => log.executionId).sort()).toEqual([executionId, newer].sort())
      const log = logs.find((candidate) => candidate.executionId === executionId)
      const read = await materializeExecutionData(log?.executionData as Record<string, unknown>, {
        workspaceId: targetId,
        workflowId: router.id,
        executionId,
      })
      expect(read).toMatchObject(trace)
      const [traceFile] = await db
        .select({ workspaceId: workspaceFiles.workspaceId, deletedAt: workspaceFiles.deletedAt })
        .from(workspaceFiles)
        .where(eq(workspaceFiles.key, ref.key ?? ''))
      expect(traceFile).toEqual({ workspaceId: targetId, deletedAt: null })
      const [value] = await db
        .select({ workspaceId: executionLargeValues.workspaceId })
        .from(executionLargeValues)
        .where(eq(executionLargeValues.key, ref.key ?? ''))
      expect(value).toEqual({ workspaceId: targetId })

      /** The same pointer on the log of another workflow's own run reads nothing. */
      const other = await insertWorkflow({ workspaceId: targetId, userId: ownerId, name: 'Other' })
      const foreign = await materializeExecutionData(
        log?.executionData as Record<string, unknown>,
        { workspaceId: targetId, workflowId: other, executionId: generateId() }
      )
      expect(foreign).not.toHaveProperty('finalOutput')
    })

    describe('rerun from a run before the move', () => {
      /** Just over the size at which a block's output is stored apart from its run. */
      const LARGE_OUTPUT_CHARS = LARGE_VALUE_THRESHOLD_BYTES + 1

      /** Runs here are not what is billed: the organization's usage limit is beside the point. */
      beforeEach(() => setEnvFlags({ isBillingEnabled: false }))

      function block(
        id: string,
        type: string,
        subBlocks: BlockState['subBlocks'] = {}
      ): BlockState {
        return {
          id,
          type,
          name: id,
          position: { x: 0, y: 0 },
          enabled: true,
          outputs: {},
          subBlocks,
        }
      }

      function fn(id: string, code: string): BlockState {
        return block(id, 'function', {
          language: { id: 'language', type: 'dropdown', value: 'javascript' },
          code: { id: 'code', type: 'code', value: code },
        })
      }

      /** Start, then `big` returning a stored value, then `tail` reading it. */
      async function insertLargeOutputWorkflow(): Promise<Item> {
        const item = await asItem()
        const saved = await saveWorkflowToNormalizedTables(item.id, {
          blocks: {
            start: block('start', 'start_trigger'),
            big: fn('big', `return 'x'.repeat(${LARGE_OUTPUT_CHARS})`),
            tail: fn('tail', 'return <big.result>.length'),
          },
          edges: [
            { id: 'start-big', source: 'start', target: 'big' },
            { id: 'big-tail', source: 'big', target: 'tail' },
          ],
          loops: {},
          parallels: {},
        })
        expect(saved.success, saved.error).toBe(true)
        return item
      }

      /**
       * Runs `operation` as the recipient in `workspaceId`, returning its result once the run's
       * log reads the status the result reported.
       */
      async function runAs<I extends { workflowId: string; executionId: string }, R>(
        operation: { execute: (args: { principal: Principal; input: I }) => Promise<R> },
        workspaceId: string,
        input: I
      ): Promise<R> {
        const result = await operation.execute({
          principal: createDelegatedPrincipal({
            subjectUserId: recipientId,
            workspaceId,
            audience: 'sim:workflows',
          }),
          input,
        })
        const status = (result as { status?: string }).status
        if (!status) return result
        const deadline = Date.now() + 10_000
        while (
          (await getWorkflowExecutionLogStatus(input.executionId, input.workflowId)) !== status
        ) {
          if (Date.now() >= deadline) throw new Error('Run did not persist its terminal log')
          await sleep(25)
        }
        return result
      }

      function runInput(item: Item) {
        return {
          workflowId: item.id,
          requestId: generateId(),
          executionId: generateId(),
          input: {},
          mode: 'sync' as const,
          requestHeaders: new Headers(),
        }
      }

      /** Runs the workflow in the old workspace, returning the run's id. */
      async function runBeforeMove(item: Item): Promise<string> {
        await grant(recipientId, sourceId, 'write')
        const input = { ...runInput(item), sample: false }
        expect(await runAs(executeManualWorkflowOperation, sourceId, input)).toMatchObject({
          ok: true,
          status: 'completed',
        })
        return input.executionId
      }

      /** Moves the workflow; the rerun then reads storage, as one in another process would. */
      async function moveAway(item: Item) {
        await retire()
        await move([item])
        await runRestamps(item)
        clearLargeValueCacheForTests()
      }

      function rerunFromTail(item: Item, sourceRunId: string) {
        return runAs(executeManualWorkflowFromBlockOperation, targetId, {
          ...runInput(item),
          blockId: 'tail',
          sourceRunId,
        })
      }

      it('reads the stored value of an archived run', async () => {
        const item = await insertLargeOutputWorkflow()
        const sourceRunId = await runBeforeMove(item)
        await moveAway(item)

        expect(await rerunFromTail(item, sourceRunId)).toMatchObject({
          ok: true,
          status: 'completed',
          output: { result: LARGE_OUTPUT_CHARS },
        })
      })

      it('reads the stored value of a run whose log keeps its data inline', async () => {
        const item = await insertLargeOutputWorkflow()
        const sourceRunId = await runBeforeMove(item)
        const [log] = await db
          .select({ id: workflowExecutionLogs.id, data: workflowExecutionLogs.executionData })
          .from(workflowExecutionLogs)
          .where(eq(workflowExecutionLogs.executionId, sourceRunId))
        const inline = await materializeExecutionData(log.data as Record<string, unknown>, {
          workspaceId: sourceId,
          workflowId: item.id,
          executionId: sourceRunId,
        })
        expect(inline).not.toHaveProperty(TRACE_STORE_REF_KEY)
        await db
          .update(workflowExecutionLogs)
          .set({ executionData: inline })
          .where(eq(workflowExecutionLogs.id, log.id))
        await moveAway(item)

        expect(await rerunFromTail(item, sourceRunId)).toMatchObject({
          ok: true,
          status: 'completed',
          output: { result: LARGE_OUTPUT_CHARS },
        })
      })

      it('keeps the stored value it read once the run before the move is gone', async () => {
        const item = await insertLargeOutputWorkflow()
        const sourceRunId = await runBeforeMove(item)
        await moveAway(item)
        expect(await rerunFromTail(item, sourceRunId)).toMatchObject({ status: 'completed' })

        const [source] = await db
          .select({ data: workflowExecutionLogs.executionData })
          .from(workflowExecutionLogs)
          .where(eq(workflowExecutionLogs.executionId, sourceRunId))
        const sourceTrace = (source.data as Record<string, { key?: string }>)[TRACE_STORE_REF_KEY]
        const [big] = await db
          .select({ key: executionLargeValues.key })
          .from(executionLargeValues)
          .where(
            and(
              eq(executionLargeValues.ownerExecutionId, sourceRunId),
              sql`${executionLargeValues.key} <> ${sourceTrace?.key ?? ''}`
            )
          )
        expect(big.key.startsWith(`execution/${sourceId}/`)).toBe(true)
        await db
          .delete(workflowExecutionLogs)
          .where(eq(workflowExecutionLogs.executionId, sourceRunId))
        /** The rerun's log keeps it through its trace, which holds the run state that names it. */
        const collectible = await db
          .select({ key: executionLargeValues.key })
          .from(executionLargeValues)
          .where(and(eq(executionLargeValues.key, big.key), unreferencedLargeValuePredicate()))
        expect(collectible).toEqual([])
      })

      it('never reads a value that another workspace keeps under the same workflow and run', async () => {
        const item = await asItem({ workspaceId: targetId })
        const sourceRunId = generateId()
        const elsewhere = await insertWorkspace()
        const value = { secret: 'elsewhere' }
        const json = JSON.stringify(value)
        const ref = await storeLargeValue(value, json, Buffer.byteLength(json), {
          workspaceId: elsewhere,
          workflowId: item.id,
          executionId: sourceRunId,
          userId: ownerId,
        })

        await expect(
          materializeLargeValueRef(ref, {
            workspaceId: targetId,
            workflowId: item.id,
            executionId: generateId(),
            largeValueExecutionIds: [sourceRunId],
          })
        ).rejects.toThrow('Large execution value is not available in this execution.')
      })
    })

    it('leaves a value another workspace keeps under the same run id where it is', async () => {
      const router = await asItem()
      const executionId = await insertLog(router.id)
      const elsewhere = await insertWorkspace()
      const value = { owner: 'elsewhere' }
      const json = JSON.stringify(value)
      const ref = await storeLargeValue(value, json, Buffer.byteLength(json), {
        workspaceId: elsewhere,
        workflowId: await insertWorkflow({ workspaceId: elsewhere }),
        executionId,
        userId: ownerId,
      })
      await retire()

      await move([router])
      await runRestamps(router)

      const [row] = await db
        .select({ workspaceId: executionLargeValues.workspaceId })
        .from(executionLargeValues)
        .where(eq(executionLargeValues.key, ref.key ?? ''))
      expect(row).toEqual({ workspaceId: elsewhere })
    })

    it('leaves the files of old runs to the old workspace', async () => {
      const router = await asItem()
      const executionId = await insertLog(router.id)
      const key = `execution/${sourceId}/${router.id}/${executionId}/output.txt`
      await uploadFile({
        file: Buffer.from('run output'),
        fileName: key,
        contentType: 'text/plain',
        context: 'execution',
        preserveKey: true,
        customKey: key,
        metadata: { workspaceId: sourceId, userId: leaverId, originalName: 'output.txt' },
      })
      await retire()

      await move([router])
      await runRestamps(router)

      expect(await verifyFileAccess(key, readerId, undefined, 'execution')).toBe(true)
      expect(await verifyFileAccess(key, recipientId, undefined, 'execution')).toBe(false)
    })

    it('cancels its paused runs for good, and waits for a running one', async () => {
      const paused = await asItem()
      const pausedRun = await insertLog(paused.id, { status: 'pending' })
      const pausedId = generateId()
      await db.insert(pausedExecutions).values({
        id: pausedId,
        workflowId: paused.id,
        executionId: pausedRun,
        executionSnapshot: { snapshot: '{}', triggerIds: [] },
        pausePoints: {
          approval: { contextId: 'approval', pauseKind: 'human', resumeStatus: 'paused' },
        },
        totalPauseCount: 1,
        nextResumeAt: new Date(Date.now() + 60_000),
      })
      await db.insert(resumeQueue).values({
        id: generateId(),
        pausedExecutionId: pausedId,
        parentExecutionId: pausedRun,
        newExecutionId: generateId(),
        contextId: 'approval',
      })
      const running = await asItem({ name: 'Busy' })
      await insertLog(running.id, { status: 'running' })
      await retire()

      expect(await refusal([paused, running])).toEqual([blocked(running, 'busy')])
      await move([paused])

      const [pause] = await db
        .select({ status: pausedExecutions.status, nextResumeAt: pausedExecutions.nextResumeAt })
        .from(pausedExecutions)
        .where(eq(pausedExecutions.id, pausedId))
      expect(pause).toEqual({ status: 'cancelled', nextResumeAt: null })
      const [queued] = await db
        .select({ status: resumeQueue.status })
        .from(resumeQueue)
        .where(eq(resumeQueue.pausedExecutionId, pausedId))
      expect(queued).toEqual({ status: 'failed' })
      const [log] = await db
        .select({ status: workflowExecutionLogs.status })
        .from(workflowExecutionLogs)
        .where(eq(workflowExecutionLogs.executionId, pausedRun))
      expect(log).toEqual({ status: 'cancelled' })
      await expect(
        PauseResumeManager.enqueueOrStartResume({
          executionId: pausedRun,
          workflowId: paused.id,
          contextId: 'approval',
          resumeInput: {},
          userId: ownerId,
        })
      ).rejects.toMatchObject({ statusCode: 409 })
    })

    it('refuses a run queued before it moved, which bills the old workspace', async () => {
      const router = await asItem()
      await retire()
      const billingAttribution = await resolveBillingAttribution({
        actorUserId: ownerId,
        workspaceId: sourceId,
      })

      await move([router])

      const queued = await preprocessExecution({
        workflowId: router.id,
        userId: leaverId,
        triggerType: 'webhook',
        executionId: generateId(),
        requestId: 'move-test',
        checkRateLimit: false,
        checkDeployment: false,
        skipUsageLimits: true,
        skipConcurrencyReservation: true,
        logPreprocessingErrors: false,
        workspaceId: sourceId,
        billingAttribution,
      })
      expect(queued).toMatchObject({ success: false, error: { code: 'WORKFLOW_MOVED' } })
      expect(
        await db
          .select()
          .from(workflowExecutionLogs)
          .where(eq(workflowExecutionLogs.workflowId, router.id))
      ).toEqual([])
    })

    it('refuses a queued run whose workflow moves while it is admitted, even once the old workspace is back', async () => {
      const router = await asItem()
      await retire()
      const billingAttribution = await resolveBillingAttribution({
        actorUserId: ownerId,
        workspaceId: sourceId,
      })
      admission.afterWorkflowRead = async () => {
        await move([router])
        await db.update(workspace).set({ retiredAt: null }).where(eq(workspace.id, sourceId))
      }

      const queued = await preprocessExecution({
        workflowId: router.id,
        userId: leaverId,
        triggerType: 'webhook',
        executionId: generateId(),
        requestId: 'move-test',
        checkRateLimit: false,
        checkDeployment: false,
        skipUsageLimits: true,
        skipConcurrencyReservation: true,
        logPreprocessingErrors: false,
        workspaceId: sourceId,
        billingAttribution,
      })

      expect(await workspaceOf(router)).toBe(targetId)
      expect(queued).toMatchObject({ success: false, error: { code: 'WORKFLOW_MOVED' } })
    })

    describe('dependencies', () => {
      it('names each one left behind, in the draft, nested in a tool, in the live version, or typed by hand', async () => {
        const table = await insertTable([], 'contacts')
        const base = await insertKnowledgeBase({ name: 'Playbooks' })
        const nestedBase = await insertKnowledgeBase({ name: 'Nested' })
        const liveBase = await insertKnowledgeBase({ name: 'Live only' })
        const child = await asItem({ name: 'Child' })
        const typedTable = await insertTable([], 'typed')
        const image = await upload('png', 'logo.png', 'image/png')
        await db.insert(workspaceEnvironment).values({
          id: generateId(),
          workspaceId: sourceId,
          variables: { CRM_KEY: (await encryptSecret('x')).encrypted, SHARED: 'x' },
        })
        await db.insert(workspaceEnvironment).values({
          id: generateId(),
          workspaceId: targetId,
          variables: { SHARED: 'x' },
        })
        const router = await asItem()
        await addBlock(router.id, 'kb', 'knowledge', {
          operation: 'search',
          knowledgeBaseSelector: base.id,
        })
        await addBlock(router.id, 'child', 'workflow', { workflowId: child.id })
        await addBlock(router.id, 'api', 'api', { url: 'https://crm/{{CRM_KEY}}/{{SHARED}}' })
        await addBlock(router.id, 'agent', 'agent', {
          model: 'gpt-4o',
          tools: [
            {
              type: 'knowledge_search',
              usageControl: 'auto',
              params: { knowledgeBaseId: nestedBase.id },
            },
          ],
        })
        await addBlock(router.id, 'typed', 'function', {
          note: `${typedTable.id}, ${table.id}`,
        })
        await addBlock(router.id, 'upload', 'file', {
          inputMethod: 'upload',
          file: [{ key: image.key, name: 'logo.png', path: `/api/files/serve/${image.key}` }],
        })
        await deploy(router.id, {
          live: {
            id: 'live',
            type: 'knowledge',
            name: 'live',
            position: { x: 0, y: 0 },
            outputs: {},
            enabled: true,
            subBlocks: {
              operation: { id: 'operation', type: 'dropdown', value: 'search' },
              knowledgeBaseSelector: {
                id: 'knowledgeBaseSelector',
                type: 'knowledge-base-selector',
                value: liveBase.id,
              },
            },
          },
        })
        await retire()

        const [refused] = await refusal([router])
        expect(refused).toMatchObject({ reason: 'missing_dependency', clearable: false })
        expect(new Set(refused.missing.map(({ kind, id }) => `${kind}:${id}`))).toEqual(
          new Set([
            `table:${table.id}`,
            `table:${typedTable.id}`,
            `knowledge_base:${base.id}`,
            `knowledge_base:${nestedBase.id}`,
            `knowledge_base:${liveBase.id}`,
            `workflow:${child.id}`,
            `file:${image.id}`,
            'environment_variable:CRM_KEY',
          ])
        )

        await db
          .insert(workspaceEnvironment)
          .values({
            id: generateId(),
            workspaceId: targetId,
            variables: { SHARED: 'x', CRM_KEY: 'y' },
          })
          .onConflictDoUpdate({
            target: [workspaceEnvironment.workspaceId],
            set: { variables: { SHARED: 'x', CRM_KEY: 'y' } },
          })
        const together = [router, table, typedTable, base, nestedBase, liveBase, child, image]
        await move(together)
        for (const item of together) expect(await workspaceOf(item)).toBe(targetId)
      })

      it('names the base of a document it uses, but not of one that was archived', async () => {
        const base = await insertKnowledgeBase({ name: 'Playbooks' })
        const insertDocument = async (archivedAt: Date | null) => {
          const id = generateId()
          await db.insert(document).values({
            id,
            knowledgeBaseId: base.id,
            filename: 'playbook.txt',
            fileUrl: '/api/files/serve/kb/playbook.txt',
            fileSize: 0,
            mimeType: 'text/plain',
            archivedAt,
          })
          return id
        }
        const live = await insertDocument(null)
        const archived = await insertDocument(new Date())
        const usesLive = await asItem({ name: 'Uses live' })
        await addBlock(usesLive.id, 'typed', 'function', { note: live })
        const usesArchived = await asItem({ name: 'Uses archived' })
        await addBlock(usesArchived.id, 'typed', 'function', { note: archived })
        await retire()

        const [refused] = await refusal([usesLive])
        expect(refused.missing).toEqual([
          expect.objectContaining({ kind: 'knowledge_base', id: base.id }),
        ])
        await move([usesArchived])
        expect(await workspaceOf(usesArchived)).toBe(targetId)
      })

      it('ignores an id left in a field the block does not run', async () => {
        const used = await insertKnowledgeBase({ name: 'Used' })
        const stale = await insertKnowledgeBase({ name: 'Stale' })
        const router = await asItem()
        /** The basic selector runs; the advanced id beside it is the idle half of the pair. */
        await addBlock(router.id, 'kb', 'knowledge', {
          operation: 'search',
          knowledgeBaseSelector: used.id,
          manualKnowledgeBaseId: stale.id,
        })
        await retire()

        await move([router, used])
        expect(await workspaceOf(router)).toBe(targetId)
      })

      it('checks every id of a request whose workflows name more than one statement can bind', async () => {
        const workflows: Item[] = []
        for (let index = 0; index < 4; index++) {
          const item = await asItem({ name: `Bulk ${index}` })
          const tokens = Array.from(
            { length: 19_000 },
            (_, token) => `token-${index}-${token}-${generateShortId(4)}`
          )
          await addBlock(item.id, 'note', 'function', { note: tokens.join(',') })
          workflows.push(item)
        }
        const table = await insertTable()
        await addBlock(workflows[3].id, 'uses', 'function', { note: table.id })
        await retire()

        expect(await refusal(workflows)).toEqual([
          blocked(workflows[3], 'missing_dependency', [
            { kind: 'table', id: table.id, name: 'leads' },
          ]),
        ])
      })

      it('lets a table move with the workflow its column runs', async () => {
        const router = await asItem()
        const table = await insertTable([
          { id: 'group-router', workflowId: router.id, outputs: [] },
        ])
        await retire()

        expect(await refusal([table])).toEqual([
          blocked(table, 'missing_dependency', [
            { kind: 'workflow', id: router.id, name: 'Lead router' },
          ]),
        ])
        await move([table, router])
        expect([await workspaceOf(table), await workspaceOf(router)]).toEqual([targetId, targetId])
      })
    })

    describe('without its accounts', () => {
      it('moves only on request, clears them from the draft and the live version, and lists them', async () => {
        const credentialId = await insertCredential({ workspaceId: sourceId })
        const slack = {
          operation: 'send',
          authMethod: 'oauth',
          credential: credentialId,
        }
        const router = await asItem()
        await addBlock(router.id, 'slack', 'slack', slack)
        const versionId = await deploy(router.id, {
          slack: {
            id: 'slack',
            type: 'slack',
            name: 'slack',
            position: { x: 0, y: 0 },
            outputs: {},
            enabled: true,
            subBlocks: Object.fromEntries(
              Object.entries(slack).map(([key, value]) => [
                key,
                { id: key, type: 'short-input', value },
              ])
            ),
          },
        })
        await retire()

        expect(await refusal([router])).toEqual([
          expect.objectContaining({
            reason: 'missing_dependency',
            clearable: true,
            missing: [{ kind: 'credential', id: credentialId, name: 'Team wiki' }],
          }),
        ])
        const moved = await move([router], targetId, true)

        expect(moved.items[0].clearedCredentials).toEqual([{ id: credentialId, name: 'Team wiki' }])
        const [block] = await db
          .select({ subBlocks: workflowBlocks.subBlocks })
          .from(workflowBlocks)
          .where(eq(workflowBlocks.workflowId, router.id))
        expect(JSON.stringify(block.subBlocks)).not.toContain(credentialId)
        const [version] = await db
          .select({ state: workflowDeploymentVersion.state })
          .from(workflowDeploymentVersion)
          .where(eq(workflowDeploymentVersion.id, versionId))
        expect(JSON.stringify(version.state)).not.toContain(credentialId)
        /** A repeated request answers as the first did. */
        expect((await move([router], targetId, true)).items).toEqual(moved.items)
      })

      it('keeps a block type’s own secrets sealed in a draft it clears', async () => {
        const credentialId = await insertCredential({ workspaceId: sourceId })
        const router = await asItem()
        /** A secret of this block type alone, which the column cannot tell from plain text. */
        await addBlock(router.id, 'algolia', 'algolia', {
          credential: credentialId,
          applicationId: 'typed-application-id',
        })
        await retire()

        await move([router], targetId, true)

        const [stored] = await db.execute<{ secret: string; credential: string }>(sql`
          SELECT sub_blocks->'applicationId'->>'value' AS secret,
            sub_blocks->'credential'->>'value' AS credential
          FROM ${workflowBlocks} WHERE workflow_id = ${router.id}`)
        expect(stored.credential).toBe('')
        expect(isSealed(stored.secret)).toBe(true)
      })

      it('is not offered for an account typed by hand, or beside anything else left behind', async () => {
        const credentialId = await insertCredential({ workspaceId: sourceId })
        const typed = await asItem({ name: 'Typed' })
        await addBlock(typed.id, 'fn', 'function', { note: credentialId })
        const mixed = await asItem({ name: 'Mixed' })
        const table = await insertTable()
        await addBlock(mixed.id, 'slack', 'slack', {
          operation: 'send',
          authMethod: 'oauth',
          credential: credentialId,
        })
        await addBlock(mixed.id, 'fn', 'function', { note: table.id })
        await retire()

        const refused = await refusal([typed, mixed], targetId, true)
        expect(refused).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: typed.id, clearable: false }),
            expect.objectContaining({ id: mixed.id, clearable: false }),
          ])
        )
        expect([await workspaceOf(typed), await workspaceOf(mixed)]).toEqual([sourceId, sourceId])
      })

      it('lets a knowledge base move with its connector’s account cleared, which stops its syncs', async () => {
        const base = await insertKnowledgeBase()
        const credentialId = await insertCredential({ workspaceId: sourceId })
        const connectorId = await insertConnector(base, {
          credentialId,
          status: 'active',
          nextSyncAt: new Date(),
        })
        await db.insert(pinnedItem).values({
          id: generateId(),
          userId: readerId,
          workspaceId: sourceId,
          resourceType: 'knowledge_base',
          resourceId: base.id,
        })
        await retire()

        expect(await refusal([base])).toEqual([
          expect.objectContaining({ reason: 'missing_dependency', clearable: true }),
        ])
        const moved = await move([base], targetId, true)

        expect(moved.items[0].clearedCredentials).toEqual([{ id: credentialId, name: 'Team wiki' }])
        const [connector] = await db
          .select({
            credentialId: knowledgeConnector.credentialId,
            status: knowledgeConnector.status,
            nextSyncAt: knowledgeConnector.nextSyncAt,
          })
          .from(knowledgeConnector)
          .where(eq(knowledgeConnector.id, connectorId))
        expect(connector).toEqual({ credentialId: null, status: 'error', nextSyncAt: null })
        expect(await db.$count(pinnedItem, eq(pinnedItem.resourceId, base.id))).toBe(0)
      })
    })

    it('marks the activity of both workspaces for recounting, hour by hour', async () => {
      const router = await asItem()
      const startedAt = new Date('2026-03-04T05:06:07.000Z')
      await insertLog(router.id, { startedAt })
      await retire()
      const inserted = await db
        .insert(activityRollupState)
        .values({ id: 'workflow', version: 1, maintainedAt: new Date() })
        .onConflictDoNothing()
        .returning({ id: activityRollupState.id })
      try {
        await move([router])
        await runRestamps(router)
        const marks = await db
          .select({
            workspaceId: activityRollupDirty.workspaceId,
            bucket: activityRollupDirty.bucketStart,
          })
          .from(activityRollupDirty)
          .where(inArray(activityRollupDirty.workspaceId, [sourceId, targetId]))
        expect(
          new Set(marks.map((mark) => `${mark.workspaceId}@${mark.bucket.toISOString()}`))
        ).toEqual(
          new Set([`${sourceId}@2026-03-04T05:00:00.000Z`, `${targetId}@2026-03-04T05:00:00.000Z`])
        )
      } finally {
        if (inserted.length > 0)
          await db.delete(activityRollupState).where(eq(activityRollupState.id, 'workflow'))
        await db
          .delete(activityRollupDirty)
          .where(inArray(activityRollupDirty.workspaceId, [sourceId, targetId]))
      }
    })
  })

  describe('a request', () => {
    it('moves nothing when one of its items cannot move', async () => {
      const file = await upload('text', 'notes.txt')
      const base = await insertKnowledgeBase()
      const unknown = { kind: 'file' as const, id: generateId() }
      const targetFile = { kind: 'file' as const, id: generateId() }
      await db.insert(workspaceFiles).values({
        id: targetFile.id,
        key: `workspace/${targetId}/${targetFile.id}`,
        userId: ownerId,
        workspaceId: targetId,
        context: 'workspace',
        originalName: 'already there.txt',
        contentType: 'text/plain',
        sizeBytes: 1,
      })
      await retire()

      expect(await refusal([file, base, unknown, targetFile])).toEqual([
        { ...unknown, name: null, reason: 'not_found', missing: [], clearable: false },
        { ...targetFile, name: null, reason: 'not_found', missing: [], clearable: false },
      ])
      expect([await workspaceOf(file), await workspaceOf(base)]).toEqual([sourceId, sourceId])
      expect(await outcomes()).toEqual([])
      expect(auditMockFns.mockRecordAudit).not.toHaveBeenCalled()
    })

    it('can be repeated, even once the old workspace is deleted, and moves nothing twice', async () => {
      const file = await upload('text', 'notes.txt')
      const base = await insertKnowledgeBase()
      await retire()
      const first = await move([file, base])
      auditMockFns.mockRecordAudit.mockClear()

      expect((await move([file, base])).items).toEqual(first.items)
      await archiveWorkspace(sourceId, { requestId: 'test', actor: { kind: 'system' } })
      expect((await move([file, base])).items).toEqual(first.items)

      expect(await workspaceOf(file)).toBe(targetId)
      expect(auditMockFns.mockRecordAudit).not.toHaveBeenCalled()
      expect((await ledgers())[targetId]).toEqual({ ledger: 4, stored: 4 })
      const elsewhere = await insertWorkspace()
      expect(await refusal([file], elsewhere)).toEqual([blocked(file, 'already_moved')])
    })

    it('numbers a name the destination or the request already uses', async () => {
      const taken = await upload('a', 'plan.txt')
      const base = await insertKnowledgeBase()
      await retire()
      await move([taken, base])
      const secondSource = await insertWorkspace({ ownerId: leaverId })
      sourceId = secondSource
      const again = await upload('b', 'plan.txt')
      const sameBase = await insertKnowledgeBase()
      await retire()

      expect((await move([again, sameBase])).items).toEqual([
        { kind: 'file', id: again.id, name: 'plan (2).txt', clearedCredentials: [] },
        {
          kind: 'knowledge_base',
          id: sameBase.id,
          name: 'Playbooks (2)',
          clearedCredentials: [],
        },
      ])
    })

    it('is recorded in the report, and deleting the old workspace leaves the record and the item', async () => {
      const file = await upload('text', 'notes.txt')
      const left = await upload('text', 'left.txt')
      await retire()
      await move([file])
      await archiveWorkspace(sourceId, { requestId: 'test', actor: { kind: 'system' } })

      const report = await listRetiredWorkspaceReportItems.execute({
        principal: asOwner(),
        input: { organizationId, workspaceId: sourceId, kind: 'file', sortOrder: 'asc', limit: 50 },
      })
      expect(report.data).toMatchObject([
        { id: left.id, status: 'deleted', movedTo: null },
        { id: file.id, status: 'moved', movedTo: { workspaceId: targetId } },
      ])
      expect((await open(file.key, recipientId)).status).toBe(200)
    })
  })

  describe('racing another change', () => {
    /**
     * Runs `first` up to its commit, starts `second`, waits until it is blocked behind `first`,
     * and lets both finish.
     */
    async function inOrder(
      first: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<unknown>,
      second: () => Promise<unknown>
    ) {
      const ready = createDeferred<number>()
      const release = createDeferred<void>()
      const holder = db.transaction(async (tx) => {
        await first(tx)
        const [{ pid }] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
        ready.resolve(pid)
        await release.promise
      })
      const pid = await ready.promise
      const settled = Promise.allSettled([second()])
      try {
        await expect
          .poll(
            async () =>
              (
                await db.execute(
                  sql`SELECT 1 FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))`
                )
              ).length,
            { timeout: 5_000 }
          )
          .toBeGreaterThan(0)
      } finally {
        release.resolve()
        await holder
      }
      const [result] = await settled
      return result
    }

    it('refuses a workflow whose paused run was resumed while the move waited for it', async () => {
      const workflowId = await insertWorkflow()
      const snapshotId = generateId()
      await db.insert(workflowExecutionSnapshots).values({
        id: snapshotId,
        workflowId,
        stateHash: snapshotId,
        stateData: { blocks: {}, edges: [], loops: {}, parallels: {} },
      })
      const executionId = generateId()
      await db.insert(workflowExecutionLogs).values({
        id: generateId(),
        workflowId,
        workspaceId: sourceId,
        executionId,
        stateSnapshotId: snapshotId,
        level: 'info',
        status: 'pending',
        trigger: 'api',
        startedAt: new Date(),
      })
      const pausedId = generateId()
      await db.insert(pausedExecutions).values({
        id: pausedId,
        workflowId,
        executionId,
        executionSnapshot: { snapshot: '{}', triggerIds: [] },
        pausePoints: { approval: { contextId: 'approval', pauseKind: 'human' } },
        totalPauseCount: 1,
      })
      await retire()

      /** Resume admission locks the pause, then claims a resume of it. */
      const result = await inOrder(
        async (tx) => {
          await tx
            .select({ id: pausedExecutions.id })
            .from(pausedExecutions)
            .where(eq(pausedExecutions.id, pausedId))
            .for('update')
          await tx.insert(resumeQueue).values({
            id: generateId(),
            pausedExecutionId: pausedId,
            parentExecutionId: executionId,
            newExecutionId: generateId(),
            contextId: 'approval',
            status: 'claimed',
            claimedAt: new Date(),
          })
        },
        () => move([{ kind: 'workflow', id: workflowId }])
      )

      expect(result).toMatchObject({
        status: 'rejected',
        reason: { details: { items: [expect.objectContaining({ reason: 'busy' })] } },
      })
      const [pause] = await db
        .select({ status: pausedExecutions.status })
        .from(pausedExecutions)
        .where(eq(pausedExecutions.id, pausedId))
      expect(pause).toEqual({ status: 'paused' })
      expect(await workspaceOf({ kind: 'workflow', id: workflowId })).toBe(sourceId)
    })

    it('claims no job in the old workspace once a move of the table is under way', async () => {
      const table = await insertTable()
      const result = await inOrder(
        (tx) =>
          tx
            .update(userTableDefinitions)
            .set({ workspaceId: targetId })
            .where(eq(userTableDefinitions.id, table.id)),
        () => markTableJobRunningInWorkspace(table.id, sourceId, generateId(), 'import')
      )
      expect(result).toEqual({ status: 'fulfilled', value: false })
      expect(await db.$count(tableJobs, eq(tableJobs.tableId, table.id))).toBe(0)
    })

    it('moves nothing once the member’s return has restored the workspace', async () => {
      const file = await upload('text', 'notes.txt')
      await retire()
      const result = await inOrder(
        (tx) => tx.update(workspace).set({ retiredAt: null }).where(eq(workspace.id, sourceId)),
        () => move([file])
      )
      expect(result).toMatchObject({ status: 'rejected', reason: { code: 'not_found' } })
      expect(await workspaceOf(file)).toBe(sourceId)
    })

    it('moves nothing into a workspace that was retired meanwhile', async () => {
      const file = await upload('text', 'notes.txt')
      await retire()
      const result = await inOrder(
        (tx) =>
          tx
            .update(workspace)
            .set({ retiredAt: sql`now()` })
            .where(eq(workspace.id, targetId)),
        () => move([file])
      )
      expect(result).toMatchObject({ status: 'rejected', reason: { code: 'validation' } })
      expect(await workspaceOf(file)).toBe(sourceId)
    })

    it('asks for a retry when its name is taken in the destination meanwhile', async () => {
      const base = await insertKnowledgeBase()
      await retire()
      const result = await inOrder(
        (tx) =>
          tx.insert(knowledgeBase).values({
            id: generateId(),
            userId: ownerId,
            workspaceId: targetId,
            name: 'Playbooks',
          }),
        () => move([base])
      )
      expect(result).toMatchObject({ status: 'rejected', reason: { code: 'conflict' } })
      expect((await move([base])).items[0].name).toBe('Playbooks (2)')
    })

    it('settles against a deletion, a return and a second move without a deadlock', async () => {
      const elsewhere = await insertWorkspace()
      const base = await insertKnowledgeBase()
      const file = await upload('text', 'notes.txt')
      const table = await insertTable()
      await db
        .insert(member)
        .values({ id: generateId(), userId: leaverId, organizationId, role: 'member' })
      await retire()

      const settled = await Promise.allSettled([
        move([base, file, table]),
        archiveWorkspace(sourceId, {
          requestId: 'test',
          actor: { kind: 'system' },
          retiredBefore: new Date(Date.now() + 60_000),
        }),
        move([table, file, base], elsewhere),
        restoreMemberWorkspace({ organizationId, userId: leaverId }),
      ])

      for (const result of settled) {
        if (result.status === 'rejected')
          expect(result.reason).toMatchObject({ code: expect.stringMatching(/conflict|not_found/) })
      }
      const places = [await workspaceOf(base), await workspaceOf(file), await workspaceOf(table)]
      expect(new Set(places).size).toBe(1)
      const recorded = await outcomes()
      const moved = recorded.filter((row) => row.outcome === 'moved')
      expect(moved.every((row) => row.targetWorkspaceId === places[0])).toBe(true)
      expect(moved.length).toBe(places[0] === sourceId ? 0 : 3)
    })
  })

  describe('through the API', () => {
    async function call(scopes: ('retired-workspaces:read' | 'retired-workspaces:write')[]) {
      const key = generateOrganizationApiKey()
      const id = generateId()
      await db.insert(organizationApiKey).values({
        id,
        organizationId,
        name: `Move ${generateShortId(8)}`,
        keyHash: hashApiKey(key),
        displayKey: 'sim_org_...',
        scopes,
      })
      return {
        id,
        post: async (body: object, workspaceId = sourceId) => {
          const response = await moveRoute(
            new NextRequest(
              `http://localhost:3000/api/v2/organizations/${organizationId}/retired-workspaces/${workspaceId}/move`,
              {
                method: 'POST',
                headers: {
                  'x-api-key': key,
                  'x-forwarded-for': '127.0.0.1',
                  'content-type': 'application/json',
                },
                body: JSON.stringify(body),
              }
            ),
            { params: Promise.resolve({ organizationId, workspaceId }) }
          )
          return { status: response.status, body: await response.json() }
        },
      }
    }

    it('lets a key with the write scope move items and names everything a refusal lacks', async () => {
      const image = await upload('png', 'chart.png', 'image/png')
      const file = await upload(
        `![chart](/api/files/view/${image.id})`,
        'report.md',
        'text/markdown'
      )
      await retire()
      const { id, post } = await call(['retired-workspaces:write'])
      const items = [{ kind: 'file', id: file.id }]

      expect(await post({ targetWorkspaceId: targetId, items })).toMatchObject({
        status: 409,
        body: {
          error: {
            code: 'CONFLICT',
            details: {
              code: 'RETIRED_ITEMS_NOT_MOVABLE',
              items: [
                {
                  ...items[0],
                  name: 'report.md',
                  reason: 'missing_dependency',
                  missing: [{ kind: 'file', id: image.id, name: 'chart.png' }],
                },
              ],
            },
          },
        },
      })
      const both = [...items, { kind: 'file', id: image.id }]
      expect(await post({ targetWorkspaceId: targetId, items: both })).toMatchObject({
        status: 200,
        body: { data: { workspaceId: sourceId, targetWorkspaceId: targetId } },
      })
      expect(await outcomes()).toMatchObject([
        { actorKind: 'organization_api_key', actorId: id },
        { actorKind: 'organization_api_key', actorId: id },
      ])
    })

    it('refuses a key that can only read, and an ordinary member', async () => {
      const file = await upload('text', 'notes.txt')
      await retire()
      const { post } = await call(['retired-workspaces:read'])
      const refused = await post({
        targetWorkspaceId: targetId,
        items: [{ kind: 'file', id: file.id }],
      })
      /** A key without the scope is told nothing, as for every organization endpoint. */
      expect(refused.status).toBe(404)
      await expect(
        moveRetiredWorkspaceItems.execute({
          principal: { kind: 'session', userId: recipientId, sessionId: generateId() },
          input: {
            organizationId,
            workspaceId: sourceId,
            targetWorkspaceId: targetId,
            items: [{ kind: 'file', id: file.id }],
          },
        })
      ).rejects.toMatchObject({ code: 'forbidden' })
      expect(await workspaceOf(file)).toBe(sourceId)
    })

    it('never reaches a workspace of another organization, retired or not', async () => {
      const file = await upload('text', 'notes.txt')
      const base = await insertKnowledgeBase()
      const [otherOwnerId] = await insertUsers(1)
      const otherOrganizationId = await insertOrganization(otherOwnerId)
      const foreign = await insertWorkspace({ organizationId: otherOrganizationId })
      const archived = await insertWorkspace({ archivedAt: new Date() })
      await retire()
      const { post } = await call(['retired-workspaces:write'])
      const items = [
        { kind: 'file', id: file.id },
        { kind: 'knowledge_base', id: base.id },
      ]
      for (const targetWorkspaceId of [foreign, archived, sourceId, generateId()]) {
        expect((await post({ targetWorkspaceId, items })).status).toBe(400)
      }
      const foreignRetired = await insertWorkspace({
        organizationId: otherOrganizationId,
        retiredAt: new Date(),
      })
      for (const workspaceId of [targetId, foreignRetired]) {
        expect((await post({ targetWorkspaceId: targetId, items }, workspaceId)).status).toBe(404)
      }
      expect([await workspaceOf(file), await workspaceOf(base)]).toEqual([sourceId, sourceId])
    })
  })
})
