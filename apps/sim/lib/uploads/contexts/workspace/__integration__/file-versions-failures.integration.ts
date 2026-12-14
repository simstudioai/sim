import { db } from '@sim/db'
import {
  outboxEvent,
  workflowTest,
  workspace,
  workspaceFileSecretProvenance,
  workspaceFiles,
} from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { and, eq, sql } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'

const fixtureStorage = vi.hoisted(() => ({ root: '' }))
vi.mock('@/lib/uploads/core/setup.server', () => ({
  get UPLOAD_DIR_SERVER() {
    return fixtureStorage.root
  },
}))

import * as storageBilling from '@/lib/billing/storage'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { encryptSecret } from '@/lib/core/security/encryption'
import {
  objectExists,
  readVersionBytes,
  seedFile,
  useFileVersionFixtures,
  versionRows,
} from '@/lib/uploads/contexts/workspace/__integration__/file-versions.test-helpers'
import { handoffFileCreatorsInTx } from '@/lib/uploads/contexts/workspace/creator-handoff'
import {
  createOwnedWorkspaceFile,
  fetchWorkspaceFileBuffer,
  getWorkspaceFile,
  updateWorkspaceFileContent,
  uploadWorkspaceFile,
} from '@/lib/uploads/contexts/workspace/file-manager'
import { WORKSPACE_FILE_STORAGE_CLEANUP_OUTBOX_EVENT } from '@/lib/uploads/contexts/workspace/file-outbox-events'
import { replaceWorkspaceFileSecretProvenanceInTx } from '@/lib/uploads/contexts/workspace/file-secret-provenance'
import * as storageCleanup from '@/lib/uploads/contexts/workspace/file-storage-cleanup-outbox'
import { queryWorkspaceFileVersions } from '@/lib/uploads/contexts/workspace/file-version-store'
import * as storageService from '@/lib/uploads/core/storage-service'
import { revertWorkspaceFileVersion } from '@/lib/workspace-files/application/file-versions'

