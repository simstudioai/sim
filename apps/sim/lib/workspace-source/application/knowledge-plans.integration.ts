import { db } from '@sim/db'
import { document, knowledgeBase, workspaceSourceStagedBlob } from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { realtimeNotifyMock } from '@sim/testing/mocks/realtime-notify.mock'
import { uploadsSetupMock } from '@sim/testing/mocks/uploads-setup.mock'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, vi } from 'vitest'
import {
  actions,
  apply,
  type Directory,
  declaration,
  docs,
  failUpload,
  filenames,
  forgetFileHash,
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
  reprinted,
  setUp,
  snapshot,
  withDoc,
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

import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  deleteKnowledgeDocument,
  uploadKnowledgeDocument,
} from '@/lib/knowledge/application/documents'
import { createKnowledgeFolder } from '@/lib/knowledge/application/folders'
import { createKnowledgeBase } from '@/lib/knowledge/application/knowledge-bases'
import { codes, refusal } from '@/lib/workspace-source/application/workspace-source.test-helpers'

afterEach(() => {
  indexer.release()
  indexer.gate = null
})

const check = knowledgeSuite(
  'WORKSPACE_SOURCE_KNOWLEDGE_PLANS_REPORT_PATH',
  'workspace-source-knowledge-plans.json'
)

/** `dir` with one file's text edited. */
function editText(dir: Directory, path: string, from: string, to: string): Directory {
  return { ...dir, files: { ...dir.files, [path]: dir.files[path].replace(from, to) } }
}

