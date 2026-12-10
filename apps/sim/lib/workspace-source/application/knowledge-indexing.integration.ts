import { db } from '@sim/db'
import { document, knowledgeConnector, outboxEvent } from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { realtimeNotifyMock } from '@sim/testing/mocks/realtime-notify.mock'
import { uploadsSetupMock } from '@sim/testing/mocks/uploads-setup.mock'
import { generateId } from '@sim/utils/id'
import { compareStrings } from '@sim/utils/string'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { afterEach, describe, expect, vi } from 'vitest'
import {
  actions,
  apply,
  blobs,
  type Directory,
  declaration,
  docs,
  get,
  indexed,
  knowledgeBaseNamed,
  knowledgeBases,
  knowledgeSuite,
  newWorkspace,
  owner,
  POLICIES,
  POLICIES_FILE,
  REFUNDS,
  setUp,
  snapshot,
} from '@/lib/workspace-source/application/knowledge.test-helpers'

const embedding = vi.hoisted(() => ({ failure: null as Error | null }))
/**
 * The indexer stand-in at `processDocumentsWithQueue`, where every upload path's dispatch picks
 * its backend: it records each document handed to it and marks it indexed. While `gate` is set it
 * first waits for it, as the in-process backend waits for parsing and embedding.
 */
const indexer = vi.hoisted(() => ({
  gate: null as Promise<void> | null,
  release: () => {},
  dispatched: [] as Array<{ documentId: string; lane: string }>,
}))
/**
 * A write landing between two pages of a document listing: `afterPage` runs once, after the
 * first page of more than one document is admitted (the step every page of the document list
 * runs after it reads its rows), with that page's ids.
 */
const listing = vi.hoisted(() => ({
  afterPage: null as ((ids: string[]) => Promise<void>) | null,
}))
vi.mock('@/lib/knowledge/application/admit-knowledge-content', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/knowledge/application/admit-knowledge-content')>()
  return {
    ...actual,
    admitKnowledgeDocuments: async (...args: Parameters<typeof actual.admitKnowledgeDocuments>) => {
      const admitted = await actual.admitKnowledgeDocuments(...args)
      const afterPage = listing.afterPage
      const [, documents] = args
      if (afterPage && documents.length > 1) {
        listing.afterPage = null
        await afterPage(documents.map((doc) => doc.id))
      }
      return admitted
    },
  }
})
vi.mock('@/lib/uploads/core/setup.server', () => uploadsSetupMock)
vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)
vi.mock('@/lib/realtime/notify', () => realtimeNotifyMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)
vi.mock('@/lib/knowledge/documents/service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/knowledge/documents/service')>()
  const { db: database } = await import('@sim/db')
  const { document: documentTable } = await import('@sim/db/schema')
  const { inArray: within } = await import('drizzle-orm')
  return {
    ...actual,
    processDocumentsWithQueue: async (
      documents: Array<{ documentId: string }>,
      _knowledgeBaseId: string,
      _options: unknown,
      _requestId: string,
      _billing: unknown,
      lane: string
    ) => {
      const ids = documents.map((doc) => doc.documentId)
      indexer.dispatched.push(...ids.map((documentId) => ({ documentId, lane })))
      if (indexer.gate) await indexer.gate
      await database
        .update(documentTable)
        .set({ processingStatus: 'completed' })
        .where(within(documentTable.id, ids))
      return { requested: ids.length, accepted: ids.length, failed: 0, failedDocumentIds: [] }
    },
  }
})
vi.mock('@/lib/knowledge/embeddings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/knowledge/embeddings')>()
  return {
    ...actual,
    getConfiguredKbEmbedding: async () => {
      if (embedding.failure) throw embedding.failure
      return actual.getConfiguredKbEmbedding()
    },
  }
})

import { listKnowledgeDocumentsAfter } from '@/lib/knowledge/application/documents'
import {
  createKnowledgeBase,
  updateKnowledgeBaseOperation,
} from '@/lib/knowledge/application/knowledge-bases'
import { KNOWLEDGE_DOCUMENT_PROCESSING_OUTBOX_EVENT } from '@/lib/knowledge/documents/processing-events'
import { codes, refusal } from '@/lib/workspace-source/application/workspace-source.test-helpers'

afterEach(() => {
  indexer.release()
  indexer.gate = null
})

const check = knowledgeSuite(
  'WORKSPACE_SOURCE_KNOWLEDGE_INDEXING_REPORT_PATH',
  'workspace-source-knowledge-indexing.json'
)

/** Processing events for `documentIds` still waiting in the outbox for a drain. */
async function undrainedProcessing(documentIds: readonly string[]) {
  const documentId = sql<string>`${outboxEvent.payload}->>'documentId'`
  const pending = await db
    .select({ documentId })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, KNOWLEDGE_DOCUMENT_PROCESSING_OUTBOX_EVENT),
        eq(outboxEvent.status, 'pending'),
        inArray(documentId, [...documentIds])
      )
    )
  return pending.map((row) => row.documentId)
}

