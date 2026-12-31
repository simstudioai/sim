/**
 * A connector held restorable after a disconnect keeps its documents attached and hidden from every
 * read. A detached connector that is not restorable (still releasing its documents) and a live
 * connector stay visible, so the hiding is keyed on `restorable_until` alone.
 */
import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  document,
  embedding,
  knowledgeBase,
  knowledgeConnector,
  organization,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createKnowledgeAclFixtureIds,
  seedKnowledgeAclFixture,
} from '@/lib/knowledge/__integration__/seed-source-access-fixture'
import { createKnowledgeAccessProvider } from '@/lib/knowledge/access/scope'
import { SYSTEM_ACCESS_SCOPE } from '@/lib/knowledge/access/types'
import { queryChunks } from '@/lib/knowledge/chunks/service'
import { getDocuments } from '@/lib/knowledge/documents/service'
import { type KnowledgeSearchMode, retrieveKnowledgeSearch } from '@/lib/knowledge/search/queries'
import {
  attachKnowledgeBaseConnectors,
  getActiveKnowledgeBaseReference,
} from '@/lib/knowledge/service'
import { listExportableDocuments } from '@/lib/knowledge/transfer/export-source'
import { embeddingVectorValues } from '@/lib/knowledge/vector-columns'
import { validateSelectorIds } from '@/lib/workflows/editing/selector-validator'

afterAll(async () => {
  await db.$client.end()
})