describe('knowledge bases as workspace source', () => {
  check('a create that fails partway is adopted and finished by the next apply', async () => {
    const workspaceId = await newWorkspace()
    const failing = failUpload(2)

    const first = await apply(workspaceId, POLICIES).finally(() => failing.mockRestore())

    expect(first.failed).toMatchObject({ key: 'policies', code: 'E_APPLY_FAILED' })
    const stored = await knowledgeBaseNamed(workspaceId, 'Policies')
    expect(await filenames(stored.id)).toEqual(['refunds.md'])
    // The uploaded document is stored, so its staged bytes stop counting toward the quota.
    const staging = await db
      .select({
        sha256: workspaceSourceStagedBlob.sha256,
        consumedAt: workspaceSourceStagedBlob.consumedAt,
      })
      .from(workspaceSourceStagedBlob)
      .where(eq(workspaceSourceStagedBlob.workspaceId, workspaceId))
    const consumedAt = new Map(staging.map((row) => [row.sha256, row.consumedAt]))
    const hashOf = (path: string) => sha256Hex(POLICIES.docs[path] ?? Buffer.alloc(0))
    expect(consumedAt.get(hashOf(REFUNDS))).toBeInstanceOf(Date)
    // Still staged, and unconsumed: a missing row reads undefined, never null.
    expect(consumedAt.get(hashOf('knowledge/policies/docs/shipping.txt'))).toBeNull()

    const second = await apply(workspaceId, POLICIES, { base: first.base })

    expect(second.failed).toBeUndefined()
    expect(actions(second, 'applied')).toEqual(['adopt knowledge-base:policies'])
    expect((await knowledgeBases(workspaceId)).map((row) => row.id)).toEqual([stored.id])
    expect(await filenames(stored.id)).toEqual(['refunds.md', 'shipping.txt'])
    expect(second.base.resources['knowledge-base:policies']?.id).toBe(stored.id)
  })

  check('an update that fails partway converges on the next apply', async () => {
    const { workspaceId, read, dir } = await setUp()
    const stored = await knowledgeBaseNamed(workspaceId, 'Policies')
    const edited = withDoc(
      withDoc(
        editText(
          dir,
          POLICIES_FILE,
          "name: 'Policies',",
          "name: 'Policies',\n  description: 'Rules',"
        ),
        REFUNDS,
        '# Refunds\nWithin 60 days.\n'
      ),
      'knowledge/policies/docs/faq.md',
      '# FAQ\n'
    )
    const failing = failUpload(2)

    const first = await apply(workspaceId, edited, { base: read.base }).finally(() =>
      failing.mockRestore()
    )

    expect(first.failed).toMatchObject({ key: 'policies', code: 'E_APPLY_FAILED' })
    expect(await filenames(stored.id)).toEqual(['faq.md', 'refunds.md', 'shipping.txt'])

    const second = await apply(workspaceId, edited, { base: first.base })

    expect(second.failed).toBeUndefined()
    expect(second.plan).toMatchObject([
      { action: 'update', key: 'policies', fields: ['docs/refunds.md (replace)'] },
    ])
    expect(await filenames(stored.id)).toEqual(['faq.md', 'refunds.md', 'shipping.txt'])
    expect((await knowledgeBaseNamed(workspaceId, 'Policies')).description).toBe('Rules')
    const settled = await apply(workspaceId, reprinted(edited, second), {
      base: second.base,
      carry: 'none',
    })
    expect(actions(settled)).toEqual(['noop knowledge-base:policies'])
    expect(settled.diagnostics).toEqual([])
  })

  check(
    'a get lists older documents past its download budget without a hash, and a plan never writes one it could not compare',
    async () => {
      const workspaceId = await newWorkspace()
      const big: Directory = {
        files: { 'knowledge/big/knowledge.ts': declaration('Big') },
        docs: Object.fromEntries(
          ['a', 'b', 'c'].map((fill) => [
            `knowledge/big/docs/${fill}.txt`,
            Buffer.alloc(9_000_000, fill),
          ])
        ),
      }
      const { knowledgeBase: created } = await createKnowledgeBase.execute({
        principal: owner,
        input: { workspaceId, name: 'Big' },
      })
      for (const [path, buffer] of Object.entries(big.docs)) {
        await uploadKnowledgeDocument.execute({
          principal: owner,
          input: {
            knowledgeBaseId: created.id,
            file: {
              buffer,
              filename: path.slice('knowledge/big/docs/'.length),
              fileSize: buffer.byteLength,
              mimeType: 'text/plain',
            },
          },
        })
      }
      for (const doc of await docs(created.id)) await forgetFileHash(doc.id)
      await indexed(workspaceId)
      const before = await snapshot(workspaceId)

      const adopted = await apply(workspaceId, big, { carry: 'none' })

      expect(actions(adopted, 'applied')).toEqual(['adopt knowledge-base:big'])
      expect(codes(adopted.diagnostics, 'warning')).toEqual(['W_KB_DOC_UNCHECKED'])
      expect(adopted.needBlobs).toEqual([])
      expect(await snapshot(workspaceId)).toEqual(before)
      // The plan recorded the hashes it downloaded; the get reads the documents as older again.
      for (const doc of await docs(created.id)) await forgetFileHash(doc.id)

      const read = await get(workspaceId)

      expect(read.blobs.filter((blob) => blob.sha256 === undefined)).toHaveLength(1)
      expect(read.blobs.map((blob) => blob.path).sort()).toEqual(Object.keys(big.docs).sort())
      expect(codes(read.diagnostics, 'info')).toEqual(['I_KB_DOCS_UNHASHED'])

      const compared = await apply(workspaceId, big, { base: read.base, carry: 'none' })

      expect(compared.applied).toEqual([])
      expect(
        Object.keys(compared.base.resources['knowledge-base:big']?.blobs ?? {}).sort()
      ).toEqual(['a.txt', 'b.txt', 'c.txt'])
      expect(await snapshot(workspaceId)).toEqual(before)
    }
  )

  check(
    'an unchanged directory applies over stored values a write would refuse: legacy chunking, an older document type',
    async () => {
      const { workspaceId } = await setUp()
      const stored = await knowledgeBaseNamed(workspaceId, 'Policies')
      const [refunds] = await docs(stored.id)
      await db
        .update(knowledgeBase)
        .set({
          chunkingConfig: {
            maxSize: 1024,
            minSize: 100,
            overlap: 200,
            strategy: 'recursive',
            strategyOptions: { separators: Array.from({ length: 300 }, (_, i) => `|${i}|`) },
          },
        })
        .where(eq(knowledgeBase.id, stored.id))
      await db
        .update(document)
        .set({ filename: 'refunds.legacy' })
        .where(eq(document.id, refunds.id))
      const read = await get(workspaceId)
      expect(read.blobs.map((blob) => blob.path)).toContain(
        'knowledge/policies/docs/refunds.legacy'
      )
      const dir: Directory = {
        files: read.files,
        docs: {
          'knowledge/policies/docs/refunds.legacy': POLICIES.docs[REFUNDS],
          'knowledge/policies/docs/shipping.txt':
            POLICIES.docs['knowledge/policies/docs/shipping.txt'],
        },
      }

      const again = await apply(workspaceId, dir, { base: read.base, carry: 'none' })

      expect(codes(again.diagnostics)).toEqual([])
      expect(actions(again)).toEqual(['noop knowledge-base:policies'])
    }
  )

  check('refuses at plan time a rename to a name another knowledge base holds', async () => {
    const { workspaceId, read, dir } = await setUp({
      files: { ...POLICIES.files, 'knowledge/faq/knowledge.ts': declaration('FAQ') },
      docs: POLICIES.docs,
    })
    const before = await snapshot(workspaceId)

    const refused = await refusal(
      apply(workspaceId, editText(dir, POLICIES_FILE, "name: 'Policies'", "name: 'FAQ'"), {
        base: read.base,
        carry: 'none',
      })
    )

    expect(codes(refused.diagnostics)).toEqual(['E_NAME_TAKEN'])
    expect(refused.diagnostics[0]).toMatchObject({ key: 'policies' })
    expect(await snapshot(workspaceId)).toEqual(before)
  })

  check(
    'refuses at plan time a create when the server cannot resolve its embedding model',
    async () => {
      const workspaceId = await newWorkspace()
      try {
        embedding.failure = new Error('connect ECONNREFUSED 127.0.0.1:11434')
        const unreachable = await refusal(apply(workspaceId, POLICIES, { carry: 'none' }))
        expect(codes(unreachable.diagnostics)).toEqual(['E_APPLY_REFUSED'])
        expect(unreachable.diagnostics[0].message).not.toContain('ECONNREFUSED')

        embedding.failure = new OrchestrationError('validation', 'Set EMBEDDING_OUTPUT_DIMS.')
        const unsized = await refusal(apply(workspaceId, POLICIES, { carry: 'none' }))
        expect(unsized.diagnostics.filter((finding) => finding.severity === 'error')).toMatchObject(
          [{ code: 'E_APPLY_REFUSED', message: 'Set EMBEDDING_OUTPUT_DIMS.', key: 'policies' }]
        )
      } finally {
        embedding.failure = null
      }
      expect(await knowledgeBases(workspaceId)).toEqual([])
    }
  )

  check(
    'a document deleted on the server stays deleted, and an edit beside it is stale',
    async () => {
      const { workspaceId, read, dir } = await setUp()
      const stored = await knowledgeBaseNamed(workspaceId, 'Policies')
      const [refunds] = await docs(stored.id)
      await deleteKnowledgeDocument.execute({
        principal: owner,
        input: { knowledgeBaseId: stored.id, documentId: refunds.id },
      })
      const before = await snapshot(workspaceId)

      const unchanged = await apply(workspaceId, dir, { base: read.base, carry: 'none' })

      expect(unchanged.applied).toEqual([])
      expect(codes(unchanged.diagnostics, 'warning')).toEqual(['W_SERVER_CHANGED'])
      expect(await snapshot(workspaceId)).toEqual(before)

      const stale = await refusal(
        apply(
          workspaceId,
          withDoc(dir, 'knowledge/policies/docs/shipping.txt', 'Ships in a day.\n'),
          { base: read.base, carry: 'none' }
        )
      )

      expect(codes(stale.diagnostics)).toEqual(['E_APPLY_STALE'])
      expect(await snapshot(workspaceId)).toEqual(before)
    }
  )

  check(
    'a knowledge base lives in a folder that exists, and refuses one that does not',
    async () => {
      const workspaceId = await newWorkspace()
      const inFolder: Directory = {
        files: { [POLICIES_FILE]: declaration('Policies', "\n  folder: '/support',") },
        docs: POLICIES.docs,
      }

      const missing = await refusal(apply(workspaceId, inFolder, { carry: 'none' }))

      expect(codes(missing.diagnostics)).toEqual(['E_KB_FOLDER'])
      expect(missing.diagnostics[0]).toMatchObject({
        file: POLICIES_FILE,
        hint: expect.stringContaining('`sim knowledge folders create "support"`'),
      })
      expect(await knowledgeBases(workspaceId)).toEqual([])

      await createKnowledgeFolder.execute({
        principal: owner,
        input: { workspaceId, path: '/support' },
      })
      const created = await apply(workspaceId, inFolder)

      expect(created.failed).toBeUndefined()
      const read = await get(workspaceId)
      expect(read.files[POLICIES_FILE]).toContain("folder: '/support'")
      const again = await apply(
        workspaceId,
        { ...inFolder, files: read.files },
        {
          base: read.base,
          carry: 'none',
        }
      )
      expect(actions(again)).toEqual(['noop knowledge-base:policies'])
    }
  )

  check(
    'never reads, adopts or deletes the workspace search index, which only holds its name',
    async () => {
      const workspaceId = await newWorkspace()
      const { knowledgeBase: index } = await createKnowledgeBase.execute({
        principal: owner,
        input: { workspaceId, name: 'Policies', isSearchIndex: true },
      })

      const read = await get(workspaceId)

      expect(read.files).toEqual({})
      expect(read.base.resources).toEqual({})

      const refused = await refusal(apply(workspaceId, POLICIES, { carry: 'none' }))

      expect(codes(refused.diagnostics)).toEqual(['E_NAME_TAKEN'])

      const emptied = await apply(
        workspaceId,
        { files: {}, docs: {} },
        { base: read.base, allowDelete: true, carry: 'none' }
      )

      expect(emptied.plan).toEqual([])
      expect((await knowledgeBases(workspaceId)).map((row) => row.id)).toEqual([index.id])
    }
  )

  check(
    'refuses adopting a knowledge base the directory never read when it would replace a document or change a setting',
    async () => {
      const workspaceId = await newWorkspace()
      const { knowledgeBase: unbound } = await createKnowledgeBase.execute({
        principal: owner,
        input: { workspaceId, name: 'Policies', description: 'A teammate keeps this one' },
      })
      const teammate = Buffer.from('# Refunds\nA teammate wrote this.\n')
      await uploadKnowledgeDocument.execute({
        principal: owner,
        input: {
          knowledgeBaseId: unbound.id,
          file: {
            buffer: teammate,
            filename: 'refunds.md',
            fileSize: teammate.byteLength,
            mimeType: 'text/markdown',
          },
        },
      })
      await indexed(workspaceId)
      const before = await snapshot(workspaceId)

      const refused = await refusal(apply(workspaceId, POLICIES))

      expect(codes(refused.diagnostics)).toEqual(['E_APPLY_NO_BASE'])
      expect(refused.diagnostics.find((d) => d.code === 'E_APPLY_NO_BASE')?.message).toContain(
        'description, docs/refunds.md (replace)'
      )
      expect(await snapshot(workspaceId)).toEqual(before)
    }
  )
})
