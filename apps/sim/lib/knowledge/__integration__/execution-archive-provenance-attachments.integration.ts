import { db } from '@sim/db'
import { document, documentSecretProvenance, permissions, workspaceFiles } from '@sim/db/schema'
import { remoteSandboxMock } from '@sim/testing/mocks/remote-sandbox.mock'
import { generateId } from '@sim/utils/id'
import { and, eq } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import {
  decompress,
  FIXTURE_SECRET,
  provenanceSuite,
  REPORT_CSV,
  seed,
  uploadArchive,
} from '@/lib/knowledge/__integration__/execution-archive-provenance.test-helpers'

const fixtureStorage = vi.hoisted(() => ({ root: '' }))
const embeddingInputs = vi.hoisted(() => new Map<string, string[]>())
const sandboxEnvironment = vi.hoisted(() => {
  const fixture = {
    SANDBOX_PROVIDER: 'e2b',
    E2B_ENABLED: 'true',
    E2B_API_KEY: 'integration-provider-fixture-not-a-real-key',
    E2B_FUNCTION_TEMPLATE_ID: 'fixture:11111111-1111-4111-8111-111111111111',
    E2B_FUNCTION_TEMPLATE_GENERATION: '1785792000000',
  }
  const previous = Object.entries(fixture).map(([key]) => [key, process.env[key]] as const)
  Object.assign(process.env, fixture)
  return previous
})
vi.mock('@/lib/execution/remote-sandbox', () => remoteSandboxMock)
vi.mock('@/lib/uploads/core/setup.server', () => ({
  get UPLOAD_DIR_SERVER() {
    return fixtureStorage.root
  },
}))
vi.mock('@/lib/embeddings', async () => ({
  ...(await import('@/lib/embeddings/client')),
  assertKnowledgeEmbeddingCapacity: async () => {},
  embedKnowledge: async (texts: string[], options: { workspaceId?: string | null }) => {
    if (options.workspaceId) {
      const inputs = embeddingInputs.get(options.workspaceId) ?? []
      inputs.push(...texts)
      embeddingInputs.set(options.workspaceId, inputs)
    }
    return {
      embeddings: texts.map(() => [1, ...Array<number>(1535).fill(0)]),
      totalTokens: texts.length,
      billableTokens: 0,
      isBYOK: true,
      modelName: 'text-embedding-3-small',
      pricingId: 'text-embedding-3-small',
    }
  },
}))

import { fileManageBodySchema } from '@/lib/api/contracts/tools/file'
import { encryptSecret } from '@/lib/core/security/encryption'
import {
  PRIVATE_SECRET_PROVENANCE_BUNDLE_V1,
  PRIVATE_SECRET_PROVENANCE_FIELD,
  PRIVATE_SECRET_PROVENANCE_HEADER,
} from '@/lib/execution/private-tool-metadata'
import { executeFileManageOperation } from '@/lib/internal/file/operations'
import { createSingleDocument } from '@/lib/knowledge/documents/service'
import { loadKnowledgeDocumentSecretRegistry } from '@/lib/knowledge/secret-provenance'
import { uploadExecutionFile } from '@/lib/uploads/contexts/execution/file-manager'
import {
  getWorkspaceFile,
  uploadWorkspaceFile,
} from '@/lib/uploads/contexts/workspace/file-manager'
import {
  filterModelSafeWorkspaceFileAttachments,
  importWorkspaceFileSecretProvenanceForRuntime,
  isModelSafeWorkspaceFileKey,
} from '@/lib/uploads/contexts/workspace/file-secret-provenance'
import { downloadFile } from '@/lib/uploads/core/storage-service'
import { createWorkspaceFileDelegatedPrincipal } from '@/lib/workspace-files/application/delegated-principal'
import { projectResolvedSecretModelContent } from '@/executor/utils/resolved-secret-content-projection'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

provenanceSuite(fixtureStorage, sandboxEnvironment)