describe('workspace file version history in PostgreSQL', () => {
  useFileVersionFixtures(fixtureStorage)

  it.each([
    { phase: 'upload', deleteUnavailable: false },
    { phase: 'content', deleteUnavailable: false },
    { phase: 'storage', deleteUnavailable: false },
    { phase: 'content', deleteUnavailable: true },
  ] as const)(
    'preserves the original $phase failure and cleans uncommitted bytes when possible (delete unavailable=$deleteUnavailable)',
    async ({ phase, deleteUnavailable }) => {
      const fixture = await seedFile('original')
      const operationError = new OrchestrationError('conflict', 'Staged operation failed')
      const deleteFailure = deleteUnavailable
        ? vi
            .spyOn(storageService, 'deleteFile')
            .mockRejectedValueOnce(new Error('Storage unavailable'))
        : null
      const enqueue = storageCleanup.enqueueWorkspaceFileStorageCleanups
      const enqueueFailure = vi
        .spyOn(storageCleanup, 'enqueueWorkspaceFileStorageCleanups')
        .mockImplementation((executor, ...args) =>
          executor === db
            ? Promise.reject(new Error('Cleanup database unavailable'))
            : enqueue(executor, ...args)
        )
      const upload = storageService.uploadFile
      let stagedKey = ''
      const uploadFailure = vi
        .spyOn(storageService, 'uploadFile')
        .mockImplementation(async (args) => {
          const result = await upload(args)
          stagedKey = result.key
          if (phase === 'storage') throw operationError
          return result
        })
      const accountingFailure =
        phase === 'storage'
          ? null
          : vi
              .spyOn(storageBilling, 'prepareFileAccountingInTx')
              .mockRejectedValueOnce(operationError)
      try {
        const operation =
          phase === 'content'
            ? updateWorkspaceFileContent(
                fixture.workspaceId,
                fixture.fileId,
                fixture.aliceId,
                Buffer.from('replacement with more bytes'),
                undefined,
                { version: { source: 'api', authorUserId: fixture.aliceId } }
              )
            : uploadWorkspaceFile(
                fixture.workspaceId,
                fixture.aliceId,
                Buffer.from('new upload'),
                'failed.txt',
                'text/plain',
                { notifyWorkspaceChange: false }
              )
        await expect(operation).rejects.toBe(operationError)
      } finally {
        deleteFailure?.mockRestore()
        accountingFailure?.mockRestore()
        uploadFailure.mockRestore()
        enqueueFailure.mockRestore()
      }
      expect(stagedKey).not.toBe('')
      expect(await objectExists(stagedKey)).toBe(deleteUnavailable)
      const retained = await getWorkspaceFile(fixture.workspaceId, fixture.fileId)
      if (!retained) throw new Error('file missing')
      expect((await fetchWorkspaceFileBuffer(retained, { maxBytes: 1024 })).toString()).toBe(
        'original'
      )
      expect(
        await db
          .select({ id: workspaceFiles.id })
          .from(workspaceFiles)
          .where(eq(workspaceFiles.key, stagedKey))
      ).toEqual([])
    }
  )

  it.each(['upload', 'content'] as const)(
    'cleans staged %s bytes when PostgreSQL rejects COMMIT after the callback completes',
    async (operation) => {
      const fixture = await seedFile('original')
      const [before] = await db
        .select()
        .from(workspace)
        .where(eq(workspace.id, fixture.workspaceId))
      const triggerName = sql.identifier(`reject_commit_${generateId().replaceAll('-', '')}`)
      await db.execute(sql`CREATE FUNCTION ${triggerName}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.workspace_id = TG_ARGV[0] THEN
            RAISE EXCEPTION 'Deferred file constraint rejected COMMIT' USING ERRCODE = '23514';
          END IF;
          RETURN NEW;
        END;
      $$`)
      await db.execute(sql`CREATE CONSTRAINT TRIGGER ${triggerName}
        AFTER INSERT OR UPDATE ON ${workspaceFiles} DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION ${triggerName}(${sql.raw(`'${fixture.workspaceId}'`)})`)
      const transaction = db.transaction.bind(db)
      let callbackCompleted = false
      const observeCallback = vi
        .spyOn(db, 'transaction')
        .mockImplementationOnce((callback, config) =>
          transaction(async (tx) => {
            const result = await callback(tx)
            callbackCompleted = true
            return result
          }, config)
        )
      const upload = storageService.uploadFile
      let stagedKey = ''
      const capture = vi.spyOn(storageService, 'uploadFile').mockImplementation(async (args) => {
        const result = await upload(args)
        stagedKey = result.key
        return result
      })
      try {
        const result =
          operation === 'content'
            ? updateWorkspaceFileContent(
                fixture.workspaceId,
                fixture.fileId,
                fixture.aliceId,
                Buffer.from('rejected replacement content'),
                undefined,
                { version: { source: 'api', authorUserId: fixture.aliceId } }
              )
            : uploadWorkspaceFile(
                fixture.workspaceId,
                fixture.aliceId,
                Buffer.from('rejected upload'),
                'rejected.txt',
                'text/plain',
                { notifyWorkspaceChange: false }
              )
        const rejection = await result.catch((error: unknown) => error)
        expect(getPostgresErrorCode(rejection)).toBe('23514')
        expect(callbackCompleted).toBe(true)
      } finally {
        capture.mockRestore()
        observeCallback.mockRestore()
        await db.execute(sql`DROP TRIGGER ${triggerName} ON ${workspaceFiles}`)
        await db.execute(sql`DROP FUNCTION ${triggerName}()`)
      }
      expect(stagedKey).not.toBe('')
      expect(
        await db
          .select({ id: workspaceFiles.id })
          .from(workspaceFiles)
          .where(eq(workspaceFiles.key, stagedKey))
      ).toEqual([])
      const [after] = await db.select().from(workspace).where(eq(workspace.id, fixture.workspaceId))
      expect(after.storageUsedBytes).toBe(before.storageUsedBytes)
      expect(await versionRows(fixture.fileId)).toEqual([])
      const retained = await getWorkspaceFile(fixture.workspaceId, fixture.fileId)
      if (!retained) throw new Error('original file missing')
      expect((await fetchWorkspaceFileBuffer(retained, { maxBytes: 1024 })).toString()).toBe(
        'original'
      )
      expect(await objectExists(stagedKey)).toBe(false)
      expect(
        await db
          .select({ id: outboxEvent.id })
          .from(outboxEvent)
          .where(
            and(
              eq(outboxEvent.eventType, WORKSPACE_FILE_STORAGE_CLEANUP_OUTBOX_EVENT),
              sql`${outboxEvent.payload}->>'key' = ${stagedKey}`
            )
          )
      ).toHaveLength(1)
    }
  )

  it.each([
    { operation: 'owned', enqueueAvailable: true, code: 'CONNECTION_CLOSED' },
    { operation: 'upload', enqueueAvailable: true, code: undefined },
    { operation: 'content', enqueueAvailable: true, code: undefined },
    { operation: 'upload', enqueueAvailable: false, code: undefined },
    { operation: 'content', enqueueAvailable: false, code: undefined },
    { operation: 'content', enqueueAvailable: true, code: '40003' },
    { operation: 'upload', enqueueAvailable: false, code: 'CONNECTION_CLOSED' },
  ] as const)(
    'retains committed $operation bytes after acknowledgement loss (cleanup database available=$enqueueAvailable, code=$code)',
    async ({ operation, enqueueAvailable, code }) => {
      const fixture = await seedFile('original')
      const transaction = db.transaction.bind(db)
      const lostAcknowledgement = vi
        .spyOn(db, 'transaction')
        .mockImplementationOnce(async (callback, config) => {
          await transaction(callback, config)
          throw Object.assign(new Error('Commit acknowledgement lost'), { code })
        })
      const enqueue = storageCleanup.enqueueWorkspaceFileStorageCleanups
      const enqueueFailure = vi
        .spyOn(storageCleanup, 'enqueueWorkspaceFileStorageCleanups')
        .mockImplementation((executor, ...args) =>
          !enqueueAvailable && executor === db
            ? Promise.reject(new Error('Cleanup database unavailable'))
            : enqueue(executor, ...args)
        )
      const upload = storageService.uploadFile
      let stagedKey = ''
      const capture = vi.spyOn(storageService, 'uploadFile').mockImplementation(async (args) => {
        const result = await upload(args)
        stagedKey = result.key
        return result
      })
      try {
        const result =
          operation === 'owned'
            ? createOwnedWorkspaceFile({
                context: 'test',
                workspaceId: fixture.workspaceId,
                userId: fixture.aliceId,
                content: 'committed content',
                contentType: 'text/plain',
                fileName: (id) => `${id}.txt`,
                insertOwner: async (tx, bodyFileId) =>
                  tx.insert(workflowTest).values({
                    id: generateId(),
                    workspaceId: fixture.workspaceId,
                    name: generateId(),
                    title: 'Commit outcome',
                    bodyFileId,
                    sourceHash: 'fixture',
                  }),
              })
            : operation === 'content'
              ? updateWorkspaceFileContent(
                  fixture.workspaceId,
                  fixture.fileId,
                  fixture.aliceId,
                  Buffer.from('committed content'),
                  undefined,
                  { version: { source: 'api', authorUserId: fixture.aliceId } }
                )
              : uploadWorkspaceFile(
                  fixture.workspaceId,
                  fixture.aliceId,
                  Buffer.from('committed content'),
                  'committed.txt',
                  'text/plain',
                  { notifyWorkspaceChange: false }
                )
        await expect(result).rejects.toThrow('Commit acknowledgement lost')
      } finally {
        capture.mockRestore()
        enqueueFailure.mockRestore()
        lostAcknowledgement.mockRestore()
      }
      const [committed] = await db
        .select({ id: workspaceFiles.id })
        .from(workspaceFiles)
        .where(eq(workspaceFiles.key, stagedKey))
      expect(committed?.id).toEqual(expect.any(String))
      expect(
        (
          await storageService.downloadFile({
            key: stagedKey,
            context: 'workspace',
            maxBytes: 1024,
          })
        ).toString()
      ).toBe('committed content')
      expect(
        await db
          .select({ id: outboxEvent.id })
          .from(outboxEvent)
          .where(
            and(
              eq(outboxEvent.eventType, WORKSPACE_FILE_STORAGE_CLEANUP_OUTBOX_EVENT),
              sql`${outboxEvent.payload}->>'key' = ${stagedKey}`
            )
          )
      ).toEqual([])
    }
  )

  it('lists a never-rewritten file as an implicit version 1 attributed to its uploader', async () => {
    const fixture = await seedFile('original')
    const file = await getWorkspaceFile(fixture.workspaceId, fixture.fileId)
    if (!file) throw new Error('file missing')

    const { versions } = await queryWorkspaceFileVersions(file, { sortOrder: 'desc', limit: 10 })

    expect(versions).toHaveLength(1)
    expect(versions[0]).toMatchObject({
      version: 1,
      isCurrent: true,
      key: fixture.firstKey,
      source: 'upload',
      authorUserIds: [fixture.aliceId],
    })
    expect(await versionRows(fixture.fileId)).toEqual([])
  })

  it('keeps original attribution, bytes and revision through repeated creator handoff and a later edit', async () => {
    const fixture = await seedFile('original')
    const [before] = await db
      .select()
      .from(workspaceFiles)
      .where(eq(workspaceFiles.id, fixture.fileId))
    const provenance = {
      status: 'exact' as const,
      entries: [
        {
          sourceUserId: fixture.aliceId,
          sourceWorkspaceId: fixture.workspaceId,
          name: 'HISTORY_FIXTURE',
          encryptedValue: (await encryptSecret('synthetic-history-value')).encrypted,
        },
      ],
    }
    await db.transaction((tx) =>
      replaceWorkspaceFileSecretProvenanceInTx(
        tx,
        fixture.fileId,
        before.contentUpdatedAt,
        provenance
      )
    )
    const sidecarsBefore = await db
      .select()
      .from(workspaceFileSecretProvenance)
      .where(eq(workspaceFileSecretProvenance.fileId, fixture.fileId))
    const [workspaceBefore] = await db
      .select({ bytes: workspace.storageUsedBytes })
      .from(workspace)
      .where(eq(workspace.id, fixture.workspaceId))
    for (const successor of [fixture.bobId, fixture.aliceId, fixture.bobId]) {
      await db.transaction((tx) =>
        handoffFileCreatorsInTx(tx, eq(workspaceFiles.id, fixture.fileId), successor)
      )
    }
    const [after] = await db
      .select()
      .from(workspaceFiles)
      .where(eq(workspaceFiles.id, fixture.fileId))
    expect(after).toMatchObject({
      key: before.key,
      contentUpdatedAt: before.contentUpdatedAt,
      uploadedAt: before.uploadedAt,
      sizeBytes: before.sizeBytes,
      userId: fixture.bobId,
    })
    const preserved = await versionRows(fixture.fileId)
    expect(preserved).toHaveLength(1)
    expect(preserved[0]).toMatchObject({
      secretProvenanceStatus: 'exact',
      secretProvenanceEntries: provenance.entries,
    })
    expect(
      await db
        .select()
        .from(workspaceFileSecretProvenance)
        .where(eq(workspaceFileSecretProvenance.fileId, fixture.fileId))
    ).toEqual(sidecarsBefore)
    expect(
      await db
        .select({ bytes: workspace.storageUsedBytes })
        .from(workspace)
        .where(eq(workspace.id, fixture.workspaceId))
    ).toEqual([workspaceBefore])
    await updateWorkspaceFileContent(
      fixture.workspaceId,
      fixture.fileId,
      fixture.bobId,
      Buffer.from('second'),
      undefined,
      { version: { source: 'api', authorUserId: fixture.bobId } }
    )
    const rows = await versionRows(fixture.fileId)
    expect(rows.map((row) => [row.version, row.source, row.authorUserIds])).toEqual([
      [1, 'upload', [fixture.aliceId]],
      [2, 'api', [fixture.bobId]],
    ])
    expect(await readVersionBytes(fixture.workspaceId, fixture.fileId, rows[0].key)).toBe(
      'original'
    )
    await db.transaction((tx) =>
      handoffFileCreatorsInTx(tx, eq(workspaceFiles.id, fixture.fileId), fixture.aliceId)
    )
    expect(await versionRows(fixture.fileId)).toEqual(rows)
  })

  it('does not manufacture original authorship for previously overwritten unrecorded content', async () => {
    const fixture = await seedFile('overwritten')
    await db
      .update(workspaceFiles)
      .set({ contentUpdatedAt: new Date(Date.now() + 5000) })
      .where(eq(workspaceFiles.id, fixture.fileId))
    await db.transaction((tx) =>
      handoffFileCreatorsInTx(tx, eq(workspaceFiles.id, fixture.fileId), fixture.bobId)
    )
    expect(await versionRows(fixture.fileId)).toMatchObject([
      { version: 1, source: 'unknown', authorUserIds: [] },
    ])
  })

  it.each([false, true])(
    'preserves empty history across handoff and first-write version one (unknown=%s)',
    async (unknown) => {
      const fixture = await seedFile('')
      if (unknown)
        await db
          .update(workspaceFiles)
          .set({ contentUpdatedAt: new Date(Date.now() + 5000) })
          .where(eq(workspaceFiles.id, fixture.fileId))
      const before = await getWorkspaceFile(fixture.workspaceId, fixture.fileId)
      if (!before) throw new Error('file missing')
      const [accounting] = await db
        .select({ bytes: workspace.storageUsedBytes })
        .from(workspace)
        .where(eq(workspace.id, fixture.workspaceId))
      const historyBefore = await queryWorkspaceFileVersions(before, {
        sortOrder: 'asc',
        limit: 10,
      })
      expect(historyBefore.versions).toMatchObject([
        {
          version: 1,
          source: unknown ? 'unknown' : 'upload',
          authorUserIds: unknown ? [] : [fixture.aliceId],
          size: 0,
        },
      ])
      for (const successor of [fixture.bobId, fixture.aliceId, fixture.bobId]) {
        await db.transaction((tx) =>
          handoffFileCreatorsInTx(tx, eq(workspaceFiles.id, fixture.fileId), successor)
        )
      }
      const after = await getWorkspaceFile(fixture.workspaceId, fixture.fileId)
      if (!after) throw new Error('file missing')
      expect(after.uploadedBy).toBe(fixture.bobId)
      const historyAfter = await queryWorkspaceFileVersions(after, { sortOrder: 'asc', limit: 10 })
      expect(historyAfter.versions).toEqual(historyBefore.versions)
      expect(
        await db
          .select({ bytes: workspace.storageUsedBytes })
          .from(workspace)
          .where(eq(workspace.id, fixture.workspaceId))
      ).toEqual([accounting])
      expect(await objectExists(fixture.firstKey)).toBe(true)
      await updateWorkspaceFileContent(
        fixture.workspaceId,
        fixture.fileId,
        fixture.bobId,
        Buffer.from('first'),
        undefined,
        {
          version: { source: 'api', authorUserId: fixture.bobId },
          secretProvenancePolicy: { mode: 'replace', provenance: { status: 'unknown' } },
        }
      )
      expect(await versionRows(fixture.fileId)).toMatchObject([
        {
          version: 1,
          source: 'api',
          authorUserIds: [fixture.bobId],
          contentHash: sha256Hex('first'),
          restoredFromVersion: null,
          secretProvenanceStatus: 'unknown',
          secretProvenanceEntries: [],
        },
      ])
      const [written] = await versionRows(fixture.fileId)
      expect(written.createdAt).toEqual(written.updatedAt)
      expect(written.createdAt).not.toEqual(historyBefore.versions[0].createdAt)
      expect(await objectExists(fixture.firstKey)).toBe(false)
      expect(await readVersionBytes(fixture.workspaceId, fixture.fileId, written.key)).toBe('first')
    }
  )

  it.each(['api', 'revert'] as const)(
    'keeps an explicitly recorded empty %s version through handoff and a later write',
    async (source) => {
      const fixture = await seedFile('')
      await updateWorkspaceFileContent(
        fixture.workspaceId,
        fixture.fileId,
        fixture.aliceId,
        Buffer.alloc(0),
        undefined,
        {
          version: {
            source: 'api',
            authorUserId: fixture.aliceId,
          },
        }
      )
      if (source === 'revert') {
        await updateWorkspaceFileContent(
          fixture.workspaceId,
          fixture.fileId,
          fixture.aliceId,
          Buffer.from('intermediate'),
          undefined,
          { version: { source: 'api', authorUserId: fixture.aliceId } }
        )
        await revertWorkspaceFileVersion.execute({
          principal: { kind: 'session', userId: fixture.aliceId, sessionId: generateId() },
          input: { fileId: fixture.fileId, assertedWorkspaceId: fixture.workspaceId, version: 1 },
        })
      }
      const previousRows = await versionRows(fixture.fileId)
      const recorded = previousRows[previousRows.length - 1]
      await db.transaction((tx) =>
        handoffFileCreatorsInTx(tx, eq(workspaceFiles.id, fixture.fileId), fixture.bobId)
      )
      await updateWorkspaceFileContent(
        fixture.workspaceId,
        fixture.fileId,
        fixture.bobId,
        Buffer.from('later'),
        undefined,
        { version: { source: 'api', authorUserId: fixture.bobId } }
      )
      const rows = await versionRows(fixture.fileId)
      expect(rows.map((row) => [row.version, row.source, row.authorUserIds])).toEqual([
        ...previousRows.map((row) => [row.version, row.source, row.authorUserIds]),
        [recorded.version + 1, 'api', [fixture.bobId]],
      ])
      expect(rows[recorded.version - 1]).toMatchObject({
        key: recorded.key,
        contentHash: recorded.contentHash,
        restoredFromVersion: source === 'revert' ? 1 : null,
      })
      expect(await objectExists(recorded.key)).toBe(true)
      expect(await readVersionBytes(fixture.workspaceId, fixture.fileId, recorded.key)).toBe('')
    }
  )
})