describe('knowledge bases as workspace source', () => {
  check('creates a knowledge base with its documents, which index in the background', async () => {
    const workspaceId = await newWorkspace()
    indexer.gate = new Promise((resolve) => {
      indexer.release = resolve
    })

    const dryRun = await apply(workspaceId, POLICIES, { dryRun: true, carry: 'none' })

    expect(codes(dryRun.diagnostics)).toEqual([])
    expect(actions(dryRun)).toEqual(['create knowledge-base:policies'])
    expect(dryRun.needBlobs.sort()).toEqual(Object.keys(POLICIES.docs).sort())
    expect(
      dryRun.diagnostics.find((finding) => finding.code === 'I_KB_REEMBED')?.message
    ).toContain('Indexes 2 document(s) (2 new, 0 replaced)')
    expect(await knowledgeBases(workspaceId)).toEqual([])

    // Indexing never finishes while the gate is shut, so an apply that waited for it never returns.
    const result = await Promise.race([
      apply(workspaceId, POLICIES, { unsettled: true }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('The apply waited for its documents to index')), 5_000)
      ),
    ])

    expect(result.failed).toBeUndefined()
    const stored = await knowledgeBaseNamed(workspaceId, 'Policies')
    const storedDocs = await docs(stored.id)
    expect(storedDocs.map((doc) => [doc.filename, doc.processingStatus])).toEqual([
      ['refunds.md', 'pending'],
      ['shipping.txt', 'pending'],
    ])
    const indexing = result.diagnostics.find((finding) => finding.code === 'I_KB_PROCESSING')
    expect(indexing?.message).toContain('2 document(s) of "Policies" are still being indexed')
    expect(codes((await get(workspaceId)).diagnostics, 'info')).toEqual(['I_KB_PROCESSING'])

    indexer.release()
    await indexed(workspaceId)

    // Handed to the dispatcher by the upload itself, not left in the outbox for a drain.
    const ids = storedDocs.map((doc) => doc.id)
    expect(
      indexer.dispatched
        .filter((call) => ids.includes(call.documentId))
        .sort((a, b) => compareStrings(a.documentId, b.documentId))
    ).toEqual(ids.sort(compareStrings).map((documentId) => ({ documentId, lane: 'interactive' })))
    expect(await undrainedProcessing(ids)).toEqual([])
    expect((await docs(stored.id)).map((doc) => doc.processingStatus)).toEqual([
      'completed',
      'completed',
    ])
    expect(codes((await get(workspaceId)).diagnostics, 'info')).toEqual([])
    const entry = result.base.resources['knowledge-base:policies']
    expect(entry?.id).toBe(stored.id)
    expect(Object.keys(entry?.blobs ?? {}).sort()).toEqual(['refunds.md', 'shipping.txt'])
    expect(Object.keys(result.files)).toEqual(['knowledge/policies/knowledge.ts'])
  })

  check(
    'a get names the documents whose indexing failed, without making the base stale',
    async () => {
      const { workspaceId, read, dir } = await setUp()
      expect(codes(read.diagnostics, 'info')).toEqual([])
      const stored = await knowledgeBaseNamed(workspaceId, 'Policies')
      const refunds = (await docs(stored.id)).find((doc) => doc.filename === 'refunds.md')
      if (!refunds) throw new Error('refunds.md was not stored')
      await db
        .update(document)
        .set({ processingStatus: 'failed', processingError: 'parse failed' })
        .where(eq(document.id, refunds.id))

      const reread = await get(workspaceId)

      const failed = reread.diagnostics.filter((finding) => finding.code === 'W_KB_DOC_FAILED')
      expect(failed.map((finding) => finding.message)).toEqual([
        '1 document(s) of "Policies" failed to index and are not searchable: refunds.md.',
      ])
      expect(reread.base).toEqual(read.base)
      const unchanged = await apply(workspaceId, dir, { base: read.base, carry: 'none' })
      expect(unchanged.applied).toEqual([])
    }
  )

  check(
    'a chunking change counts only the stored documents that keep their chunks, not the ones it replaces',
    async () => {
      const { workspaceId, read } = await setUp()

      const planned = await apply(
        workspaceId,
        {
          files: {
            [POLICIES_FILE]: declaration('Policies', '\n  chunking: { maxSize: 512 },'),
          },
          docs: { ...POLICIES.docs, [REFUNDS]: Buffer.from('# Refunds\nWithin 60 days.\n') },
        },
        { base: read.base, dryRun: true, carry: 'none' }
      )

      const chunking = planned.diagnostics.find((finding) => finding.code === 'I_KB_CHUNKING')
      expect(chunking?.message).toContain('1 stored document(s) keep their chunks')
    }
  )

  check('a get reproduces the apply, and re-applying it changes nothing', async () => {
    const workspaceId = await newWorkspace()
    const created = await apply(workspaceId, POLICIES)

    const read = await get(workspaceId)

    expect(read.files).toEqual(created.files)
    expect(read.base).toEqual(created.base)
    expect(read.blobs.map(({ path, sha256, size }) => ({ path, sha256, size }))).toEqual(
      blobs(POLICIES, 'none').sort((a, b) => compareStrings(a.path, b.path))
    )
    const before = await snapshot(workspaceId)

    const again = await apply(
      workspaceId,
      { files: read.files, docs: POLICIES.docs },
      { base: read.base, carry: 'none' }
    )

    expect(actions(again)).toEqual(['noop knowledge-base:policies'])
    expect(again.needBlobs).toEqual([])
    expect(again.applied).toEqual([])
    expect(await snapshot(workspaceId)).toEqual(before)
  })

  check(
    'a get reads past a page of documents the caller may not see to the readable ones after it',
    async () => {
      const workspaceId = await newWorkspace()
      const created = await apply(workspaceId, POLICIES)
      const list = listKnowledgeDocumentsAfter.execute
      // The list admits each document after it pages, so a page of withheld documents comes back
      // empty, with a cursor, while later pages still hold readable ones.
      const withheld = vi
        .spyOn(listKnowledgeDocumentsAfter, 'execute')
        .mockImplementation(async (args) => {
          if (args.input.after === null) return { documents: [], next: '' }
          return list(args)
        })

      const read = await get(workspaceId).finally(() => withheld.mockRestore())

      expect(read.files).toEqual(created.files)
      expect(read.blobs.map(({ path }) => path).sort(compareStrings)).toEqual(
        blobs(POLICIES, 'none')
          .map(({ path }) => path)
          .sort(compareStrings)
      )
    }
  )

  check('a document deleted while a get lists the documents never hides another one', async () => {
    const workspaceId = await newWorkspace()
    const { knowledgeBase: created } = await createKnowledgeBase.execute({
      principal: owner,
      input: { workspaceId, name: 'Many' },
    })
    // More documents than one page of the list holds, so the listing spans pages.
    const uploadedAt = new Date()
    const rows = Array.from({ length: 1_050 }, (_, index) => {
      const name = `doc-${String(index).padStart(4, '0')}.md`
      return {
        id: generateId(),
        knowledgeBaseId: created.id,
        filename: name,
        fileUrl: `https://storage.invalid/${name}`,
        fileSize: 10,
        fileSha256: sha256Hex(Buffer.from(name)),
        mimeType: 'text/markdown',
        processingStatus: 'completed',
        uploadedAt,
      }
    })
    for (let from = 0; from < rows.length; from += 500) {
      await db.insert(document).values(rows.slice(from, from + 500))
    }
    // Someone deletes a document the listing already passed, between its first two pages.
    listing.afterPage = async (ids) => {
      await db.update(document).set({ deletedAt: new Date() }).where(eq(document.id, ids[0]))
    }

    const read = await get(workspaceId).finally(() => {
      listing.afterPage = null
    })

    const live = await db
      .select({ filename: document.filename })
      .from(document)
      .where(and(eq(document.knowledgeBaseId, created.id), isNull(document.deletedAt)))
    expect(live).toHaveLength(rows.length - 1)
    const listed = new Set(read.blobs.map(({ path }) => path.slice(path.lastIndexOf('/') + 1)))
    expect(live.filter(({ filename }) => !listed.has(filename))).toEqual([])
  })

  check(
    'replacing a document shows the re-embed count, uploads it with its tag values, and keeps the others',
    async () => {
      const { workspaceId, read, dir } = await setUp()
      const stored = await knowledgeBaseNamed(workspaceId, 'Policies')
      const [refunds, shipping] = await docs(stored.id)
      await db
        .update(document)
        .set({ tag1: 'billing', number1: 3, boolean1: true })
        .where(eq(document.id, refunds.id))
      const edited: Directory = {
        files: dir.files,
        docs: {
          ...dir.docs,
          'knowledge/policies/docs/refunds.md': Buffer.from('# Refunds\nWithin 60 days.\n'),
        },
      }

      const dryRun = await apply(workspaceId, edited, {
        base: read.base,
        dryRun: true,
        carry: 'none',
      })

      expect(dryRun.plan).toMatchObject([
        { action: 'update', key: 'policies', fields: ['docs/refunds.md (replace)'] },
      ])
      expect(dryRun.needBlobs).toEqual(['knowledge/policies/docs/refunds.md'])
      expect(
        dryRun.diagnostics.find((finding) => finding.code === 'I_KB_REEMBED')?.message
      ).toContain('(0 new, 1 replaced)')
      expect(codes(dryRun.diagnostics, 'warning')).toEqual([])

      const result = await apply(workspaceId, edited, { base: read.base })

      expect(result.failed).toBeUndefined()
      const after = await docs(stored.id)
      expect(after.map((doc) => doc.filename)).toEqual(['refunds.md', 'shipping.txt'])
      expect(after[0].id).not.toBe(refunds.id)
      expect(after[1].id).toBe(shipping.id)
      const [replaced] = await db
        .select({ tag1: document.tag1, number1: document.number1, boolean1: document.boolean1 })
        .from(document)
        .where(eq(document.id, after[0].id))
      expect(replaced).toEqual({ tag1: 'billing', number1: 3, boolean1: true })
      expect(result.base.resources['knowledge-base:policies']?.blobs?.['refunds.md']).toMatchObject(
        { id: after[0].id, sha256: sha256Hex(edited.docs['knowledge/policies/docs/refunds.md']) }
      )
    }
  )

  check(
    'refuses an edit to a knowledge base changed on the server, and notes one it leaves',
    async () => {
      const { workspaceId, read, dir } = await setUp()
      const stored = await knowledgeBaseNamed(workspaceId, 'Policies')
      await updateKnowledgeBaseOperation.execute({
        principal: owner,
        input: { knowledgeBaseId: stored.id, description: 'Edited in the UI' },
      })
      const before = await snapshot(workspaceId)
      const edited: Directory = {
        ...dir,
        files: {
          'knowledge/policies/knowledge.ts': dir.files['knowledge/policies/knowledge.ts'].replace(
            "name: 'Policies'",
            "name: 'Policies v2'"
          ),
        },
      }

      const stale = await refusal(apply(workspaceId, edited, { base: read.base, carry: 'none' }))

      expect(stale.stale).toBe(true)
      expect(codes(stale.diagnostics)).toEqual(['E_APPLY_STALE'])
      expect(await snapshot(workspaceId)).toEqual(before)

      const untouched = await apply(workspaceId, dir, { base: read.base, carry: 'none' })
      expect(untouched.applied).toEqual([])
      expect(codes(untouched.diagnostics, 'warning')).toContain('W_SERVER_CHANGED')
      expect(await snapshot(workspaceId)).toEqual(before)
    }
  )

  check('refuses a changed embedding model, and never touches a connector document', async () => {
    const { workspaceId, read, dir } = await setUp()
    const stored = await knowledgeBaseNamed(workspaceId, 'Policies')
    const connectorId = generateId()
    await db.insert(knowledgeConnector).values({
      id: connectorId,
      knowledgeBaseId: stored.id,
      connectorType: 'github',
      sourceConfig: {},
      status: 'paused',
    })
    const syncedId = generateId()
    await db.insert(document).values({
      id: syncedId,
      knowledgeBaseId: stored.id,
      filename: 'synced.md',
      fileUrl: `data:text/markdown;base64,${Buffer.from('# Synced\n').toString('base64')}`,
      fileSize: 9,
      mimeType: 'text/markdown',
      connectorId,
      externalId: 'synced',
      contentHash: 'synced-v1',
    })
    const declared = dir.files['knowledge/policies/knowledge.ts']
    expect(declared).toContain(`embeddingModel: '${stored.embeddingModel}'`)
    const before = await snapshot(workspaceId)

    const refused = await refusal(
      apply(
        workspaceId,
        {
          ...dir,
          files: {
            'knowledge/policies/knowledge.ts': declared.replace(
              stored.embeddingModel,
              'text-embedding-3-large'
            ),
          },
        },
        { base: read.base, carry: 'none' }
      )
    )

    expect(codes(refused.diagnostics)).toEqual(['E_KB_EMBEDDING_IMMUTABLE'])
    expect(await snapshot(workspaceId)).toEqual(before)

    const reread = await get(workspaceId)
    expect(Object.keys(reread.files)).toEqual(['knowledge/policies/knowledge.ts'])
    expect(reread.blobs.map((blob) => blob.path)).not.toContain('knowledge/policies/docs/synced.md')
    expect(codes(reread.diagnostics, 'info')).toEqual(['I_KB_UNMANAGED_DOCS'])

    const emptied = await apply(
      workspaceId,
      { files: reread.files, docs: {} },
      { base: reread.base, allowDelete: true, carry: 'none' }
    )

    expect(emptied.failed).toBeUndefined()
    expect(emptied.plan[0]?.destructive).toEqual({ what: 'documents', counts: { documents: 2 } })
    expect((await docs(stored.id)).map((doc) => doc.id)).toEqual([syncedId])
  })
})