describe('documents of a restorable connector', () => {
  const ids = createKnowledgeAclFixtureIds()
  const baseId = generateId()
  const restorableConnectorId = generateId()
  const releasingConnectorId = generateId()
  const liveConnectorId = generateId()
  const emptyRestorableConnectorId = generateId()
  const hidden = generateId()
  const releasing = generateId()
  const live = generateId()
  const upload = generateId()
  const visible = [releasing, live, upload].sort()
  const all = [hidden, ...visible]
  const vector = [0, 0, 0, 0, 1, ...Array<number>(1531).fill(0)]
  const queryVector = {
    vector: JSON.stringify(vector),
    dimensions: 1536 as const,
    model: 'text-embedding-3-small',
  }
  const reader: Principal = { kind: 'session', userId: ids.aliceId, sessionId: 'fixture-session' }
  const actorless: Principal = {
    kind: 'workspace_api_key',
    workspaceId: ids.workspaceId,
    keyId: 'fixture-key',
    access: 'write',
  }

  const accessFor = (principal: Principal) =>
    createKnowledgeAccessProvider(principal, {
      workspaceId: ids.workspaceId,
      knowledgeBaseIds: [baseId],
    })

  beforeAll(async () => {
    await seedKnowledgeAclFixture(ids, { connectorType: 'google_drive' })
    /** The seeded base's connector derives access from the source; these need workspace mode. */
    await db.insert(knowledgeBase).values({
      id: baseId,
      userId: ids.aliceId,
      workspaceId: ids.workspaceId,
      name: 'Disconnected sources',
    })
    const detachedAt = new Date()
    const connector = {
      knowledgeBaseId: baseId,
      connectorType: 'google_drive',
      sourceConfig: {},
      accessMode: 'workspace',
      credentialId: ids.credentialId,
    }
    await db.insert(knowledgeConnector).values([
      {
        ...connector,
        id: restorableConnectorId,
        status: 'disabled',
        detachedAt,
        restorableUntil: new Date(detachedAt.getTime() + 7 * 24 * 60 * 60 * 1000),
      },
      { ...connector, id: releasingConnectorId, status: 'disabled', detachedAt },
      { ...connector, id: liveConnectorId, status: 'active' },
      {
        ...connector,
        id: emptyRestorableConnectorId,
        connectorType: 'notion',
        status: 'disabled',
        detachedAt,
        restorableUntil: new Date(detachedAt.getTime() + 7 * 24 * 60 * 60 * 1000),
      },
    ])
    const connectorOf = new Map([
      [hidden, restorableConnectorId],
      [releasing, releasingConnectorId],
      [live, liveConnectorId],
    ])
    await db.insert(document).values(
      all.map((id) => ({
        id,
        knowledgeBaseId: baseId,
        filename: `${id}.txt`,
        fileUrl: `https://fixture.invalid/${id}`,
        storageKey: `kb/${id}.txt`,
        fileSize: 12,
        mimeType: 'text/plain',
        processingStatus: 'completed' as const,
        tokenCount: 4,
        acl: ['ws'],
        connectorId: connectorOf.get(id) ?? null,
        externalId: connectorOf.has(id) ? id : null,
      }))
    )
    await db.insert(embedding).values(
      all.map((documentId) => ({
        id: generateId(),
        documentId,
        knowledgeBaseId: baseId,
        chunkIndex: 0,
        chunkHash: documentId,
        content: 'Quarterly planning notes',
        contentLength: 24,
        tokenCount: 4,
        startOffset: 0,
        endOffset: 24,
        ...embeddingVectorValues(1536, vector),
      }))
    )
  })

  afterAll(async () => {
    await deleteWorkspaceFixture(db, eq(workspace.id, ids.workspaceId))
    await db.delete(organization).where(eq(organization.id, ids.organizationId))
    await db.delete(user).where(inArray(user.id, [ids.aliceId, ids.bobId]))
  })

  it.each([
    ['vector', reader],
    ['hybrid', reader],
    ['vector', actorless],
    ['hybrid', actorless],
  ] as const)('are not found by %s search', async (searchMode: KnowledgeSearchMode, principal) => {
    const accessProvider = accessFor(principal)
    const result = await retrieveKnowledgeSearch({
      knowledgeBaseIds: [baseId],
      topK: 10,
      access: await accessProvider.get(),
      accessProvider,
      searchMode,
      query: 'quarterly planning',
      queryVector,
    })
    expect(result.rows.map((row) => row.documentId).sort()).toEqual(visible)
  })

  it.each([
    ['a signed-in reader', reader],
    ['an actorless run', actorless],
  ] as const)(
    'are left out of the document list and its total for %s',
    async (_label, principal) => {
      const access = accessFor(principal)
      const { documents, pagination } = await getDocuments(baseId, {}, 'fixture', access)
      expect(documents.map((row) => row.id).sort()).toEqual(visible)
      expect(pagination.total).toBe(visible.length)
    }
  )

  it('are left out of the document list read with the system scope', async () => {
    const { documents } = await getDocuments(baseId, {}, 'fixture', SYSTEM_ACCESS_SCOPE)
    expect(documents.map((row) => row.id).sort()).toEqual(visible)
  })

  it('return no chunks', async () => {
    const access = await accessFor(reader).get()
    expect((await queryChunks(hidden, {}, 'fixture', access)).chunks).toEqual([])
    expect((await queryChunks(live, {}, 'fixture', access)).chunks).toHaveLength(1)
  })

  it('are not counted in the knowledge base totals', async () => {
    const base = await getActiveKnowledgeBaseReference(baseId)
    if (!base) throw new Error('Fixture knowledge base is missing')
    const counted = await attachKnowledgeBaseConnectors(base, accessFor(reader))
    expect(counted.docCount).toBe(visible.length)
    expect(counted.tokenCount).toBe(visible.length * 4)
  })

  it('do not list the connector among the base sources', async () => {
    const base = await getActiveKnowledgeBaseReference(baseId)
    if (!base) throw new Error('Fixture knowledge base is missing')
    const counted = await attachKnowledgeBaseConnectors(base, accessFor(reader))
    expect(counted.connectorTypes).toEqual(['google_drive'])
  })

  it('are not exported', async () => {
    const exported = await listExportableDocuments(baseId)
    expect(exported.map((row) => row.id).sort()).toEqual(visible)
  })

  it('do not validate as selectable documents', async () => {
    const result = await validateSelectorIds('document-selector', all, {
      userId: ids.aliceId,
      workspaceId: ids.workspaceId,
    })
    expect([...result.valid].sort()).toEqual(visible)
    expect(result.invalid).toEqual([hidden])
  })
})