describe('execution archive durable provenance', () => {
  it.each(['append', 'write'] as const)(
    'preserves encrypted origins when another member performs %s',
    async (operation) => {
      const ids = await seed()
      await db
        .update(permissions)
        .set({ permissionType: 'write' })
        .where(and(eq(permissions.userId, ids.bobId), eq(permissions.entityId, ids.workspaceId)))
      const priorSecret = 'fixture-prior-origin-secret'
      const previous = {
        status: 'exact' as const,
        entries: [
          {
            encryptedValue: (await encryptSecret(priorSecret)).encrypted,
            sourceUserId: ids.aliceId,
            sourceWorkspaceId: ids.workspaceId,
            name: 'PRIOR_TOKEN',
          },
        ],
      }
      const source = await uploadWorkspaceFile(
        ids.workspaceId,
        ids.aliceId,
        Buffer.from(priorSecret),
        `${generateId()}.txt`,
        'text/plain',
        { secretProvenance: previous, notifyWorkspaceChange: false }
      )
      const response = await executeFileManageOperation(
        fileManageBodySchema.parse({
          operation,
          workspaceId: ids.workspaceId,
          fileName: source.name,
          content: FIXTURE_SECRET,
          ...(operation === 'write' ? { overwrite: true } : {}),
          [PRIVATE_SECRET_PROVENANCE_FIELD]: {
            version: 1,
            complete: true,
            selections: [
              {
                key: 'content',
                provenance: {
                  version: 1,
                  complete: true,
                  scope: { userId: ids.bobId, workspaceId: ids.workspaceId },
                  entries: [
                    {
                      name: 'NEW_TOKEN',
                      encryptedValue: (await encryptSecret(FIXTURE_SECRET)).encrypted,
                    },
                  ],
                },
              },
            ],
          },
        }),
        {
          principal: createWorkspaceFileDelegatedPrincipal({
            serviceId: 'executor',
            subjectUserId: ids.bobId,
            workspaceId: ids.workspaceId,
            delegationId: generateId(),
            executionId: ids.executionId,
          }),
          workspaceId: ids.workspaceId,
          attributedUserId: ids.bobId,
          fileAccessUserId: ids.bobId,
          workflowId: ids.workflowId,
          executionId: ids.executionId,
          headers: new Headers({
            [PRIVATE_SECRET_PROVENANCE_HEADER]: PRIVATE_SECRET_PROVENANCE_BUNDLE_V1,
          }),
          requestId: generateId(),
        }
      )
      expect(response.status, await response.text()).toBe(200)
      const record = await getWorkspaceFile(ids.workspaceId, source.id)
      if (!record) throw new Error('Edited file disappeared')
      const bytes = await downloadFile({ key: record.key, context: 'workspace' })
      expect(bytes.toString()).toBe(
        operation === 'append' ? priorSecret + FIXTURE_SECRET : FIXTURE_SECRET
      )
      const registry = new ResolvedSecretTraceRegistry([], {
        userId: ids.bobId,
        workspaceId: ids.workspaceId,
      })
      expect(
        await importWorkspaceFileSecretProvenanceForRuntime({
          workspaceId: ids.workspaceId,
          identity: {
            fileId: record.id,
            key: record.key,
            context: 'workspace',
            contentUpdatedAt: record.contentUpdatedAt ?? undefined,
          },
          registry,
        })
      ).toBe(true)
      const shown = projectResolvedSecretModelContent(bytes.toString(), registry)
      expect(shown.safe).toBe(true)
      expect(JSON.stringify(shown)).not.toContain(FIXTURE_SECRET)
      expect(JSON.stringify(shown)).not.toContain(priorSecret)
      expect(JSON.stringify(shown)).toContain('{{NEW_TOKEN}}')
      if (operation === 'append') expect(JSON.stringify(shown)).toContain('[REDACTED_SECRET]')
    }
  )

  it.each([
    ['execution', false],
    ['execution', true],
    ['workspace', true],
    ['mothership', true],
  ] as const)(
    'retains refusal evidence for %s attachments (archivedOnly=%s)',
    async (context, archivedOnly) => {
      const ids = await seed()
      const file = await uploadExecutionFile(
        ids,
        Buffer.from(REPORT_CSV),
        'report.csv',
        'text/csv',
        ids.aliceId,
        { status: 'unknown' }
      )
      if (archivedOnly) {
        await db
          .update(workspaceFiles)
          .set({ deletedAt: new Date(), context })
          .where(eq(workspaceFiles.key, file.key))
      } else {
        await db.insert(workspaceFiles).values({
          id: generateId(),
          key: file.key,
          userId: ids.aliceId,
          workspaceId: ids.workspaceId,
          context: 'execution',
          originalName: 'historical-report.csv',
          contentType: file.type,
          sizeBytes: file.size,
          deletedAt: new Date(),
          contentUpdatedAt: new Date(Date.now() + 60_000),
          secretProvenanceVersion: null,
        })
      }

      expect(
        await filterModelSafeWorkspaceFileAttachments([file], { workspaceId: ids.workspaceId })
      ).toEqual([])
      expect(await isModelSafeWorkspaceFileKey(file.key, { workspaceId: ids.workspaceId })).toBe(
        false
      )
    }
  )

  it.each([
    { status: 'exact', deleted: false },
    { status: 'unknown', deleted: false },
    { status: 'unrecorded', deleted: false },
    { status: 'exact', deleted: true },
    { status: 'unknown', deleted: true },
    { status: 'unrecorded', deleted: true },
  ] as const)(
    'binds $status execution bytes into KB admission despite URL-only classification (deleted=$deleted)',
    async ({ status, deleted }) => {
      const ids = await seed()
      const file = await uploadExecutionFile(
        ids,
        Buffer.from(REPORT_CSV),
        'report.csv',
        'text/csv',
        ids.aliceId,
        status === 'exact' ? { status, entries: [] } : { status }
      )
      if (deleted) {
        await db
          .update(workspaceFiles)
          .set({ deletedAt: new Date() })
          .where(eq(workspaceFiles.key, file.key))
      }
      const admitted = await createSingleDocument(
        {
          filename: file.name,
          fileUrl: `/api/files/serve/${encodeURIComponent(file.key)}?context=workspace`,
          fileSize: file.size,
          mimeType: file.type,
        },
        ids.knowledgeBaseId,
        generateId(),
        ids.aliceId,
        undefined,
        {
          filename: { status: 'exact', entries: [] },
          content: { status: 'exact', entries: [] },
          tags: [],
        }
      )
      const [stored] = await db
        .select({
          version: document.secretProvenanceVersion,
          status: documentSecretProvenance.status,
        })
        .from(document)
        .leftJoin(documentSecretProvenance, eq(documentSecretProvenance.documentId, document.id))
        .where(eq(document.id, admitted.id))
      expect(stored).toEqual({ version: 1, status: status === 'unrecorded' ? 'exact' : status })
      const registry = loadKnowledgeDocumentSecretRegistry(admitted.id, {
        userId: ids.aliceId,
        workspaceId: ids.workspaceId,
      })
      if (status !== 'unknown') {
        await expect(registry).resolves.toMatchObject({
          tracked: true,
          provenance: { status: 'exact', entries: [] },
        })
      } else {
        await expect(registry).rejects.toThrow(
          'Knowledge document secret provenance is unavailable'
        )
      }
    }
  )

  it('refuses another execution before extracting any workspace files', async () => {
    const ids = await seed()
    const archive = await uploadArchive(ids, { status: 'exact', entries: [] })
    const response = await decompress(ids, archive, generateId())
    expect(response.status).toBe(404)
    const files = await db
      .select({ context: workspaceFiles.context })
      .from(workspaceFiles)
      .where(eq(workspaceFiles.workspaceId, ids.workspaceId))
    expect(files).toEqual([{ context: 'execution' }])
  })
})
