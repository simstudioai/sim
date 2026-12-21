import { db } from '@sim/db'
import { permissions, workspace, workspaceFiles, workspaceFileVersion } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, eq, sql } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'

const fixtureStorage = vi.hoisted(() => ({ root: '' }))
vi.mock('@/lib/uploads/core/setup.server', () => ({
  get UPLOAD_DIR_SERVER() {
    return fixtureStorage.root
  },
}))

import { withWorkspaceInvocationScope } from '@/lib/core/application/workspace-invocation-scope'
import { encryptSecret } from '@/lib/core/security/encryption'
import { runCli } from '@/lib/mothership/agent-cli/run-cli'
import { createAgentCliTransport } from '@/lib/mothership/agent-cli/transport'
import { NO_SECRET_AUTHORITY } from '@/lib/mothership/secret-mount-policy'
import {
  objectExists,
  readVersionBytes,
  runContendedFileOperations,
  seedFile,
  useFileVersionFixtures,
  versionRows,
} from '@/lib/uploads/contexts/workspace/__integration__/file-versions.test-helpers'
import { handoffFileCreatorsInTx } from '@/lib/uploads/contexts/workspace/creator-handoff'
import {
  fetchWorkspaceFileBuffer,
  getWorkspaceFile,
  purgeCreatedWorkspaceFile,
  updateWorkspaceFileContent,
} from '@/lib/uploads/contexts/workspace/file-manager'
import type { WorkspaceFileSecretProvenance } from '@/lib/uploads/contexts/workspace/file-secret-provenance'
import { revertWorkspaceFileVersion } from '@/lib/workspace-files/application/file-versions'
import { revokeWorkspaceAccessTx } from '@/lib/workspaces/access/workspace-access'
import { runCleanupSoftDeletes } from '@/background/cleanup-soft-deletes'
import { projectResolvedSecretModelContent } from '@/executor/utils/resolved-secret-content-projection'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

