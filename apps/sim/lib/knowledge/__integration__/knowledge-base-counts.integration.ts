import { writeFileSync } from 'node:fs'
import { db } from '@sim/db'
import {
  credential,
  document,
  knowledgeBase,
  knowledgeConnector,
  knowledgeDocumentObservation,
  organization,
  user,
  workspace,
} from '@sim/db/schema'
import { explainCaptured } from '@sim/db/testing/explain'
import { deleteWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { and, count, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createKnowledgeAclFixtureIds,
  seedKnowledgeAclFixture,
  seedKnowledgeMemberFixture,
} from '@/lib/knowledge/__integration__/seed-source-access-fixture'
import { knowledgeAccessCondition } from '@/lib/knowledge/access/predicate'
import {
  type KnowledgeAccessScope,
  SYSTEM_ACCESS_SCOPE,
  type SystemAccessScope,
  WORKSPACE_ACCESS_TOKENS,
} from '@/lib/knowledge/access/types'
import { ACTIVE_DOCUMENT_CONDITIONS } from '@/lib/knowledge/documents/active'
import { getWorkspaceKnowledgeBases } from '@/lib/knowledge/service'

/**
 * Readable-document counts check access once per connector for documents whose access follows
 * their connector, instead of once per document. These prove the counts equal the per-document
 * predicate for every kind of document and reader, and that a large base no longer runs the
 * predicate for each of its documents, which timed out on the largest bases.
 */
const ids = createKnowledgeAclFixtureIds()
const LARGE_CONNECTOR_DOCUMENTS = 3000
const reports: Array<Record<string, unknown>> = []
let largeBaseId = ''

function userScope(userId: string, tokens: string[]): KnowledgeAccessScope {
  return { kind: 'user', userId, tokens }
}

const scopes: Record<string, KnowledgeAccessScope | SystemAccessScope> = {
  system: SYSTEM_ACCESS_SCOPE,
  workspace: { kind: 'workspace', tokens: WORKSPACE_ACCESS_TOKENS },
  alice: userScope(ids.aliceId, [
    ...WORKSPACE_ACCESS_TOKENS,
    `u:${ids.aliceId}@fixture.test`,
    `s:google-drive:fixture-domain:${ids.aliceId}`,
  ]),
  bob: userScope(ids.bobId, [
    ...WORKSPACE_ACCESS_TOKENS,
    `u:${ids.bobId}@fixture.test`,
    `s:google-drive:fixture-domain:${ids.bobId}`,
  ]),
  withoutWorkspace: userScope(ids.aliceId, ['pub', `u:${ids.aliceId}@fixture.test`]),
}

async function insertConnector(values: Partial<typeof knowledgeConnector.$inferInsert>) {
  const id = generateId()
  await db.insert(knowledgeConnector).values({
    id,
    knowledgeBaseId: ids.knowledgeBaseId,
    connectorType: 'google_drive',
    sourceConfig: {},
    accessMode: 'workspace',
    credentialId: ids.credentialId,
    ...values,
  })
  return id
}

function documentRow(values: Partial<typeof document.$inferInsert>) {
  return {
    id: generateId(),
    knowledgeBaseId: ids.knowledgeBaseId,
    filename: 'fixture.txt',
    fileUrl: 'https://fixture.invalid/document',
    fileSize: 1,
    mimeType: 'text/plain',
    ...values,
  }
}

/** The count every reader must get: the access predicate applied to each live document. */
async function perDocumentTotals(
  knowledgeBaseId: string,
  scope: KnowledgeAccessScope | SystemAccessScope
) {
  const [totals] = await db
    .select({
      docCount: count(),
      tokenCount: sql<number>`COALESCE(SUM(${document.tokenCount}), 0)`.mapWith(Number),
    })
    .from(document)
    .where(
      and(
        eq(document.knowledgeBaseId, knowledgeBaseId),
        ...ACTIVE_DOCUMENT_CONDITIONS,
        knowledgeAccessCondition(scope)
      )
    )
  return totals
}

async function listedTotals(
  knowledgeBaseId: string,
  scope: KnowledgeAccessScope | SystemAccessScope
) {
  const list = await getWorkspaceKnowledgeBases(ids.workspaceId, 'active', { countsFor: scope })
  const base = list.data.find(({ id }) => id === knowledgeBaseId)
  if (!base) throw new Error('Expected the fixture base in the list')
  return { docCount: base.docCount, tokenCount: base.tokenCount }
}

beforeAll(async () => {
  await seedKnowledgeAclFixture(ids, { connectorType: 'google_drive' })
  const adminConnectorId = ids.connectorId
  const members = await seedKnowledgeMemberFixture(ids)
  const [alice] = members.members
  const liveConnectorId = await insertConnector({})
  const archivedConnectorId = await insertConnector({ archivedAt: new Date() })
  const rewritingConnectorId = await insertConnector({ accessRewritePending: true })
  const githubCredentialId = generateId()
  await db.insert(credential).values({
    id: githubCredentialId,
    workspaceId: ids.workspaceId,
    type: 'service_account',
    displayName: 'Fixture GitHub installation',
    createdBy: ids.aliceId,
    providerId: 'github-app-installation',
  })
  const githubConnectorId = await insertConnector({
    connectorType: 'github',
    sourceConfig: { githubRepositoryId: '1' },
    credentialId: githubCredentialId,
  })
  largeBaseId = generateId()
  await db.insert(knowledgeBase).values({
    id: largeBaseId,
    workspaceId: ids.workspaceId,
    userId: ids.aliceId,
    name: 'Large fixture',
  })
  const largeConnectorId = await insertConnector({ knowledgeBaseId: largeBaseId })
  const stale = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000)
  const aliceAcl = [`u:${ids.aliceId}@fixture.test`]
  const aliceMemberAcl = [alice.subjectToken]
  const observed = documentRow({
    connectorId: members.connectorId,
    acl: aliceMemberAcl,
    tokenCount: 2,
  })
  await db.insert(document).values([
    documentRow({ tokenCount: 1 }),
    documentRow({ tokenCount: 3, acl: aliceAcl }),
    documentRow({ tokenCount: 5, aclRequirements: [aliceAcl] }),
    documentRow({ tokenCount: 7, userExcluded: true }),
    documentRow({ tokenCount: 11, archivedAt: new Date() }),
    documentRow({ tokenCount: 13, connectorId: liveConnectorId }),
    documentRow({ tokenCount: 17, connectorId: liveConnectorId }),
    documentRow({ tokenCount: 19, connectorId: liveConnectorId, aclRequirements: [aliceAcl] }),
    documentRow({ tokenCount: 23, connectorId: archivedConnectorId }),
    documentRow({ tokenCount: 29, connectorId: rewritingConnectorId }),
    documentRow({ tokenCount: 31, connectorId: githubConnectorId }),
    documentRow({ tokenCount: 37, connectorId: adminConnectorId }),
    documentRow({
      tokenCount: 41,
      connectorId: adminConnectorId,
      acl: aliceAcl,
      aclVerifiedAt: new Date(),
    }),
    documentRow({
      tokenCount: 43,
      connectorId: adminConnectorId,
      acl: aliceAcl,
      aclVerifiedAt: stale,
    }),
    documentRow({
      tokenCount: 59,
      connectorId: adminConnectorId,
      acl: [`u:${ids.bobId}@fixture.test`],
      aclVerifiedAt: new Date(),
    }),
    observed,
    documentRow({ tokenCount: 47, connectorId: members.connectorId, acl: aliceMemberAcl }),
    documentRow({ tokenCount: 53, connectorId: members.connectorId }),
    documentRow({ tokenCount: 61, connectorId: largeConnectorId }),
  ])
  await db.insert(knowledgeDocumentObservation).values({
    documentId: observed.id,
    memberId: alice.id,
    runId: members.runId,
  })

  /** Rows about as wide as production's, so the planner weighs table reads as it does there. */
  await db.execute(sql`INSERT INTO document
    (id, knowledge_base_id, connector_id, filename, file_url, file_size, mime_type, token_count)
    SELECT ${largeBaseId} || '-' || n, ${largeBaseId}, ${largeConnectorId}, 'bulk.txt',
      'https://fixture.invalid/' || repeat('x', 1000), 1, 'text/plain', 1
    FROM generate_series(1, ${LARGE_CONNECTOR_DOCUMENTS}) AS n`)
  await db
    .insert(document)
    .values([
      documentRow({ knowledgeBaseId: largeBaseId, tokenCount: 5 }),
      documentRow({ knowledgeBaseId: largeBaseId, tokenCount: 7, acl: aliceAcl }),
    ])
  await db.execute(sql`VACUUM ANALYZE document`)
}, 60_000)

