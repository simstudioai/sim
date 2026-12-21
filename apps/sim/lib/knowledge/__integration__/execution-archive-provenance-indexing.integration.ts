import { db } from '@sim/db'
import { document, knowledgeBase, outboxEvent, workspaceFiles } from '@sim/db/schema'
import { remoteSandboxMock } from '@sim/testing/mocks/remote-sandbox.mock'
import { eq, sql } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import {
  decompress,
  type Fixture,
  FIXTURE_SECRET,
  provenanceSuite,
  REPORT_CSV,
  REPORT_TEXT,
  seed,
  trackedEventIds,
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

import { observeContentDelivery } from '@/lib/core/application'
import { processOutboxEventById } from '@/lib/core/outbox/service'
import { encryptSecret } from '@/lib/core/security/encryption'
import { isUserFile } from '@/lib/core/utils/user-file'
import { addWorkspaceFilesToKnowledgeBase } from '@/lib/knowledge/application/add-workspace-files'
import { KNOWLEDGE_DELEGATION_AUDIENCE } from '@/lib/knowledge/application/authorization'
import { listKnowledgeChunks } from '@/lib/knowledge/application/chunks'
import { searchKnowledge } from '@/lib/knowledge/application/search'
import { KNOWLEDGE_DOCUMENT_PROCESSING_OUTBOX_EVENT } from '@/lib/knowledge/documents/processing-events'
import { knowledgeDocumentProcessingOutboxHandlers } from '@/lib/knowledge/documents/processing-outbox-handler'
import { createCopilotChatPrincipal } from '@/lib/mothership/auth/application-delegation'
import { createRegistryContentGate } from '@/lib/mothership/content-delivery/registry-gate'
import {
  deleteWorkspaceFile,
  getWorkspaceFile,
  uploadWorkspaceFile,
} from '@/lib/uploads/contexts/workspace/file-manager'
import {
  getBoundWorkspaceFileSecretProvenance,
  importWorkspaceFileSecretProvenanceForRuntime,
  isOpaqueWorkspaceFileEgressSafe,
  type WorkspaceFileSecretProvenance,
} from '@/lib/uploads/contexts/workspace/file-secret-provenance'
import { deleteFile, downloadFile } from '@/lib/uploads/core/storage-service'
import type { UserFile } from '@/executor/types'
import { projectResolvedSecretModelContent } from '@/executor/utils/resolved-secret-content-projection'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

provenanceSuite(fixtureStorage, sandboxEnvironment)

function sessionPrincipal(ids: Fixture) {
  return { kind: 'session', userId: ids.aliceId, sessionId: 'fixture-session' } as const
}

async function extract(ids: Fixture, archive: UserFile) {
  const response = await decompress(ids, archive)
  const body = await response.json()
  expect(response.status, JSON.stringify(body)).toBe(200)
  expect(body.success).toBe(true)
  const candidates: unknown = body.data?.files
  if (!Array.isArray(candidates) || !candidates.every(isUserFile)) {
    throw new Error('Archive extraction returned invalid file metadata')
  }
  expect(candidates).toHaveLength(1)
  const child = candidates[0]
  const record = await getWorkspaceFile(ids.workspaceId, child.id)
  if (!record) throw new Error('Extracted file has no canonical workspace record')
  const identity = {
    fileId: record.id,
    key: record.key,
    context: 'workspace' as const,
    contentUpdatedAt: record.contentUpdatedAt ?? undefined,
  }
  return { child, record, identity, publicMetadata: JSON.stringify({ archive, body }) }
}

/**
 * Opaque delivery is refused either way. A knowledge base refuses an unknown source but accepts
 * one with recorded secrets, whose entries its chunks then carry (redacted wherever they are read).
 */
async function assertBlockedConsumers(
  ids: Fixture,
  source: Awaited<ReturnType<typeof extract>>,
  knowledge: 'refused' | 'accepted' = 'refused'
) {
  expect(await isOpaqueWorkspaceFileEgressSafe(ids.workspaceId, source.identity)).toBe(false)
  const imported = await addWorkspaceFilesToKnowledgeBase.execute({
    principal: sessionPrincipal(ids),
    input: { knowledgeBaseId: ids.knowledgeBaseId, fileReferences: [source.child.id] },
  })
  if (knowledge === 'refused') {
    expect(imported).toMatchObject({ added: [], failed: [source.child.id] })
  } else {
    expect(imported).toMatchObject({ failed: [] })
    expect(imported.added).toHaveLength(1)
    /** The accepted document queued its processing; that work is removed with the fixture. */
    const events = await db
      .select({ id: outboxEvent.id })
      .from(outboxEvent)
      .where(sql`${outboxEvent.payload}::jsonb ->> 'documentId' = ${imported.added[0].documentId}`)
    trackedEventIds.push(...events.map((event) => event.id))
  }
}

describe('execution archive durable provenance', () => {
  it.each([
    {
      name: 'whitespace-normalized secret',
      secret: '  fixture-live-key-82367  ',
      fragments: ['fixture-live-key-82367'],
      masked: true,
    },
    {
      name: 'secret crossing chunk boundaries',
      secret: `left-fixture-secret-${'Q'.repeat(180)}-right-fixture-secret`,
      fragments: ['left-fixture-secret', 'QQQQQQQQ', 'right-fixture-secret'],
      masked: true,
    },
    { name: 'short secret cutoff', secret: 'T0k3n42', fragments: [], masked: false },
  ])(
    'indexes $name without changing original bytes or exposing derived fragments',
    async (testCase) => {
      const ids = await seed()
      await db
        .update(knowledgeBase)
        .set({ chunkingConfig: { maxSize: 32, minSize: 1, overlap: 0 } })
        .where(eq(knowledgeBase.id, ids.knowledgeBaseId))
      const { encrypted } = await encryptSecret(testCase.secret)
      const content = `Public introduction.\n${testCase.secret}\nPublic conclusion.`
      const source = await uploadWorkspaceFile(
        ids.workspaceId,
        ids.aliceId,
        Buffer.from(content),
        'source.txt',
        'text/plain',
        {
          notifyWorkspaceChange: false,
          secretProvenance: {
            status: 'exact',
            entries: [
              {
                name: 'FIXTURE_SECRET',
                encryptedValue: encrypted,
                sourceUserId: ids.aliceId,
                sourceWorkspaceId: ids.workspaceId,
              },
            ],
          },
        }
      )
      const imported = await addWorkspaceFilesToKnowledgeBase.execute({
        principal: sessionPrincipal(ids),
        input: { knowledgeBaseId: ids.knowledgeBaseId, fileReferences: [source.id] },
      })
      expect(imported.failed).toEqual([])
      expect(imported.added).toHaveLength(1)
      const documentId = imported.added[0].documentId
      const events = await db
        .select()
        .from(outboxEvent)
        .where(sql`${outboxEvent.payload}::jsonb ->> 'documentId' = ${documentId}`)
      trackedEventIds.push(...events.map((event) => event.id))
      const dispatch = events.find(
        (event) => event.eventType === KNOWLEDGE_DOCUMENT_PROCESSING_OUTBOX_EVENT
      )
      if (!dispatch) throw new Error('Knowledge import did not queue document processing')
      await processOutboxEventById(dispatch.id, knowledgeDocumentProcessingOutboxHandlers)
      const [indexed] = await db.select().from(document).where(eq(document.id, documentId))
      expect(indexed.processingStatus, indexed.processingError ?? undefined).toBe('completed')
      if (!indexed.storageKey) throw new Error('Knowledge import did not retain its original')
      expect(
        (await downloadFile({ key: indexed.storageKey, context: 'knowledge-base' })).toString()
      ).toBe(content)
      const stored = await listKnowledgeChunks.execute({
        principal: sessionPrincipal(ids),
        input: { knowledgeBaseId: ids.knowledgeBaseId, documentId },
      })
      const readbackRegistry = new ResolvedSecretTraceRegistry([], {
        userId: ids.aliceId,
        workspaceId: ids.workspaceId,
      })
      const gate = createRegistryContentGate({
        registry: readbackRegistry,
        actorUserId: ids.aliceId,
        workspaceId: ids.workspaceId,
      })
      const readback = await observeContentDelivery(gate, () =>
        listKnowledgeChunks.execute({
          principal: createCopilotChatPrincipal(
            { userIsActing: true, userId: ids.aliceId, workspaceId: ids.workspaceId },
            KNOWLEDGE_DELEGATION_AUDIENCE
          ),
          input: { knowledgeBaseId: ids.knowledgeBaseId, documentId },
        })
      )
      expect(readback.chunks.length).toBeGreaterThan(0)
      const projected = projectResolvedSecretModelContent(readback, readbackRegistry)
      expect(projected.safe).toBe(true)
      if (!projected.safe) throw new Error('Indexed chunk readback was withheld')
      const outputs = [
        (embeddingInputs.get(ids.workspaceId) ?? []).join('\n'),
        stored.chunks.map((chunk) => chunk.content).join('\n'),
        JSON.stringify(projected.value),
      ]
      for (const output of outputs) {
        expect(output).toContain('Public introduction.')
        expect(output).toContain('Public conclusion.')
        if (testCase.masked) {
          expect(output).toContain('{{FIXTURE_SECRET}}')
          for (const fragment of testCase.fragments) expect(output).not.toContain(fragment)
        } else {
          expect(output).toContain(testCase.secret)
          expect(output).not.toContain('{{FIXTURE_SECRET}}')
        }
      }
    }
  )

  it.each(['exact', 'unrecorded'] as const)(
    'carries %s lineage through extraction and delayed KB indexing/search',
    async (status) => {
      const ids = await seed()
      const provenance: WorkspaceFileSecretProvenance =
        status === 'exact' ? { status, entries: [] } : { status }
      const archive = await uploadArchive(ids, provenance)
      const [storedArchive] = await db
        .select({
          secretProvenanceVersion: workspaceFiles.secretProvenanceVersion,
          context: workspaceFiles.context,
        })
        .from(workspaceFiles)
        .where(eq(workspaceFiles.key, archive.key))
      expect(storedArchive.secretProvenanceVersion).toBe(1)
      expect(storedArchive.context).toBe('execution')
      const source = await extract(ids, archive)
      expect(await getBoundWorkspaceFileSecretProvenance(ids.workspaceId, source.identity)).toEqual(
        provenance
      )
      expect(await isOpaqueWorkspaceFileEgressSafe(ids.workspaceId, source.identity)).toBe(true)
      expect((await downloadFile({ key: source.child.key, context: 'workspace' })).toString()).toBe(
        REPORT_CSV
      )

      const imported = await addWorkspaceFilesToKnowledgeBase.execute({
        principal: sessionPrincipal(ids),
        input: { knowledgeBaseId: ids.knowledgeBaseId, fileReferences: [source.child.id] },
      })
      expect(imported.failed).toEqual([])
      expect(imported.added).toHaveLength(1)
      const documentId = imported.added[0].documentId
      const [admitted] = await db.select().from(document).where(eq(document.id, documentId))
      expect(admitted.secretProvenanceVersion).toBe(1)
      expect(admitted.storageKey).toMatch(/^kb\//)
      const events = await db
        .select()
        .from(outboxEvent)
        .where(sql`${outboxEvent.payload}::jsonb ->> 'documentId' = ${documentId}`)
      trackedEventIds.push(...events.map((event) => event.id))
      const dispatch = events.find(
        (event) => event.eventType === KNOWLEDGE_DOCUMENT_PROCESSING_OUTBOX_EVENT
      )
      if (!dispatch) throw new Error('Knowledge import did not atomically admit processing')
      await deleteWorkspaceFile(ids.workspaceId, source.child.id)
      await deleteFile({ key: source.child.key, context: 'workspace' })
      await deleteFile({ key: archive.key, context: 'execution' })
      await processOutboxEventById(dispatch.id, knowledgeDocumentProcessingOutboxHandlers)
      const [indexed] = await db.select().from(document).where(eq(document.id, documentId))
      expect(indexed.processingStatus, indexed.processingError ?? undefined).toBe('completed')
      const chunks = await listKnowledgeChunks.execute({
        principal: sessionPrincipal(ids),
        input: { knowledgeBaseId: ids.knowledgeBaseId, documentId },
      })
      expect(chunks.chunks.map((chunk) => chunk.content).join('\n')).toContain(REPORT_TEXT)
      const search = await searchKnowledge.execute({
        principal: sessionPrincipal(ids),
        input: {
          workspaceId: ids.workspaceId,
          knowledgeBaseIds: [ids.knowledgeBaseId],
          query: 'Orion',
          searchMode: 'hybrid',
          topK: 10,
        },
      })
      expect(search.results.map((entry) => entry.documentId)).toContain(documentId)
    }
  )

  it('keeps an explicitly unknown execution source unavailable to model and KB consumers', async () => {
    const ids = await seed()
    const archive = await uploadArchive(ids, { status: 'unknown' })
    const source = await extract(ids, archive)
    expect(await getBoundWorkspaceFileSecretProvenance(ids.workspaceId, source.identity)).toEqual({
      status: 'unknown',
    })
    expect(
      await importWorkspaceFileSecretProvenanceForRuntime({
        workspaceId: ids.workspaceId,
        identity: source.identity,
        registry: new ResolvedSecretTraceRegistry([], {
          userId: ids.aliceId,
          workspaceId: ids.workspaceId,
        }),
      })
    ).toBe(false)
    await assertBlockedConsumers(ids, source)
  })

  it('retains extracted secret lineage for protected runtime readback without permitting opaque delivery', async () => {
    const ids = await seed()
    const { encrypted } = await encryptSecret(FIXTURE_SECRET)
    const provenance: WorkspaceFileSecretProvenance = {
      status: 'exact',
      entries: [
        {
          name: 'FIXTURE_SECRET',
          encryptedValue: encrypted,
          sourceUserId: ids.aliceId,
          sourceWorkspaceId: ids.workspaceId,
        },
      ],
    }
    const content = `name,description\nOrion,${FIXTURE_SECRET}\n`
    const archive = await uploadArchive(ids, provenance, content)
    const source = await extract(ids, archive)
    expect(source.publicMetadata).not.toContain(FIXTURE_SECRET)
    expect(source.publicMetadata).not.toContain(encrypted)
    expect(source.publicMetadata).not.toContain('encryptedValue')
    expect(await getBoundWorkspaceFileSecretProvenance(ids.workspaceId, source.identity)).toEqual(
      provenance
    )
    const registry = new ResolvedSecretTraceRegistry([], {
      userId: ids.aliceId,
      workspaceId: ids.workspaceId,
    })
    expect(
      await importWorkspaceFileSecretProvenanceForRuntime({
        workspaceId: ids.workspaceId,
        identity: source.identity,
        registry,
      })
    ).toBe(true)
    const storedContent = (
      await downloadFile({ key: source.child.key, context: 'workspace' })
    ).toString()
    expect(storedContent).toBe(content)
    const projected = projectResolvedSecretModelContent(storedContent, registry)
    expect(projected.safe).toBe(true)
    if (!projected.safe) throw new Error('Known extracted lineage withheld runtime readback')
    expect(projected.value).toBe('name,description\nOrion,{{FIXTURE_SECRET}}\n')
    await assertBlockedConsumers(ids, source, 'accepted')
  })

  it('preserves compatibility for execution files created before provenance stamping', async () => {
    const ids = await seed()
    const archive = await uploadArchive(ids)
    const [storedArchive] = await db
      .select({
        secretProvenanceVersion: workspaceFiles.secretProvenanceVersion,
        context: workspaceFiles.context,
      })
      .from(workspaceFiles)
      .where(eq(workspaceFiles.key, archive.key))
    expect(storedArchive.secretProvenanceVersion).toBeNull()
    const source = await extract(ids, archive)
    expect(await isOpaqueWorkspaceFileEgressSafe(ids.workspaceId, source.identity)).toBe(true)
  })
})