describe('workspace file version history in PostgreSQL', () => {
  useFileVersionFixtures(fixtureStorage)

  it('keeps an empty storage object still referenced by a retained file after the first write', async () => {
    const fixture = await seedFile('')
    const [original] = await db
      .select()
      .from(workspaceFiles)
      .where(eq(workspaceFiles.id, fixture.fileId))
    await db.insert(workspaceFiles).values({ ...original, id: generateId(), deletedAt: new Date() })
    await db.transaction((tx) =>
      handoffFileCreatorsInTx(tx, eq(workspaceFiles.id, fixture.fileId), fixture.bobId)
    )
    await updateWorkspaceFileContent(
      fixture.workspaceId,
      fixture.fileId,
      fixture.bobId,
      Buffer.from('first'),
      undefined,
      { version: { source: 'api', authorUserId: fixture.bobId } }
    )
    expect(await objectExists(fixture.firstKey)).toBe(true)
    expect((await versionRows(fixture.fileId)).map((row) => row.version)).toEqual([1])
  })

  it.each([
    { first: 'handoff', content: 'original' },
    { first: 'write', content: 'original' },
    { first: 'handoff', content: '' },
    { first: 'write', content: '' },
  ] as const)(
    'serializes full member revocation with a size-changing content write ($first first, original=$content)',
    async ({ first, content }) => {
      const fixture = await seedFile(content)
      await db
        .update(workspaceFiles)
        .set({ userId: fixture.bobId })
        .where(eq(workspaceFiles.id, fixture.fileId))
      const [usageBefore] = await db
        .select({ bytes: workspace.storageUsedBytes })
        .from(workspace)
        .where(eq(workspace.id, fixture.workspaceId))
      const operations = {
        handoff: () =>
          db.transaction((tx) =>
            revokeWorkspaceAccessTx(tx, {
              workspaceId: fixture.workspaceId,
              userId: fixture.bobId,
            }).then((result) => expect(result.revoked).toBe(true))
          ),
        write: () =>
          updateWorkspaceFileContent(
            fixture.workspaceId,
            fixture.fileId,
            fixture.aliceId,
            Buffer.from('second'),
            undefined,
            { version: { source: 'api', authorUserId: fixture.aliceId } }
          ),
      }
      await runContendedFileOperations(fixture.fileId, [
        operations[first],
        operations[first === 'handoff' ? 'write' : 'handoff'],
      ])
      const rows = await versionRows(fixture.fileId)
      expect(rows.map((row) => [row.version, row.authorUserIds])).toEqual(
        content
          ? [
              [1, [fixture.bobId]],
              [2, [fixture.aliceId]],
            ]
          : [[1, [fixture.aliceId]]]
      )
      expect(rows.filter((row) => row.supersededAt === null)).toHaveLength(1)
      expect(await readVersionBytes(fixture.workspaceId, fixture.fileId, rows[0].key)).toBe(
        content || 'second'
      )
      expect((await getWorkspaceFile(fixture.workspaceId, fixture.fileId))?.uploadedBy).toBe(
        fixture.aliceId
      )
      const [usageAfter] = await db
        .select({ bytes: workspace.storageUsedBytes })
        .from(workspace)
        .where(eq(workspace.id, fixture.workspaceId))
      expect(usageAfter.bytes).toBe(
        usageBefore.bytes + Buffer.byteLength('second') - Buffer.byteLength(content)
      )
      expect(
        await db
          .select({ id: permissions.id })
          .from(permissions)
          .where(
            and(
              eq(permissions.entityId, fixture.workspaceId),
              eq(permissions.entityType, 'workspace'),
              eq(permissions.userId, fixture.bobId)
            )
          )
      ).toEqual([])
      const current = await getWorkspaceFile(fixture.workspaceId, fixture.fileId)
      if (!current) throw new Error('file missing')
      expect((await fetchWorkspaceFileBuffer(current, { maxBytes: 1024 })).toString()).toBe(
        'second'
      )
    }
  )

  it.each(['handoff', 'restore'] as const)(
    'serializes member revocation with a size-changing restore (%s first)',
    async (first) => {
      const fixture = await seedFile('original')
      await db
        .update(workspaceFiles)
        .set({ userId: fixture.bobId })
        .where(eq(workspaceFiles.id, fixture.fileId))
      await updateWorkspaceFileContent(
        fixture.workspaceId,
        fixture.fileId,
        fixture.bobId,
        Buffer.from('longer intermediate'),
        undefined,
        { version: { source: 'api', authorUserId: fixture.bobId } }
      )
      const [before] = await db
        .select({ bytes: workspace.storageUsedBytes })
        .from(workspace)
        .where(eq(workspace.id, fixture.workspaceId))
      const operations = {
        handoff: () =>
          db.transaction(async (tx) => {
            expect(
              (
                await revokeWorkspaceAccessTx(tx, {
                  workspaceId: fixture.workspaceId,
                  userId: fixture.bobId,
                })
              ).revoked
            ).toBe(true)
          }),
        restore: () =>
          revertWorkspaceFileVersion.execute({
            principal: { kind: 'session', userId: fixture.aliceId, sessionId: generateId() },
            input: { fileId: fixture.fileId, assertedWorkspaceId: fixture.workspaceId, version: 1 },
          }),
      }
      await runContendedFileOperations(fixture.fileId, [
        operations[first],
        operations[first === 'handoff' ? 'restore' : 'handoff'],
      ])
      const current = await getWorkspaceFile(fixture.workspaceId, fixture.fileId)
      if (!current) throw new Error('file missing')
      expect((await fetchWorkspaceFileBuffer(current, { maxBytes: 1024 })).toString()).toBe(
        'original'
      )
      expect(current.uploadedBy).toBe(fixture.aliceId)
      expect(
        (await versionRows(fixture.fileId)).map((row) => [
          row.version,
          row.source,
          row.authorUserIds,
        ])
      ).toEqual([
        [1, 'upload', [fixture.bobId]],
        [2, 'api', [fixture.bobId]],
        [3, 'revert', [fixture.aliceId]],
      ])
      const [after] = await db
        .select({ bytes: workspace.storageUsedBytes })
        .from(workspace)
        .where(eq(workspace.id, fixture.workspaceId))
      expect(after.bytes).toBe(
        before.bytes + Buffer.byteLength('original') - Buffer.byteLength('longer intermediate')
      )
    }
  )

  it.each(['handoff', 'purge'] as const)(
    'serializes member revocation with archive rollback (%s first)',
    async (first) => {
      const fixture = await seedFile('original')
      await db
        .update(workspaceFiles)
        .set({ userId: fixture.bobId })
        .where(eq(workspaceFiles.id, fixture.fileId))
      const file = await getWorkspaceFile(fixture.workspaceId, fixture.fileId)
      if (!file) throw new Error('file missing')
      const [usageBefore] = await db
        .select({ bytes: workspace.storageUsedBytes })
        .from(workspace)
        .where(eq(workspace.id, fixture.workspaceId))
      const operations = {
        handoff: () =>
          db.transaction(async (tx) => {
            const result = await revokeWorkspaceAccessTx(tx, {
              workspaceId: fixture.workspaceId,
              userId: fixture.bobId,
            })
            expect(result.revoked).toBe(true)
          }),
        purge: async () => {
          const purged = await purgeCreatedWorkspaceFile({
            workspaceId: fixture.workspaceId,
            fileId: fixture.fileId,
            key: file.key,
            expectedName: file.name,
            expectedFolderId: file.folderId ?? null,
            expectedUpdatedAt: file.updatedAt,
          })
          expect(purged).toBe(first === 'purge')
        },
      }
      await runContendedFileOperations(fixture.fileId, [
        operations[first],
        operations[first === 'handoff' ? 'purge' : 'handoff'],
      ])
      const retained = await getWorkspaceFile(fixture.workspaceId, fixture.fileId)
      const [usageAfter] = await db
        .select({ bytes: workspace.storageUsedBytes })
        .from(workspace)
        .where(eq(workspace.id, fixture.workspaceId))
      expect(usageAfter.bytes).toBe(
        usageBefore.bytes - (first === 'purge' ? Buffer.byteLength('original') : 0)
      )
      expect(await objectExists(fixture.firstKey)).toBe(first === 'handoff')
      if (first === 'purge') {
        expect(retained).toBeNull()
        expect(await versionRows(fixture.fileId)).toEqual([])
      } else {
        expect(retained?.uploadedBy).toBe(fixture.aliceId)
        expect((await versionRows(fixture.fileId)).map((row) => row.authorUserIds)).toEqual([
          [fixture.bobId],
        ])
      }
    }
  )

  it.each(['handoff', 'cleanup'] as const)(
    'serializes member revocation with retention cleanup (%s first)',
    async (first) => {
      const fixture = await seedFile('original')
      await db
        .update(workspaceFiles)
        .set({ userId: fixture.bobId, deletedAt: new Date(0) })
        .where(eq(workspaceFiles.id, fixture.fileId))
      const [usageBefore] = await db
        .select({ bytes: workspace.storageUsedBytes })
        .from(workspace)
        .where(eq(workspace.id, fixture.workspaceId))
      const operations = {
        handoff: () =>
          db.transaction(async (tx) => {
            const result = await revokeWorkspaceAccessTx(tx, {
              workspaceId: fixture.workspaceId,
              userId: fixture.bobId,
            })
            expect(result.revoked).toBe(true)
          }),
        cleanup: () =>
          runCleanupSoftDeletes({
            workspaceIds: [fixture.workspaceId],
            plan: 'free',
            retentionHours: 1,
            label: 'file-handoff-lock-regression',
          }),
      }
      await runContendedFileOperations(fixture.fileId, [
        operations[first],
        operations[first === 'handoff' ? 'cleanup' : 'handoff'],
      ])
      expect(
        await db
          .select({ id: workspaceFiles.id })
          .from(workspaceFiles)
          .where(eq(workspaceFiles.id, fixture.fileId))
      ).toEqual([])
      expect(await versionRows(fixture.fileId)).toEqual([])
      const [usageAfter] = await db
        .select({ bytes: workspace.storageUsedBytes })
        .from(workspace)
        .where(eq(workspace.id, fixture.workspaceId))
      expect(usageAfter.bytes).toBe(usageBefore.bytes - Buffer.byteLength('original'))
    }
  )

  /** Version downloads are direct-only, so Chat reaches history as text. */
  it.each([
    ['named', 'read'],
    ['anonymous', 'read'],
    ['empty', 'read'],
    ['unrecorded', 'read'],
  ] as const)(
    'preserves %s historical provenance through CLI versions %s',
    async (kind, command) => {
      const fixture = await seedFile('original')
      const secret = 'SYNTHETIC_VERSION_SECRET_FOR_LOCAL_TEST'
      const hasSecret = kind === 'named' || kind === 'anonymous'
      const historicalContent = hasSecret ? secret : 'ordinary historical text'
      const provenance: WorkspaceFileSecretProvenance =
        kind === 'unrecorded'
          ? { status: 'unrecorded' }
          : {
              status: 'exact',
              entries: hasSecret
                ? [
                    {
                      encryptedValue: (await encryptSecret(secret)).encrypted,
                      sourceUserId: fixture.aliceId,
                      sourceWorkspaceId: fixture.workspaceId,
                      ...(kind === 'named' ? { name: 'FILE_TOKEN' } : {}),
                    },
                  ]
                : [],
            }
      for (const [content, secretProvenance] of [
        [historicalContent, provenance],
        ['public replacement', { status: 'exact', entries: [] }],
      ] as const) {
        await updateWorkspaceFileContent(
          fixture.workspaceId,
          fixture.fileId,
          fixture.aliceId,
          Buffer.from(content),
          undefined,
          {
            version: { source: 'api', authorUserId: fixture.aliceId },
            secretProvenancePolicy: { mode: 'replace', provenance: secretProvenance },
          }
        )
      }
      const registry = new ResolvedSecretTraceRegistry([], {
        userId: fixture.aliceId,
        workspaceId: fixture.workspaceId,
      })
      const transport = createAgentCliTransport({
        endpoint: 'https://version-fixture.test',
        registry,
        invocation: {
          userId: fixture.aliceId,
          workspaceId: fixture.workspaceId,
          chatId: 'version-fixture',
          secretAuthority: NO_SECRET_AUTHORITY,
        },
        resources: [],
        observeReads: true,
      })
      const result = await withWorkspaceInvocationScope(
        { workspaceId: fixture.workspaceId, organizationId: fixture.organizationId },
        () =>
          runCli(
            ['files', 'versions', command, fixture.fileId, '2'],
            {
              endpoint: 'https://version-fixture.test',
              apiKey: 'fixture',
              workspaceId: fixture.workspaceId,
              transport,
            },
            null
          )
      )
      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain(historicalContent)
      const projected = projectResolvedSecretModelContent(result.stdout, registry)
      expect(projected.safe).toBe(true)
      if (!projected.safe) throw new Error('Historical file output was withheld')
      if (hasSecret) expect(projected.value).not.toContain(secret)
      else expect(projected.value).toBe(result.stdout)
      if (kind === 'named') expect(projected.value).toContain('{{FILE_TOKEN}}')
    }
  )

  it.each(['legacy', 'nonempty', 'malformed'] as const)(
    'requires a valid empty legacy snapshot before delivering historical bytes: %s',
    async (kind) => {
      const content = 'Historical content whose protection must not be discarded'
      const fixture = await seedFile(content)
      await updateWorkspaceFileContent(
        fixture.workspaceId,
        fixture.fileId,
        fixture.aliceId,
        Buffer.from('current content'),
        undefined,
        { version: { source: 'api', authorUserId: fixture.aliceId } }
      )
      await db
        .update(workspaceFileVersion)
        .set({
          secretProvenanceStatus: null,
          secretProvenanceEntries:
            kind === 'malformed'
              ? sql`'{}'::jsonb`
              : kind === 'nonempty'
                ? [
                    {
                      name: 'TOKEN',
                      encryptedValue: 'fixture-ciphertext',
                      sourceUserId: fixture.aliceId,
                    },
                  ]
                : [],
        })
        .where(
          and(eq(workspaceFileVersion.fileId, fixture.fileId), eq(workspaceFileVersion.version, 1))
        )
      const registry = new ResolvedSecretTraceRegistry([], {
        userId: fixture.aliceId,
        workspaceId: fixture.workspaceId,
      })
      const transport = createAgentCliTransport({
        endpoint: 'https://version-fixture.test',
        registry,
        invocation: {
          userId: fixture.aliceId,
          workspaceId: fixture.workspaceId,
          chatId: 'version-fixture',
          secretAuthority: NO_SECRET_AUTHORITY,
        },
        resources: [],
        observeReads: true,
      })
      const result = await withWorkspaceInvocationScope(
        { workspaceId: fixture.workspaceId, organizationId: fixture.organizationId },
        () =>
          runCli(
            ['files', 'versions', 'read', fixture.fileId, '1'],
            {
              endpoint: 'https://version-fixture.test',
              apiKey: 'fixture',
              workspaceId: fixture.workspaceId,
              transport,
            },
            null
          )
      )
      if (kind === 'legacy') {
        expect(result.exitCode).toBe(0)
        expect(result.stdout).toContain(content)
      } else {
        expect(result.exitCode).not.toBe(0)
        expect(`${result.stdout}${result.stderr}`).not.toContain(content)
        expect(`${result.stdout}${result.stderr}`).toContain('provenance is unavailable')
      }
    }
  )

  it.each(['current', 'historical'] as const)(
    'keeps %s file contents out of a real parser error',
    async (revision) => {
      const fixture = await seedFile('{}', 'json')
      const secret = 'ZZTOKEN99'
      const provenance: WorkspaceFileSecretProvenance = {
        status: 'exact',
        entries: [
          {
            encryptedValue: (await encryptSecret(secret)).encrypted,
            sourceUserId: fixture.aliceId,
            sourceWorkspaceId: fixture.workspaceId,
            name: 'FILE_TOKEN',
          },
        ],
      }
      await updateWorkspaceFileContent(
        fixture.workspaceId,
        fixture.fileId,
        fixture.aliceId,
        Buffer.from(secret),
        'application/json',
        {
          version: { source: 'api', authorUserId: fixture.aliceId },
          secretProvenancePolicy: { mode: 'replace', provenance },
        }
      )
      if (revision === 'historical') {
        await updateWorkspaceFileContent(
          fixture.workspaceId,
          fixture.fileId,
          fixture.aliceId,
          Buffer.from('{}'),
          'application/json',
          {
            version: { source: 'api', authorUserId: fixture.aliceId },
            secretProvenancePolicy: {
              mode: 'replace',
              provenance: { status: 'exact', entries: [] },
            },
          }
        )
      }
      const registry = new ResolvedSecretTraceRegistry([], {
        userId: fixture.aliceId,
        workspaceId: fixture.workspaceId,
      })
      const transport = createAgentCliTransport({
        endpoint: 'https://version-fixture.test',
        registry,
        invocation: {
          userId: fixture.aliceId,
          workspaceId: fixture.workspaceId,
          chatId: 'version-fixture',
          secretAuthority: NO_SECRET_AUTHORITY,
        },
        resources: [],
        observeReads: true,
      })
      const result = await withWorkspaceInvocationScope(
        { workspaceId: fixture.workspaceId, organizationId: fixture.organizationId },
        () =>
          runCli(
            revision === 'current'
              ? ['files', 'read', fixture.fileId]
              : ['files', 'versions', 'read', fixture.fileId, '2'],
            {
              endpoint: 'https://version-fixture.test',
              apiKey: 'fixture',
              workspaceId: fixture.workspaceId,
              transport,
            },
            null
          )
      )
      expect(result.exitCode).not.toBe(0)
      /** The parser names the failure without quoting the input, so no fragment can survive. */
      expect(result.stderr).toContain('Invalid JSON')
      expect(result.stderr).not.toContain(secret)
    }
  )
})
