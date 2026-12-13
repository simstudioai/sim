import { db } from '@sim/db'
import { document, permissionGroup, permissionGroupWorkspace } from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { realtimeNotifyMock } from '@sim/testing/mocks/realtime-notify.mock'
import { uploadsSetupMock } from '@sim/testing/mocks/uploads-setup.mock'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, vi } from 'vitest'
import {
  actions,
  apply,
  type Directory,
  declaration,
  docs,
  filenames,
  get,
  knowledgeBaseNamed,
  knowledgeBases,
  knowledgeSuite,
  memberId,
  newWorkspace,
  organizationId,
  ownerId,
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

import { deleteKnowledgeDocument } from '@/lib/knowledge/application/documents'
import { codes, refusal } from '@/lib/workspace-source/application/workspace-source.test-helpers'

afterEach(() => {
  indexer.release()
  indexer.gate = null
})

const check = knowledgeSuite(
  'WORKSPACE_SOURCE_KNOWLEDGE_REPLACES_REPORT_PATH',
  'workspace-source-knowledge-replaces.json'
)

describe('knowledge bases as workspace source', () => {
  check(
    'deletes documents and knowledge bases only with --allow-delete, showing document counts',
    async () => {
      const { workspaceId, read, dir } = await setUp()
      const before = await snapshot(workspaceId)
      const withoutShipping: Directory = {
        files: dir.files,
        docs: {
          'knowledge/policies/docs/refunds.md': dir.docs['knowledge/policies/docs/refunds.md'],
        },
      }

      const docRefused = await refusal(
        apply(workspaceId, withoutShipping, { base: read.base, carry: 'none' })
      )
      expect(codes(docRefused.diagnostics)).toEqual(['E_APPLY_DELETE_NOT_ALLOWED'])
      expect(docRefused.diagnostics[0].message).toContain('docs/shipping.txt')

      const kbRefused = await refusal(
        apply(workspaceId, { files: {}, docs: {} }, { base: read.base, carry: 'none' })
      )
      expect(codes(kbRefused.diagnostics)).toEqual(['E_APPLY_DELETE_NOT_ALLOWED'])
      expect(await snapshot(workspaceId)).toEqual(before)

      const dryRun = await apply(
        workspaceId,
        { files: {}, docs: {} },
        { base: read.base, allowDelete: true, dryRun: true, carry: 'none' }
      )
      expect(dryRun.plan).toEqual([
        expect.objectContaining({
          action: 'delete',
          destructive: { what: 'knowledge base', counts: { documents: 2 } },
        }),
      ])

      const deleted = await apply(
        workspaceId,
        { files: {}, docs: {} },
        { base: read.base, allowDelete: true, carry: 'none' }
      )
      expect(deleted.failed).toBeUndefined()
      expect(await knowledgeBases(workspaceId)).toEqual([])
      expect(deleted.base.resources).toEqual({})
    }
  )

  check('refuses a declared document the server holds twice under one name', async () => {
    const { workspaceId } = await setUp()
    const stored = await knowledgeBaseNamed(workspaceId, 'Policies')
    const [refunds] = await docs(stored.id)
    const [row] = await db.select().from(document).where(eq(document.id, refunds.id))
    await db.insert(document).values({ ...row, id: generateId() })
    const read = await get(workspaceId)
    expect(read.blobs.map((blob) => blob.path)).toEqual(['knowledge/policies/docs/shipping.txt'])
    expect(codes(read.diagnostics, 'info')).toEqual(['I_KB_UNMANAGED_DOCS'])
    const before = await snapshot(workspaceId)

    const refused = await refusal(
      apply(workspaceId, { files: read.files, docs: POLICIES.docs }, { base: read.base })
    )

    expect(codes(refused.diagnostics)).toEqual(['E_KB_DOC_AMBIGUOUS'])
    expect(await snapshot(workspaceId)).toEqual(before)
  })

  check('refuses at plan time a member whose permission group withholds uploads', async () => {
    const workspaceId = await newWorkspace({ organizationId })
    const groupId = generateId()
    await db.insert(permissionGroup).values({
      id: groupId,
      organizationId,
      createdBy: ownerId,
      name: `Knowledge uploads withheld ${groupId}`,
      config: { disableKnowledgeBaseFileUpload: true },
      membershipMode: 'inherit',
    })
    await db.insert(permissionGroupWorkspace).values({
      id: generateId(),
      permissionGroupId: groupId,
      workspaceId,
      organizationId,
    })
    const writer = createSessionPrincipal({ userId: memberId, sessionId: generateId() })

    const refused = await refusal(apply(workspaceId, POLICIES, { principal: writer }))

    expect(codes(refused.diagnostics)).toEqual(['E_APPLY_FORBIDDEN'])
    expect(refused.diagnostics.find((finding) => finding.severity === 'error')).toMatchObject({
      kind: 'knowledge-base',
      key: 'policies',
    })
    expect(await knowledgeBases(workspaceId)).toEqual([])
  })

  check(
    'documents not all staged refuse the apply before any write, deletes included, and a resumed run stages only the rest',
    async () => {
      const big = (fill: string) => Buffer.alloc(9_000_000, fill)
      const start: Directory = {
        files: {
          ...POLICIES.files,
          'knowledge/archive/knowledge.ts': declaration('Archive'),
        },
        docs: POLICIES.docs,
      }
      const { workspaceId, read, dir } = await setUp(start)
      const policies = await knowledgeBaseNamed(workspaceId, 'Policies')
      const shipping = (await docs(policies.id)).find((doc) => doc.filename === 'shipping.txt')
      const target: Directory = {
        files: {
          'knowledge/policies/knowledge.ts': dir.files['knowledge/policies/knowledge.ts'],
          'knowledge/faq/knowledge.ts': declaration('FAQ'),
        },
        docs: {
          'knowledge/faq/docs/a.txt': big('a'),
          'knowledge/policies/docs/refunds.md': dir.docs['knowledge/policies/docs/refunds.md'],
          'knowledge/policies/docs/b.txt': big('b'),
          'knowledge/policies/docs/c.txt': big('c'),
          'knowledge/policies/docs/d.txt': big('d'),
        },
      }
      const options = { base: read.base, allowDelete: true }

      const preview = await apply(workspaceId, target, { ...options, dryRun: true, carry: 'none' })
      expect(codes(preview.diagnostics)).toEqual([])
      expect(preview.needBlobs.sort()).toEqual([
        'knowledge/faq/docs/a.txt',
        'knowledge/policies/docs/b.txt',
        'knowledge/policies/docs/c.txt',
        'knowledge/policies/docs/d.txt',
      ])
      // Only a.txt and b.txt staged: the apply is refused and nothing changes, deletes included.
      const before = (await docs(policies.id)).map((doc) => doc.filename)
      const partial = await refusal(
        apply(workspaceId, target, {
          ...options,
          carry: ['knowledge/faq/docs/a.txt', 'knowledge/policies/docs/b.txt'],
        })
      )
      expect(
        partial.diagnostics
          .filter((finding) => finding.severity === 'error')
          .map((finding) => `${finding.code} ${finding.file}`)
          .sort()
      ).toEqual([
        'E_BLOB_MISSING knowledge/policies/docs/c.txt',
        'E_BLOB_MISSING knowledge/policies/docs/d.txt',
      ])
      expect((await docs(policies.id)).map((doc) => doc.filename)).toEqual(before)
      expect((await knowledgeBases(workspaceId)).map((row) => row.name).sort()).toEqual([
        'Archive',
        'Policies',
      ])

      // The resumed run stages only what is missing and plans once more: everything lands.
      const resumedPlan = await apply(workspaceId, target, {
        ...options,
        dryRun: true,
        carry: 'none',
      })
      expect(resumedPlan.needBlobs.sort()).toEqual([
        'knowledge/policies/docs/c.txt',
        'knowledge/policies/docs/d.txt',
      ])
      const two = await apply(workspaceId, target, { ...options, carry: resumedPlan.needBlobs })

      expect(two.failed).toBeUndefined()
      expect(actions(two, 'applied')).toEqual([
        'update knowledge-base:policies',
        'create knowledge-base:faq',
        'delete knowledge-base:archive',
      ])
      const final = await docs(policies.id)
      expect(final.map((doc) => doc.filename)).toEqual(['b.txt', 'c.txt', 'd.txt', 'refunds.md'])
      expect(final.map((doc) => doc.id)).not.toContain(shipping?.id)
      expect((await knowledgeBases(workspaceId)).map((row) => row.name).sort()).toEqual([
        'FAQ',
        'Policies',
      ])
      const saved = reprinted(target, two)

      const settled = await apply(workspaceId, saved, {
        base: two.base,
        allowDelete: true,
        carry: 'none',
      })
      expect(settled.plan.every((change) => change.action === 'noop')).toBe(true)
    }
  )

  check(
    'a replace whose old document cannot be deleted removes its replacement, and the next apply finishes it',
    async () => {
      const { workspaceId, read, dir } = await setUp()
      const stored = await knowledgeBaseNamed(workspaceId, 'Policies')
      const [refunds] = await docs(stored.id)
      const edited = withDoc(dir, REFUNDS, '# Refunds\nWithin 60 days.\n')
      const failing = vi
        .spyOn(deleteKnowledgeDocument, 'execute')
        .mockRejectedValueOnce(new Error('storage unavailable'))

      const first = await apply(workspaceId, edited, { base: read.base }).finally(() =>
        failing.mockRestore()
      )

      expect(first.failed).toMatchObject({ key: 'policies', code: 'E_APPLY_FAILED' })
      expect((await docs(stored.id)).map((doc) => [doc.filename, doc.id])).toEqual([
        ['refunds.md', refunds.id],
        ['shipping.txt', expect.any(String)],
      ])

      const second = await apply(workspaceId, edited, { base: first.base })

      expect(second.failed).toBeUndefined()
      const after = await docs(stored.id)
      expect(after.map((doc) => doc.filename)).toEqual(['refunds.md', 'shipping.txt'])
      expect(after[0].id).not.toBe(refunds.id)
    }
  )

  check(
    'a replace stopped between its upload and its delete is finished by the next apply',
    async () => {
      const { workspaceId, read, dir } = await setUp()
      const stored = await knowledgeBaseNamed(workspaceId, 'Policies')
      const [refunds] = await docs(stored.id)
      const edited = withDoc(dir, REFUNDS, '# Refunds\nWithin 60 days.\n')
      // The old document's delete fails, and so does removing the replacement again.
      const failing = vi
        .spyOn(deleteKnowledgeDocument, 'execute')
        .mockRejectedValueOnce(new Error('storage unavailable'))
        .mockRejectedValueOnce(new Error('storage unavailable'))

      const first = await apply(workspaceId, edited, { base: read.base }).finally(() =>
        failing.mockRestore()
      )

      expect(first.failed).toMatchObject({ key: 'policies' })
      // The replacement stays under the name that names the document it replaces.
      expect(await filenames(stored.id)).toEqual([
        `.sim-replace.${refunds.id}.refunds.md`,
        'refunds.md',
        'shipping.txt',
      ])

      const plan = await apply(workspaceId, edited, {
        base: first.base,
        dryRun: true,
        carry: 'none',
      })
      expect(codes(plan.diagnostics)).toEqual([])
      expect(plan.plan).toMatchObject([
        { action: 'update', key: 'policies', fields: ['docs/refunds.md (replace)'] },
      ])
      expect(plan.needBlobs).toEqual([])

      const second = await apply(workspaceId, edited, { base: first.base, carry: 'none' })

      expect(second.failed).toBeUndefined()
      const after = await docs(stored.id)
      expect(after.map((doc) => doc.filename)).toEqual(['refunds.md', 'shipping.txt'])
      expect(after[0].id).not.toBe(refunds.id)
      const settled = await apply(workspaceId, reprinted(edited, second), {
        base: second.base,
        carry: 'none',
      })
      expect(actions(settled)).toEqual(['noop knowledge-base:policies'])
    }
  )

  check(
    'a chunking change counts the replacement a stopped replace left among the documents keeping their chunks',
    async () => {
      const { workspaceId, read, dir } = await setUp()
      const edited = withDoc(dir, REFUNDS, '# Refunds\nWithin 60 days.\n')
      const failing = vi
        .spyOn(deleteKnowledgeDocument, 'execute')
        .mockRejectedValueOnce(new Error('storage unavailable'))
        .mockRejectedValueOnce(new Error('storage unavailable'))
      const first = await apply(workspaceId, edited, { base: read.base }).finally(() =>
        failing.mockRestore()
      )
      expect(first.failed).toMatchObject({ key: 'policies' })

      const planned = await apply(
        workspaceId,
        {
          ...edited,
          files: {
            ...edited.files,
            [POLICIES_FILE]: declaration('Policies', '\n  chunking: { maxSize: 512 },'),
          },
        },
        { base: first.base, dryRun: true, carry: 'none' }
      )

      // The finished replacement and shipping.txt keep their chunks; the replaced refunds.md goes.
      const chunking = planned.diagnostics.find((finding) => finding.code === 'I_KB_CHUNKING')
      expect(chunking?.message).toContain('2 stored document(s) keep their chunks')
    }
  )
})
