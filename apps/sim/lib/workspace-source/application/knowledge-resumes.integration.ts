import { db } from '@sim/db'
import { document, documentLastUsed } from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { realtimeNotifyMock } from '@sim/testing/mocks/realtime-notify.mock'
import { uploadsSetupMock } from '@sim/testing/mocks/uploads-setup.mock'
import { compareStrings } from '@sim/utils/string'
import { and, eq, isNull } from 'drizzle-orm'
import { afterEach, describe, expect, vi } from 'vitest'
import {
  actions,
  apply,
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
  REFUNDS,
  reprinted,
  setUp,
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

import { flushContentUse } from '@/lib/content-use/record'
import {
  deleteKnowledgeDocument,
  updateKnowledgeDocument,
  uploadKnowledgeDocument,
} from '@/lib/knowledge/application/documents'
import {
  createKnowledgeBase,
  deleteKnowledgeBaseOperation,
} from '@/lib/knowledge/application/knowledge-bases'
import { readOriginalKnowledgeDocument } from '@/lib/knowledge/application/read-original-document'
import { codes, refusal } from '@/lib/workspace-source/application/workspace-source.test-helpers'

afterEach(() => {
  indexer.release()
  indexer.gate = null
})

const check = knowledgeSuite(
  'WORKSPACE_SOURCE_KNOWLEDGE_RESUMES_REPORT_PATH',
  'workspace-source-knowledge-resumes.json'
)

/** Tags the stored `refunds.md` of `knowledgeBaseId` in the UI, which a replace must carry over. */
async function tagRefunds(knowledgeBaseId: string) {
  await db
    .update(document)
    .set({ tag1: 'gold' })
    .where(and(eq(document.knowledgeBaseId, knowledgeBaseId), eq(document.filename, 'refunds.md')))
}

/** The live documents of `knowledgeBaseId` as name, content hash and first tag. */
async function contents(knowledgeBaseId: string) {
  const rows = await db
    .select({ filename: document.filename, sha256: document.fileSha256, tag1: document.tag1 })
    .from(document)
    .where(and(eq(document.knowledgeBaseId, knowledgeBaseId), isNull(document.deletedAt)))
  return rows.sort((a, b) => compareStrings(a.filename, b.filename))
}

/** Makes the `failOn`-th call of `updateKnowledgeDocument` fail. */
function failUpdate(failOn: number) {
  const update = updateKnowledgeDocument.execute
  let calls = 0
  return vi.spyOn(updateKnowledgeDocument, 'execute').mockImplementation(async (args) => {
    calls += 1
    if (calls === failOn) throw new Error('database unavailable')
    return update.call(updateKnowledgeDocument, args)
  })
}

describe('knowledge bases as workspace source', () => {
  check(
    'an adopt that fails partway leaves the key free, so the next apply adopts again',
    async () => {
      const workspaceId = await newWorkspace()
      const { knowledgeBase: unbound } = await createKnowledgeBase.execute({
        principal: owner,
        input: { workspaceId, name: 'Policies' },
      })
      const failing = failUpload(2)

      const first = await apply(workspaceId, POLICIES).finally(() => failing.mockRestore())

      expect(first.failed).toMatchObject({ key: 'policies', code: 'E_APPLY_FAILED' })
      const second = await apply(workspaceId, POLICIES, { base: first.base })

      expect(second.failed).toBeUndefined()
      expect(actions(second, 'applied')).toEqual(['adopt knowledge-base:policies'])
      expect(await filenames(unbound.id)).toEqual(['refunds.md', 'shipping.txt'])
    }
  )

  check('refuses at plan time two declarations of one knowledge base name', async () => {
    const workspaceId = await newWorkspace()

    const refused = await refusal(
      apply(
        workspaceId,
        {
          files: { ...POLICIES.files, 'knowledge/copy/knowledge.ts': declaration('Policies') },
          docs: POLICIES.docs,
        },
        { carry: 'none' }
      )
    )

    expect(codes(refused.diagnostics)).toEqual(['E_NAME_TAKEN'])
    expect(await knowledgeBases(workspaceId)).toEqual([])
  })

  check(
    'a knowledge base delete refuses one that gained a document after the plan read it',
    async () => {
      const { workspaceId, read } = await setUp()
      const stored = await knowledgeBaseNamed(workspaceId, 'Policies')
      const authorize = deleteKnowledgeBaseOperation.authorize
      const racing = vi
        .spyOn(deleteKnowledgeBaseOperation, 'authorize')
        .mockImplementation(async (args) => {
          const buffer = Buffer.from('Added in the UI.\n')
          await uploadKnowledgeDocument.execute({
            principal: owner,
            input: {
              knowledgeBaseId: stored.id,
              file: {
                buffer,
                filename: 'added.txt',
                fileSize: buffer.byteLength,
                mimeType: 'text/plain',
              },
            },
          })
          return authorize.call(deleteKnowledgeBaseOperation, args)
        })

      const result = await apply(
        workspaceId,
        { files: {}, docs: {} },
        { base: read.base, allowDelete: true }
      ).finally(() => racing.mockRestore())

      expect(result.failed).toMatchObject({ key: 'policies', code: 'E_APPLY_STALE' })
      expect((await knowledgeBases(workspaceId)).map((row) => row.id)).toEqual([stored.id])
    }
  )

  check('documents whose names differ only in letter case are left out of source', async () => {
    const workspaceId = await newWorkspace()
    const { knowledgeBase: created } = await createKnowledgeBase.execute({
      principal: owner,
      input: { workspaceId, name: 'Notes' },
    })
    for (const filename of ['Notes.txt', 'notes.txt']) {
      const buffer = Buffer.from(`${filename}\n`)
      await uploadKnowledgeDocument.execute({
        principal: owner,
        input: {
          knowledgeBaseId: created.id,
          file: { buffer, filename, fileSize: buffer.byteLength, mimeType: 'text/plain' },
        },
      })
    }
    await indexed(workspaceId)

    const read = await get(workspaceId)

    expect(read.blobs).toHaveLength(1)
    expect(codes(read.diagnostics, 'info')).toContain('I_KB_UNMANAGED_DOCS')
  })

  check(
    'a get lists uploaded documents by their recorded hash, downloading only an older one, once',
    async () => {
      const { workspaceId } = await setUp()
      const stored = await knowledgeBaseNamed(workspaceId, 'Policies')
      const [older] = await docs(stored.id)
      await forgetFileHash(older.id)
      const reads = vi.spyOn(readOriginalKnowledgeDocument, 'execute')
      const readIds = () => reads.mock.calls.map(([args]) => args.input.documentId)

      const first = await get(workspaceId)
      const firstReads = readIds()
      const second = await get(workspaceId)
      const allReads = readIds()
      reads.mockRestore()

      expect(firstReads).toEqual([older.id])
      expect(allReads).toEqual([older.id])
      expect(first.blobs.every((blob) => blob.sha256 !== undefined)).toBe(true)
      expect(second.blobs).toEqual(first.blobs)
      // Hashing an original to list it is not a use of the document.
      await flushContentUse()
      expect(
        await db.select().from(documentLastUsed).where(eq(documentLastUsed.documentId, older.id))
      ).toEqual([])
    }
  )

  check(
    'a document whose bytes cannot be read is listed unhashed, not failing the get',
    async () => {
      const { workspaceId } = await setUp()
      const stored = await knowledgeBaseNamed(workspaceId, 'Policies')
      const [broken] = await docs(stored.id)
      await forgetFileHash(broken.id)
      const readOriginal = readOriginalKnowledgeDocument.execute
      const failing = vi
        .spyOn(readOriginalKnowledgeDocument, 'execute')
        .mockImplementation(async (args) => {
          if (args.input.documentId === broken.id) throw new Error('storage unavailable')
          return readOriginal.call(readOriginalKnowledgeDocument, args)
        })

      const read = await get(workspaceId).finally(() => failing.mockRestore())

      const listed = read.blobs.find((blob) => blob.id === broken.id)
      expect(listed).toMatchObject({ path: `knowledge/policies/docs/${broken.filename}` })
      expect(listed?.sha256).toBeUndefined()
      expect(read.blobs.filter((blob) => blob.sha256 !== undefined)).toHaveLength(
        read.blobs.length - 1
      )
      expect(codes(read.diagnostics, 'info')).toContain('I_KB_DOCS_UNHASHED')
    }
  )

  check(
    'a plan never downloads a document named in neither the base nor the directory',
    async () => {
      const { workspaceId, read, dir } = await setUp()
      const stored = await knowledgeBaseNamed(workspaceId, 'Policies')
      const extra = Buffer.from('Uploaded in the UI.\n')
      await uploadKnowledgeDocument.execute({
        principal: owner,
        input: {
          knowledgeBaseId: stored.id,
          file: {
            buffer: extra,
            filename: 'extra.txt',
            fileSize: extra.byteLength,
            mimeType: 'text/plain',
          },
        },
      })
      await indexed(workspaceId)
      const added = (await docs(stored.id)).find((doc) => doc.filename === 'extra.txt')
      if (!added) throw new Error('No extra document')
      await forgetFileHash(added.id)
      const reads = vi.spyOn(readOriginalKnowledgeDocument, 'execute')

      let readIds: string[] = []
      await apply(workspaceId, dir, { base: read.base, dryRun: true }).finally(() => {
        readIds = reads.mock.calls.map(([args]) => args.input.documentId)
        reads.mockRestore()
      })

      expect(readIds).not.toContain(added.id)
    }
  )

  check(
    "a replace stopped before its tags carried over keeps the old document's tags when the next apply finishes it",
    async () => {
      const { workspaceId, read, dir } = await setUp()
      const stored = await knowledgeBaseNamed(workspaceId, 'Policies')
      await tagRefunds(stored.id)
      const v2 = '# Refunds\nWithin 60 days.\n'
      const edited = withDoc(dir, REFUNDS, v2)
      // The tag carry fails, and so does removing the replacement again: as a kill there leaves it.
      const tags = failUpdate(1)
      const deletes = vi
        .spyOn(deleteKnowledgeDocument, 'execute')
        .mockRejectedValueOnce(new Error('storage unavailable'))

      const first = await apply(workspaceId, edited, { base: read.base }).finally(() => {
        tags.mockRestore()
        deletes.mockRestore()
      })
      expect(first.failed).toMatchObject({ key: 'policies' })
      expect(await docs(stored.id)).toHaveLength(3)

      const second = await apply(workspaceId, edited, { base: first.base, carry: 'none' })

      expect(second.failed).toBeUndefined()
      expect(await contents(stored.id)).toEqual([
        { filename: 'refunds.md', sha256: sha256Hex(Buffer.from(v2)), tag1: 'gold' },
        { filename: 'shipping.txt', sha256: expect.any(String), tag1: null },
      ])
    }
  )

  check(
    'a replace stopped before its delete, then edited again, is resumed with the new content and the old tags',
    async () => {
      const { workspaceId, read, dir } = await setUp()
      const stored = await knowledgeBaseNamed(workspaceId, 'Policies')
      await tagRefunds(stored.id)
      const failing = vi
        .spyOn(deleteKnowledgeDocument, 'execute')
        .mockRejectedValueOnce(new Error('storage unavailable'))
        .mockRejectedValueOnce(new Error('storage unavailable'))
      const first = await apply(
        workspaceId,
        withDoc(dir, REFUNDS, '# Refunds\nWithin 60 days.\n'),
        { base: read.base }
      ).finally(() => failing.mockRestore())
      expect(first.failed).toMatchObject({ key: 'policies' })
      expect(await docs(stored.id)).toHaveLength(3)

      const v3 = '# Refunds\nWithin 90 days.\n'
      const again = withDoc(dir, REFUNDS, v3)
      const planned = await apply(workspaceId, again, { base: first.base, dryRun: true })
      expect(codes(planned.diagnostics)).toEqual([])
      const second = await apply(workspaceId, again, { base: first.base })

      expect(second.failed).toBeUndefined()
      expect(await contents(stored.id)).toEqual([
        { filename: 'refunds.md', sha256: sha256Hex(Buffer.from(v3)), tag1: 'gold' },
        { filename: 'shipping.txt', sha256: expect.any(String), tag1: null },
      ])
      const settled = await apply(workspaceId, reprinted(again, second), {
        base: second.base,
        carry: 'none',
      })
      expect(actions(settled)).toEqual(['noop knowledge-base:policies'])
    }
  )

  check(
    'a replace stopped before its rename is finished by the next apply, or replaced again when edited since',
    async () => {
      const { workspaceId, read, dir } = await setUp()
      const stored = await knowledgeBaseNamed(workspaceId, 'Policies')
      await tagRefunds(stored.id)
      const v2 = '# Refunds\nWithin 60 days.\n'
      const renames = failUpdate(2)
      const first = await apply(workspaceId, withDoc(dir, REFUNDS, v2), {
        base: read.base,
      }).finally(() => renames.mockRestore())
      expect(first.failed).toMatchObject({ key: 'policies' })
      expect((await contents(stored.id)).map((doc) => doc.tag1)).toEqual(['gold', null])

      // A get meanwhile prints the replacement under its name.
      const midway = await get(workspaceId)
      expect(midway.blobs.map((blob) => blob.path).sort()).toEqual([
        'knowledge/policies/docs/refunds.md',
        'knowledge/policies/docs/shipping.txt',
      ])

      const v3 = '# Refunds\nWithin 90 days.\n'
      const again = withDoc(dir, REFUNDS, v3)
      const second = await apply(workspaceId, again, { base: first.base })

      expect(second.failed).toBeUndefined()
      expect(await contents(stored.id)).toEqual([
        { filename: 'refunds.md', sha256: sha256Hex(Buffer.from(v3)), tag1: 'gold' },
        { filename: 'shipping.txt', sha256: expect.any(String), tag1: null },
      ])

      // Stopped there again, the same directory finishes it with a rename alone.
      const stopped = failUpdate(2)
      const v4 = withDoc(dir, REFUNDS, '# Refunds\nWithin 120 days.\n')
      const third = await apply(workspaceId, v4, { base: second.base }).finally(() =>
        stopped.mockRestore()
      )
      expect(third.failed).toMatchObject({ key: 'policies' })
      const plan = await apply(workspaceId, v4, { base: third.base, dryRun: true, carry: 'none' })
      expect(codes(plan.diagnostics)).toEqual([])
      expect(plan.needBlobs).toEqual([])
      const fourth = await apply(workspaceId, v4, { base: third.base, carry: 'none' })
      expect(fourth.failed).toBeUndefined()
      expect((await contents(stored.id)).map((doc) => [doc.filename, doc.tag1])).toEqual([
        ['refunds.md', 'gold'],
        ['shipping.txt', null],
      ])
    }
  )
})