afterAll(async () => {
  const reportPath = process.env.KNOWLEDGE_BASE_COUNTS_REPORT_PATH
  if (reportPath) writeFileSync(reportPath, JSON.stringify(reports, null, 2))
  try {
    await deleteWorkspaceFixture(db, eq(workspace.id, ids.workspaceId))
    await db.delete(organization).where(eq(organization.id, ids.organizationId))
    await db.delete(user).where(inArray(user.id, [ids.aliceId, ids.bobId]))
  } finally {
    await db.$client.end()
  }
})

describe('readable document counts on real Postgres', () => {
  it.each(Object.keys(scopes))(
    'counts exactly the documents the %s reader can read, connector by connector',
    async (name) => {
      const scope = scopes[name]
      const expected = await perDocumentTotals(ids.knowledgeBaseId, scope)
      reports.push({ scope: name, expected })
      expect(await listedTotals(ids.knowledgeBaseId, scope)).toEqual(expected)
    }
  )

  it('distinguishes every reader in the fixture', async () => {
    const totals = await Promise.all(
      Object.values(scopes).map((scope) => perDocumentTotals(ids.knowledgeBaseId, scope))
    )
    expect(new Set(totals.map(({ tokenCount }) => tokenCount)).size).toBe(totals.length)
  })

  it('checks access once per connector, not once per document, in a large base', async () => {
    const scope = scopes.alice
    const expected = await perDocumentTotals(largeBaseId, scope)
    expect(expected.docCount).toBeGreaterThan(LARGE_CONNECTOR_DOCUMENTS)
    expect(await listedTotals(largeBaseId, scope)).toEqual(expected)
    const nodes = await explainCaptured(
      db,
      () => getWorkspaceKnowledgeBases(ids.workspaceId, 'active', { countsFor: scope }),
      { match: /cross join lateral/i, analyze: true }
    )
    const connectorChecks = nodes
      .filter((node) => node['Relation Name'] === 'knowledge_connector')
      .reduce((total, node) => total + (node['Actual Loops'] ?? 0), 0)
    const documentScans = nodes.filter(
      (node) => node['Relation Name'] === 'document' && node['Node Type'] !== 'Index Only Scan'
    )
    const documentHeapReads = documentScans.reduce(
      (total, node) =>
        total +
        ((node['Actual Rows'] ?? 0) + (node['Rows Removed by Filter'] ?? 0)) *
          (node['Actual Loops'] ?? 0),
      0
    )
    reports.push({ connectorChecks, documentHeapReads, nodes })
    expect(connectorChecks).toBeGreaterThan(0)
    expect(connectorChecks).toBeLessThan(50)
    expect(documentHeapReads).toBeLessThan(50)
  })
})
