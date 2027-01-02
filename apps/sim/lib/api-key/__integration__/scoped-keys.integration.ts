/**
 * Personal API key scopes and the Search API grant against real PostgreSQL, through the route handlers
 * a caller reaches. The surfaces cover every legacy authenticator, not every route behind one, and each
 * v2 route builder; `copilot-route-inventory.test.ts` holds which v2 operations take another scope.
 */
import { db } from '@sim/db'
import {
  generalApiAccess,
  PERSONAL_API_KEY_SCOPES,
  type PersonalApiKeyScope,
} from '@sim/db/personal-api-key-scopes'
import {
  accessGrant,
  apiKey,
  auditLog,
  copilotChats,
  document,
  knowledgeBase,
  knowledgeBaseTagDefinitions,
  knowledgeConnector,
  member,
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  organization,
  organizationMemberActivityDaily,
  permissionGroup,
  permissionGroupWorkspace,
  permissions,
  user,
  userTableDefinitions,
  workflow,
  workflowMcpServer,
  workspace,
} from '@sim/db/schema'
import { insertAccessGrantFixture } from '@sim/db/testing/access-grant-fixtures'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { authMock, authMockFns } from '@sim/testing'
import {
  mothershipHeadlessLifecycleMock,
  mothershipHeadlessLifecycleMockFns,
} from '@sim/testing/mocks/mothership-headless-lifecycle.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, getTableColumns, inArray, like, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth', () => authMock)
vi.mock('@/lib/mothership/application/load-search-integrations', () => ({
  loadCopilotSearchIntegrations: async () => '{"connections":[],"available":[]}',
}))
const afterResponses = vi.hoisted(() => [] as Promise<void>[])
vi.mock('@/lib/core/utils/after-response', () => ({
  afterResponse: (task: () => Promise<void>) => void afterResponses.push(task()),
}))
/** The real search, which a test can make return more than a surface may hand on. */
vi.mock('@/ee/sim-search/application/organization-tools', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('@/ee/sim-search/application/organization-tools')>()
  return { ...original, searchOrganizationSources: vi.fn(original.searchOrganizationSources) }
})
/** The model worker is the one part of an answer no test can run. */
vi.mock('@/lib/mothership/request/lifecycle/headless', () => mothershipHeadlessLifecycleMock)

import {
  asciiJson,
  call,
  MCP_HEADERS,
  mcpToolCall,
  type RouteCall,
  tableBody,
} from '@/lib/api-key/__integration__/route-call'
import { hashApiKey } from '@/lib/api-key/crypto'
import { GENERAL_API_SCOPE_REQUIRED } from '@/lib/api-key/policy-messages'
import { DELEGATION_KEY_NAME_PREFIX } from '@/lib/api-key/reserved-names'
import { getSimMcpUrl } from '@/lib/api/mcp/urls'
import { hashOAuthToken } from '@/lib/auth/oauth-access-token'
import { OAUTH_ACCESS_TOKEN_PREFIX } from '@/lib/auth/oauth-provider'
import { readKnowledgeDocument } from '@/lib/knowledge/application/documents'
import { searchKnowledge } from '@/lib/knowledge/application/search'
import { mintDelegationToken } from '@/lib/mothership/chat/delegation'
import { flushMemberActivity } from '@/lib/organizations/member-activity/record'
import { readUserPermissionConfig } from '@/lib/permission-groups/application/read-user-config'
import { createPermissionGroupRecord } from '@/lib/permission-groups/group-manager'
import { authorizeWorkspaceSettingsSection } from '@/lib/settings/application/workspace-section-access'
import { GET as jobStatus } from '@/app/api/jobs/[jobId]/route'
import { GET as mcpDiscover } from '@/app/api/mcp/discover/route'
import { POST as simMcpPost } from '@/app/api/mcp/route'
import { POST as searchMcpPost } from '@/app/api/mcp/search/organizations/[organizationId]/route'
import { POST as workflowMcpPost } from '@/app/api/mcp/serve/[serverId]/route'
import {
  GET as resumeContext,
  POST as resumeRun,
} from '@/app/api/resume/[workflowId]/[executionId]/[contextId]/route'
import { GET as resumeRunDetail } from '@/app/api/resume/[workflowId]/[executionId]/route'
import { DELETE as deletePersonalKey } from '@/app/api/users/me/api-keys/[id]/route'
import {
  GET as listPersonalKeys,
  POST as createPersonalKey,
} from '@/app/api/users/me/api-keys/route'
import { GET as usageLimits } from '@/app/api/users/me/usage-limits/route'
import { GET as v1ListAuditLogs } from '@/app/api/v1/audit-logs/route'
import { POST as v1KnowledgeSearch } from '@/app/api/v1/knowledge/search/route'
import { GET as v1ListTables, POST as v1CreateTable } from '@/app/api/v1/tables/route'
import { POST as v2Chat } from '@/app/api/v2/chat/route'
import { GET as v2DownloadFile } from '@/app/api/v2/files/[fileId]/route'
import { GET as v2ReadDocument } from '@/app/api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]/route'
import { POST as v2KnowledgeSearch } from '@/app/api/v2/knowledge/search/route'
import { GET as v2Meta } from '@/app/api/v2/meta/route'
import { GET as v2RetiredWorkspaceReport } from '@/app/api/v2/organizations/[organizationId]/retired-workspaces/[workspaceId]/report/route'
import { POST as v2Search } from '@/app/api/v2/organizations/[organizationId]/search/route'
import { GET as v2ListTables, POST as v2CreateTable } from '@/app/api/v2/tables/route'
import { POST as v2Execute } from '@/app/api/v2/workflows/[workflowId]/execute/route'
import { POST as v2ResumeRun } from '@/app/api/v2/workflows/[workflowId]/runs/[runId]/resume/route'
import { POST as v2StageBlobs } from '@/app/api/v2/workspaces/[workspaceId]/source/blobs/route'
import { POST as execute } from '@/app/api/workflows/[id]/execute/route'
import { POST as cancelRun } from '@/app/api/workflows/[id]/executions/[executionId]/cancel/route'
import { GET as runDetail } from '@/app/api/workflows/[id]/executions/[executionId]/route'
import { GET as pausedRun } from '@/app/api/workflows/[id]/paused/[executionId]/route'
import { GET as pausedRuns } from '@/app/api/workflows/[id]/paused/route'
import { GET as readWorkflow } from '@/app/api/workflows/[id]/route'
import { GET as workflowStatus } from '@/app/api/workflows/[id]/status/route'
import { searchOrganizationSources } from '@/ee/sim-search/application/organization-tools'
import { getSearchMcpUrl } from '@/ee/sim-search/lib/mcp/urls'

const userId = generateId()
const colleagueId = generateId()
const outsiderId = generateId()
const organizationId = generateId()
const otherOrganizationId = generateId()
const workspaceId = generateId()
const workflowId = generateId()
const mcpServerId = generateId()
const knowledgeBaseId = generateId()
const oauthClientId = generateId()
const runId = generateId()
const contextId = generateId()

/** Seeds a key as the column stores it, so a list no form could write can be tried too. */
async function seedKey(
  scopes: string[] | null,
  options: { access?: 'read' | 'write'; owner?: string; expiresAt?: Date } = {}
): Promise<string> {
  const key = `sk-sim-fixture-${generateId()}`
  await db.insert(apiKey).values({
    id: generateId(),
    userId: options.owner ?? userId,
    name: `Fixture ${generateId()}`,
    key,
    keyHash: hashApiKey(key),
    type: 'personal',
    access: options.access ?? (scopes && !scopes.includes('api:write') ? 'read' : 'write'),
    scopes,
    expiresAt: options.expiresAt ?? null,
  })
  return key
}

async function seedToken(scopes: string[], resource: string | null): Promise<string> {
  const raw = generateId()
  await db.insert(oauthAccessToken).values({
    id: generateId(),
    token: hashOAuthToken(raw),
    clientId: oauthClientId,
    userId,
    scopes,
    resource,
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + 3_600_000),
  })
  return `${OAUTH_ACCESS_TOKEN_PREFIX}${raw}`
}

const tagSearch = {
  workspaceId,
  knowledgeBaseIds: knowledgeBaseId,
  tagFilters: [{ tagName: 'Topic', value: 'fixture' }],
}

/** A route a personal key reaches, and what a General API key gets there. */
interface Surface {
  name: string
  general: number
  /** What an admitted key is told, where its status alone could be a scope refusal. */
  says?: string
  send: (key: string) => ReturnType<typeof call>
}

type CallResult = Awaited<ReturnType<typeof call>>

/** Routes behind the older authenticator. A missing run or job answers 404 only to an admitted key. */
const LEGACY_SURFACES: Surface[] = [
  {
    name: 'v1 read',
    general: 200,
    send: (key) => call(v1ListTables, `/api/v1/tables?workspaceId=${workspaceId}`, { key }),
  },
  {
    name: 'v1 write',
    general: 200,
    send: (key) =>
      call(v1CreateTable, '/api/v1/tables', { key, body: tableBody(workspaceId, 'v1') }),
  },
  {
    name: 'v1 knowledge search',
    general: 200,
    send: (key) => call(v1KnowledgeSearch, '/api/v1/knowledge/search', { key, body: tagSearch }),
  },
  {
    name: 'v1 audit logs',
    general: 403,
    says: 'admin',
    send: (key) => call(v1ListAuditLogs, '/api/v1/audit-logs', { key }),
  },
  {
    name: 'workflow execution',
    general: 403,
    says: 'Workflow is not deployed',
    send: (key) =>
      call(execute, `/api/workflows/${workflowId}/execute`, {
        key,
        params: { id: workflowId },
        body: { input: {} },
      }),
  },
  {
    name: 'workflow MCP tools/list',
    general: 200,
    send: (key) =>
      call(workflowMcpPost, `/api/mcp/serve/${mcpServerId}`, {
        key,
        params: { serverId: mcpServerId },
        body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      }),
  },
  {
    name: 'workflow MCP discovery',
    general: 200,
    send: (key) => call(mcpDiscover, '/api/mcp/discover', { key }),
  },
  {
    name: 'job status',
    general: 404,
    send: (key) =>
      call(jobStatus, '/api/jobs/missing-job', { key, params: { jobId: 'missing-job' } }),
  },
  {
    name: 'usage limits',
    general: 200,
    send: (key) => call(usageLimits, '/api/users/me/usage-limits', { key }),
  },
  {
    name: 'paused runs',
    general: 200,
    send: (key) =>
      call(pausedRuns, `/api/workflows/${workflowId}/paused`, { key, params: { id: workflowId } }),
  },
  {
    name: 'paused run',
    general: 404,
    send: (key) =>
      call(pausedRun, `/api/workflows/${workflowId}/paused/${runId}`, {
        key,
        params: { id: workflowId, executionId: runId },
      }),
  },
  {
    name: 'run detail',
    general: 404,
    send: (key) =>
      call(runDetail, `/api/workflows/${workflowId}/executions/${runId}`, {
        key,
        params: { id: workflowId, executionId: runId },
      }),
  },
  {
    name: 'run cancel',
    general: 404,
    send: (key) =>
      call(cancelRun, `/api/workflows/${workflowId}/executions/${runId}/cancel`, {
        key,
        method: 'POST',
        params: { id: workflowId, executionId: runId },
      }),
  },
  {
    name: 'resume detail',
    general: 404,
    send: (key) =>
      call(resumeRunDetail, `/api/resume/${workflowId}/${runId}`, {
        key,
        params: { workflowId, executionId: runId },
      }),
  },
  {
    name: 'resume context',
    general: 404,
    send: (key) =>
      call(resumeContext, `/api/resume/${workflowId}/${runId}/${contextId}`, {
        key,
        params: { workflowId, executionId: runId, contextId },
      }),
  },
  {
    name: 'resume',
    general: 404,
    send: (key) =>
      call(resumeRun, `/api/resume/${workflowId}/${runId}/${contextId}`, {
        key,
        params: { workflowId, executionId: runId, contextId },
        body: { input: {} },
      }),
  },
  {
    name: 'workflow read',
    general: 200,
    send: (key) =>
      call(readWorkflow, `/api/workflows/${workflowId}`, { key, params: { id: workflowId } }),
  },
  {
    name: 'workflow status',
    general: 200,
    send: (key) =>
      call(workflowStatus, `/api/workflows/${workflowId}/status`, {
        key,
        params: { id: workflowId },
      }),
  },
]

/** Routes the operation check guards: each v2 builder, the raw v2 routes, and Sim MCP. */
const V2_SURFACES: Surface[] = [
  {
    name: 'v2 read',
    general: 200,
    send: (key) => call(v2ListTables, `/api/v2/tables?workspaceId=${workspaceId}`, { key }),
  },
  {
    name: 'v2 write',
    general: 201,
    send: (key) =>
      call(v2CreateTable, '/api/v2/tables', { key, body: tableBody(workspaceId, 'v2') }),
  },
  {
    name: 'v2 workspace knowledge search',
    general: 200,
    send: (key) => call(v2KnowledgeSearch, '/api/v2/knowledge/search', { key, body: tagSearch }),
  },
  {
    name: 'v2 organization administration',
    general: 403,
    says: 'admin',
    send: (key) =>
      call(
        v2RetiredWorkspaceReport,
        `/api/v2/organizations/${organizationId}/retired-workspaces/${workspaceId}/report`,
        { key, params: { organizationId, workspaceId } }
      ),
  },
  {
    name: 'v2 file download',
    general: 404,
    send: (key) =>
      call(v2DownloadFile, `/api/v2/files/${runId}?workspaceId=${workspaceId}`, {
        key,
        params: { fileId: runId },
      }),
  },
  {
    name: 'v2 streamed body',
    general: 400,
    send: (key) =>
      call(v2StageBlobs, `/api/v2/workspaces/${workspaceId}/source/blobs`, {
        key,
        params: { workspaceId },
        body: {},
      }),
  },
  {
    name: 'v2 chat',
    general: 400,
    send: (key) => call(v2Chat, '/api/v2/chat', { key, body: {} }),
  },
  {
    name: 'v2 workflow execution',
    general: 404,
    send: (key) =>
      call(v2Execute, `/api/v2/workflows/${runId}/execute`, {
        key,
        params: { workflowId: runId },
        body: { input: {} },
      }),
  },
  {
    name: 'v2 resume',
    general: 404,
    send: (key) =>
      call(v2ResumeRun, `/api/v2/workflows/${workflowId}/runs/${runId}/resume`, {
        key,
        params: { workflowId, runId },
        body: { contextId, input: {} },
      }),
  },
  {
    name: 'Sim MCP',
    general: 200,
    send: (key) =>
      call(simMcpPost, '/api/mcp', {
        key,
        headers: MCP_HEADERS,
        body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      }),
  },
]

function expectAuthenticatorRefusal(response: CallResult) {
  expect(response.status, response.text).toBe(401)
  expect(response.text).toContain(GENERAL_API_SCOPE_REQUIRED)
}

function expectScopeRefusal(response: CallResult) {
  expect(response.status, response.text).toBe(403)
  expect(refusalCode(response.body)).toBe('API_KEY_SCOPE_REQUIRED')
}

const SURFACES = [
  ...LEGACY_SURFACES.map((surface) => ({ ...surface, expectRefused: expectAuthenticatorRefusal })),
  ...V2_SURFACES.map((surface) => ({ ...surface, expectRefused: expectScopeRefusal })),
]

const search = (credential: Pick<RouteCall, 'key' | 'bearer'>, organization = organizationId) =>
  call(v2Search, `/api/v2/organizations/${organization}/search`, {
    ...credential,
    params: { organizationId: organization },
    body: { query: 'zebra-launch-checklist' },
  })

const searchMcp = (credential: Pick<RouteCall, 'key' | 'bearer'>, body: unknown) =>
  call(searchMcpPost, `/api/mcp/search/organizations/${organizationId}`, {
    ...credential,
    headers: MCP_HEADERS,
    params: { organizationId },
    body,
  })

async function offeredTools(key: string): Promise<string[]> {
  const listed = await searchMcp({ key }, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
  expect(listed.status, listed.text).toBe(200)
  const { result } = listed.body as { result: { tools: { name: string }[] } }
  return result.tools.map(({ name }) => name)
}

interface GroupFixture {
  config?: Record<string, unknown>
  isDefault?: boolean
  workspaces?: string[]
  organization?: string
}

async function seedGroup(fixture: GroupFixture): Promise<string> {
  const id = generateId()
  const owner = fixture.organization ?? organizationId
  await db.insert(permissionGroup).values({
    id,
    organizationId: owner,
    name: `Group ${id}`,
    createdBy: userId,
    isDefault: fixture.isDefault ?? false,
    config: fixture.config ?? {},
  })
  for (const target of fixture.workspaces ?? [])
    await db.insert(permissionGroupWorkspace).values({
      id: generateId(),
      permissionGroupId: id,
      organizationId: owner,
      workspaceId: target,
    })
  return id
}

interface GrantFixture {
  userIds?: string[]
  workspaces?: string[]
  organization?: string
}

/** Gives the person `itemKey` through an access grant, everywhere unless `workspaces` are named. */
function seedGrant(itemKey: string, fixture: GrantFixture = {}): Promise<string> {
  return insertAccessGrantFixture(db, {
    organizationId: fixture.organization ?? organizationId,
    userIds: fixture.userIds ?? [userId],
    itemKeys: [itemKey],
    workspaceIds: fixture.workspaces,
  })
}

async function setGroupConfig(groupId: string, config: Record<string, unknown>): Promise<void> {
  await db.update(permissionGroup).set({ config }).where(eq(permissionGroup.id, groupId))
}

/** Runs `test` while the person belongs to no organization. */
async function withoutMembership(test: () => Promise<void>): Promise<void> {
  const [membership] = await db.delete(member).where(eq(member.userId, userId)).returning()
  try {
    await test()
  } finally {
    await db.insert(member).values(membership)
  }
}

const GRANT = { allowSearchApi: true }
const SEARCH_ITEM = 'api:search'
const API_KEYS_ITEM = 'feature:hideApiKeysTab'
const GRANT_REFUSAL = 'PERMISSION_GROUP_CAPABILITY_BLOCKED'

const refusalCode = (body: unknown) =>
  (body as { error?: { details?: { code?: string } } }).error?.details?.code

/** Entries are written without being awaited, so each test counts only those of its own key. */
async function auditEntries(key: string) {
  return db
    .select(getTableColumns(auditLog))
    .from(auditLog)
    .innerJoin(apiKey, eq(sql`${auditLog.metadata}->>'keyId'`, apiKey.id))
    .where(and(eq(auditLog.action, 'search_api.called'), eq(apiKey.keyHash, hashApiKey(key))))
}

describe('personal API key scopes in PostgreSQL', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      [userId, colleagueId, outsiderId].map((id) => ({
        id,
        name: 'Scoped key fixture',
        email: `${id}@scoped-key.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db.insert(organization).values(
      [organizationId, otherOrganizationId].map((id) => ({
        id,
        name: 'Scoped key fixture',
        slug: `scoped-key-${id}`,
      }))
    )
    await db.insert(member).values([
      { id: generateId(), userId, organizationId, role: 'member' },
      { id: generateId(), userId: colleagueId, organizationId, role: 'owner' },
      { id: generateId(), userId: outsiderId, organizationId: otherOrganizationId, role: 'owner' },
    ])
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Scoped key fixture',
      ownerId: colleagueId,
      billedAccountUserId: colleagueId,
      organizationId,
      workspaceMode: 'organization',
      allowPersonalApiKeys: true,
    })
    await db.insert(permissions).values({
      id: generateId(),
      userId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: 'admin',
    })
    await db.insert(workflow).values({
      id: workflowId,
      userId,
      workspaceId,
      name: 'Scoped key fixture',
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(workflowMcpServer).values({
      id: mcpServerId,
      workspaceId,
      createdBy: userId,
      name: 'Scoped key fixture',
    })
    await db
      .insert(knowledgeBase)
      .values({ id: knowledgeBaseId, userId, workspaceId, name: 'Scoped key fixture' })
    await db.insert(knowledgeBaseTagDefinitions).values({
      id: generateId(),
      knowledgeBaseId,
      tagSlot: 'tag1',
      displayName: 'Topic',
      fieldType: 'text',
    })
    await db.insert(oauthClient).values({
      id: oauthClientId,
      clientId: oauthClientId,
      name: 'Scoped key OAuth fixture',
      public: true,
      tokenEndpointAuthMethod: 'none',
      grantTypes: ['authorization_code', 'refresh_token'],
      redirectUris: ['http://127.0.0.1/callback'],
    })
    await db.insert(oauthConsent).values({
      id: generateId(),
      clientId: oauthClientId,
      userId,
      scopes: ['api:read', 'api:write', 'search:read'],
      createdAt: now,
      updatedAt: now,
    })
  })

  beforeEach(() => {
    authMockFns.mockGetSession.mockResolvedValue({
      user: { id: userId, name: 'Scoped key fixture', email: `${userId}@scoped-key.test` },
      session: { id: 'fixture-session' },
    })
    mothershipHeadlessLifecycleMockFns.mockRunHeadlessCopilotLifecycle.mockResolvedValue({
      success: true,
      content: 'The answer.',
      contentBlocks: [],
      toolCalls: [],
    })
  })

  afterEach(async () => {
    await Promise.allSettled(afterResponses.splice(0))
    await db
      .delete(permissionGroup)
      .where(inArray(permissionGroup.organizationId, [organizationId, otherOrganizationId]))
    await db
      .delete(accessGrant)
      .where(inArray(accessGrant.organizationId, [organizationId, otherOrganizationId]))
    await db.delete(auditLog).where(inArray(auditLog.actorId, [userId, colleagueId]))
  })

  afterAll(async () => {
    await flushMemberActivity()
    await db
      .delete(auditLog)
      .where(inArray(auditLog.resourceId, [organizationId, otherOrganizationId]))
    await db.delete(copilotChats).where(eq(copilotChats.userId, userId))
    await db.delete(oauthClient).where(eq(oauthClient.clientId, oauthClientId))
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db
      .delete(organization)
      .where(inArray(organization.id, [organizationId, otherOrganizationId]))
    await db.delete(user).where(inArray(user.id, [userId, colleagueId, outsiderId]))
    await db.$client.end()
  })

  describe.each(SURFACES)('$name', (surface) => {
    it.each([
      ['Search-only', ['search:read']],
      ['Assistant-only', ['assistant:use']],
    ])('refuses a %s key', async (_name, scopes) => {
      /** Granted, so a refusal can only be about the key's scopes. */
      await seedGroup({ isDefault: true, config: GRANT })
      surface.expectRefused(await surface.send(await seedKey(scopes)))
    })

    it('answers a key from before scopes and a new General API key alike', async () => {
      for (const scopes of [null, ['api:write']]) {
        const response = await surface.send(await seedKey(scopes))
        expect(response.status, response.text).toBe(surface.general)
        if (surface.says) expect(response.text).toContain(surface.says)
      }
    })
  })

  describe.each(SURFACES.filter(({ name }) => name === 'v1 write' || name === 'v2 write'))(
    '$name, with a list no form could store',
    (surface) => {
      it.each<[string, string[], 'read'?]>([
        ['an empty list', []],
        ['an unknown scope', ['api:admin']],
        ['write beside read-only access', ['api:write'], 'read'],
      ])('grants nothing for %s, and changes nothing', async (_name, scopes, access) => {
        const tables = () =>
          db
            .select({ id: userTableDefinitions.id })
            .from(userTableDefinitions)
            .where(eq(userTableDefinitions.workspaceId, workspaceId))
        const before = await tables()
        surface.expectRefused(await surface.send(await seedKey(scopes, { access })))
        expect(await tables()).toHaveLength(before.length)
      })
    }
  )

  it('keeps a read-only key from before scopes to reads', async () => {
    const key = await seedKey(null, { access: 'read' })
    const read = await call(v2ListTables, `/api/v2/tables?workspaceId=${workspaceId}`, { key })
    expect(read.status).toBe(200)
    const write = await call(v2CreateTable, '/api/v2/tables', {
      key,
      body: tableBody(workspaceId, 'read'),
    })
    expect(write.status).toBe(403)
    expect(refusalCode(write.body)).toBe('READ_ONLY_API_KEY')
  })

  it('reports each key’s own scopes on meta', async () => {
    const scopes = async (key: string) =>
      ((await call(v2Meta, '/api/v2/meta', { key })).body as { data: { scopes: string[] } }).data
        .scopes
    expect(await scopes(await seedKey(['api:write']))).toEqual(['api:read', 'api:write'])
    expect(await scopes(await seedKey(['search:read']))).toEqual(['search:read'])
  })

  describe('organization Search and the Assistant', () => {
    it('divides Search MCP and the API between the two scopes', async () => {
      await seedGroup({ isDefault: true, config: GRANT })
      const searchKey = await seedKey(['search:read'])
      const assistantKey = await seedKey(['assistant:use'])
      const generalKey = await seedKey(['api:write'])

      const found = await search({ key: searchKey })
      expect(found.status).toBe(200)
      expect(found.body).toMatchObject({
        data: { results: [], retrieval: { status: 'partial' }, live: { accounts: [] } },
      })
      for (const key of [assistantKey, generalKey]) {
        const refused = await search({ key })
        expect(refused.status).toBe(403)
        expect(refusalCode(refused.body)).toBe('API_KEY_SCOPE_REQUIRED')
      }

      const searchTools = await offeredTools(searchKey)
      expect(searchTools).toEqual(expect.arrayContaining(['search', 'read_document']))
      expect(searchTools).not.toContain('chat')
      expect(searchTools).not.toContain('list_my_chat_history')
      expect((await offeredTools(assistantKey)).sort()).toEqual(['chat', 'list_my_chat_history'])

      const general = await searchMcp({ key: generalKey }, mcpToolCall('search', { query: 'x' }))
      expect(general.status).toBe(403)
      expect(refusalCode(general.body)).toBe('API_KEY_SCOPE_REQUIRED')

      /** A tool the server did not offer is unknown to it, however it is called. */
      for (const [key, tool, args] of [
        [searchKey, 'chat', { query: 'x' }],
        [assistantKey, 'search', { query: 'x' }],
      ] as const) {
        const called = await searchMcp({ key }, mcpToolCall(tool, args))
        expect(called.text).toContain('not found')
      }
      /** Entries are written in order, so one admitted after the refusals proves they left none. */
      expect((await search({ key: searchKey })).status).toBe(200)
      await vi.waitFor(async () => expect(await auditEntries(searchKey)).toHaveLength(2))
      for (const key of [assistantKey, generalKey]) expect(await auditEntries(key)).toHaveLength(0)
    })

    it.each<[string, GroupFixture[], GrantFixture | null, boolean]>([
      ['no groups', [], null, false],
      ['a default group without it', [{ isDefault: true }], null, false],
      ['the default group', [{ isDefault: true, config: GRANT }], null, true],
      [
        'the default group, beside a workspace group whose restrictions stay with its workspace',
        [
          { isDefault: true, config: GRANT },
          { workspaces: [workspaceId], config: { hideKnowledgeBaseTab: true } },
        ],
        null,
        true,
      ],
      ['a grant that applies everywhere', [{ isDefault: true }], {}, true],
      [
        'a grant that applies everywhere, beside the workspace group that governs them',
        [{ isDefault: true }, { workspaces: [workspaceId] }],
        {},
        true,
      ],
      [
        'a grant the default group withholds from requests',
        [{ isDefault: true, config: { deniedAccessRequests: [SEARCH_ITEM] } }],
        {},
        false,
      ],
      [
        'a grant on their workspace only',
        [{ isDefault: true }],
        { workspaces: [workspaceId] },
        false,
      ],
      ['a grant to someone else', [{ isDefault: true }], { userIds: [colleagueId] }, false],
      [
        'another organization’s grant',
        [{ isDefault: true }],
        { organization: otherOrganizationId },
        false,
      ],
      [
        'a workspace group on their workspace that turns it on',
        [{ isDefault: true }, { workspaces: [workspaceId], config: GRANT }],
        null,
        false,
      ],
      [
        'a group on no workspace that turns it on',
        [{ isDefault: true }, { config: GRANT }],
        null,
        false,
      ],
      ['a malformed value', [{ isDefault: true, config: { allowSearchApi: 'true' } }], null, false],
    ])('admits a key by grant: %s', async (_name, groups, grant, admitted) => {
      for (const group of groups) await seedGroup(group)
      if (grant) await seedGrant(SEARCH_ITEM, grant)
      for (const scopes of [['search:read'], null]) {
        const key = await seedKey(scopes)
        const response = await search({ key })
        expect(response.status, response.text).toBe(admitted ? 200 : 403)
        if (!admitted) expect(refusalCode(response.body)).toBe(GRANT_REFUSAL)
        const connected = await searchMcp({ key }, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
        expect(connected.status).toBe(admitted ? 200 : 403)
      }
    })

    it('accepts the largest search the contract allows', async () => {
      await seedGroup({ isDefault: true, config: GRANT })
      vi.mocked(searchOrganizationSources).mockResolvedValueOnce({
        results: [],
        retrieval: { status: 'complete' },
      })
      const longest = (length: number, index: number) => `${index}${'é'.repeat(length - 1)}`
      const response = await call(v2Search, `/api/v2/organizations/${organizationId}/search`, {
        key: await seedKey(['search:read']),
        params: { organizationId },
        rawBody: asciiJson({
          query: 'é'.repeat(2000),
          documentIds: Array.from({ length: 20 }, () => 'é'.repeat(4000)),
          source: 'é'.repeat(100),
          sortBy: 'relevance',
          involving: `${'a'.repeat(64)}@${'b'.repeat(63)}.example`,
          topK: 50,
          startDate: '2026-06-01T00:00:00.000+00:00',
          endDate: '2026-06-02T00:00:00.000+00:00',
          modifiedAfter: '2026-06-01T00:00:00.000+00:00',
          modifiedBefore: '2026-06-02T00:00:00.000+00:00',
          nativeQueries: Array.from({ length: 9 }, (_, index) => ({
            provider: 'github',
            query: longest(2000, index),
            accountId: longest(200, index % 3),
            kind: 'repositories',
            project: longest(300, index),
            cursor: longest(4000, index),
            termClauses: Array.from({ length: 10 }, () => 'é'.repeat(500)),
            modifiers: 'é'.repeat(1000),
            keywordOnly: false,
          })),
        }),
      })
      expect(response.status, response.text.slice(0, 500)).toBe(200)
    })

    it('refuses a Search key on a workspace knowledge base below the route too', async () => {
      await seedGroup({ isDefault: true, config: GRANT })
      const run = (scopes: PersonalApiKeyScope[]) =>
        searchKnowledge.execute({
          principal: {
            kind: 'personal_api_key',
            userId,
            keyId: 'fixture-key',
            access: generalApiAccess(scopes) ?? 'read',
            scopes,
          },
          input: {
            workspaceId,
            knowledgeBaseIds: [knowledgeBaseId],
            topK: 1,
            tagFilters: [{ tagName: 'Topic', operator: 'eq', value: 'fixture' }],
          },
        })
      await expect(run(['search:read'])).rejects.toMatchObject({
        detailCode: 'API_KEY_SCOPE_REQUIRED',
      })
      await expect(run(['api:read'])).resolves.toMatchObject({ results: [] })
    })

    it('keeps organization documents from keys without the grant or the scope', async () => {
      const indexId = generateId()
      const documentId = generateId()
      await db.insert(knowledgeBase).values({
        id: indexId,
        userId: colleagueId,
        organizationId,
        name: 'Scoped key fixture',
        isSearchIndex: true,
      })
      const connectorId = generateId()
      await db.insert(knowledgeConnector).values({
        id: connectorId,
        knowledgeBaseId: indexId,
        connectorType: 'google_drive',
        sourceConfig: {},
        accessMode: 'admin',
      })
      await db.insert(document).values({
        id: documentId,
        knowledgeBaseId: indexId,
        connectorId,
        externalId: documentId,
        filename: 'launch.txt',
        fileUrl: `https://fixture.invalid/${documentId}`,
        fileSize: 12,
        mimeType: 'text/plain',
        processingStatus: 'completed',
        acl: ['pub'],
        aclVerifiedAt: new Date(),
      })
      const readAs = (scopes?: PersonalApiKeyScope[]) =>
        readKnowledgeDocument.execute({
          principal: {
            kind: 'personal_api_key',
            userId,
            keyId: 'fixture-key',
            access: 'write',
            scopes: scopes ?? PERSONAL_API_KEY_SCOPES,
          },
          input: { knowledgeBaseId: indexId, documentId },
        })
      try {
        await expect(readAs()).rejects.toMatchObject({ detailCode: GRANT_REFUSAL })
        await expect(readAs(['api:write'])).rejects.toMatchObject({
          detailCode: 'API_KEY_SCOPE_REQUIRED',
        })
        /** The route serves only a workspace's documents, so it conceals this one from every key. */
        for (const scopes of [null, ['api:write']]) {
          const routed = await call(
            v2ReadDocument,
            `/api/v2/knowledge/${indexId}/documents/${documentId}?workspaceId=${workspaceId}`,
            { key: await seedKey(scopes), params: { knowledgeBaseId: indexId, documentId } }
          )
          expect(routed.status, routed.text).toBe(404)
        }
        await seedGroup({ isDefault: true, config: GRANT })
        await expect(readAs()).resolves.toMatchObject({ document: { id: documentId } })
      } finally {
        await db.delete(knowledgeBase).where(eq(knowledgeBase.id, indexId))
      }
    })

    it('replaces a Chat key from before scopes without ending the turn that holds it', async () => {
      const mint = () => mintDelegationToken({ workspaceId, userId })
      const minted = () =>
        db
          .select({ hash: apiKey.keyHash })
          .from(apiKey)
          .where(
            and(eq(apiKey.userId, userId), like(apiKey.name, `${DELEGATION_KEY_NAME_PREFIX}%`))
          )
          .then((rows) => rows.map(({ hash }) => hash).sort())
      const change = (key: string | null, set: Partial<typeof apiKey.$inferInsert>) =>
        db
          .update(apiKey)
          .set(set)
          .where(eq(apiKey.keyHash, hashApiKey(key ?? '')))

      const before = await mint()
      await change(before, { scopes: null })
      const after = await mint()
      expect(after).not.toBe(before)
      expect(await mint()).toBe(after)
      expect(await minted()).toEqual([before, after].map((key) => hashApiKey(key ?? '')).sort())

      const soon = { expiresAt: new Date(Date.now() + 60_000) }
      await change(before, soon)
      await change(after, soon)
      const renewed = await mint()
      expect(await minted()).toEqual([hashApiKey(renewed ?? '')])
    })

    it('refuses the key Chat mints for itself', async () => {
      await seedGroup({ isDefault: true, config: GRANT })
      const key = await mintDelegationToken({ workspaceId, userId })
      if (!key) throw new Error('Chat minted no key')
      const refused = await search({ key })
      expect(refused.status).toBe(403)
      expect(refusalCode(refused.body)).toBe('API_KEY_SCOPE_REQUIRED')
      const read = await call(v2ListTables, `/api/v2/tables?workspaceId=${workspaceId}`, { key })
      expect(read.status).toBe(200)
    })

    it('exempts an organization owner, whom no permission group governs', async () => {
      const key = await seedKey(['search:read'], { owner: colleagueId })
      expect((await search({ key })).status).toBe(200)
    })

    it('stops at the next request once the grant is taken away', async () => {
      await seedGroup({ isDefault: true })
      const grantId = await seedGrant(SEARCH_ITEM)
      const key = await seedKey(['search:read'])
      expect((await search({ key })).status).toBe(200)
      await db.delete(accessGrant).where(eq(accessGrant.id, grantId))
      expect((await search({ key })).status).toBe(403)

      /** The refused call leaves no entry; the one after it proves the writes were waited for. */
      await seedGrant(SEARCH_ITEM)
      expect((await search({ key })).status).toBe(200)
      await vi.waitFor(async () => expect(await auditEntries(key)).toHaveLength(2))
      for (const { metadata } of await auditEntries(key))
        expect(metadata).toMatchObject({ status: 'succeeded' })
    })

    it('stands in for the personal key rule and nothing else', async () => {
      const defaultGroupId = await seedGroup({
        isDefault: true,
        config: { disablePersonalApiKeys: true, hideApiKeysTab: true },
      })
      await seedGrant(SEARCH_ITEM)
      const key = await seedKey(['search:read', 'assistant:use', 'api:write'])
      expect((await search({ key })).status).toBe(200)
      expect(await offeredTools(key)).toContain('search')
      const general = await call(v2ListTables, `/api/v2/tables?workspaceId=${workspaceId}`, { key })
      expect(general.status).toBe(403)
      expect(refusalCode(general.body)).toBe('PERSONAL_API_KEYS_DISABLED')

      await setGroupConfig(defaultGroupId, { hideKnowledgeBaseTab: true })
      const withoutKnowledge = await search({ key })
      expect(withoutKnowledge.status).toBe(403)
      expect(withoutKnowledge.text).toContain('is not available under your organization')

      await setGroupConfig(defaultGroupId, { hideCopilot: true })
      expect((await search({ key })).status).toBe(200)
      const chat = await searchMcp({ key }, mcpToolCall('chat', { query: 'x' }))
      expect(chat.text).toContain('Chat is not available under your organization')
    })

    it('still refuses a caller who lost their standing', async () => {
      await seedGroup({ isDefault: true, config: GRANT })
      await seedGroup({ organization: otherOrganizationId, isDefault: true, config: GRANT })
      const key = await seedKey(['search:read'])

      const malformed = await call(v2Search, '/api/v2/organizations/%E0%A4%A/search', {
        key,
        params: { organizationId: '%E0%A4%A' },
        body: { query: 'x' },
      })
      expect(malformed.status).toBe(404)
      expect((await search({ key }, '')).status).toBe(400)

      const foreign = await search({ key }, otherOrganizationId)
      expect(foreign.status).toBe(404)

      const expired = await seedKey(['search:read'], { expiresAt: new Date(Date.now() - 1000) })
      expect((await search({ key: expired })).status).toBe(401)

      for (const blocked of [{ suspendedAt: new Date() }, { banned: true }]) {
        await db.update(user).set(blocked).where(eq(user.id, userId))
        try {
          expect((await search({ key })).status).toBe(401)
        } finally {
          await db.update(user).set({ suspendedAt: null, banned: false }).where(eq(user.id, userId))
        }
      }

      await withoutMembership(async () => expect((await search({ key })).status).toBe(404))
      expect((await search({ key })).status).toBe(200)
    })

    it('takes the OAuth tokens Search MCP takes, without the grant, and no other', async () => {
      const unbound = await seedToken(['api:read'], null)
      const searchBound = await seedToken(['search:read'], getSearchMcpUrl(organizationId))
      for (const bearer of [unbound, searchBound]) {
        expect((await search({ bearer })).status).toBe(200)
        const listed = await searchMcp({ bearer }, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
        expect(listed.status).toBe(200)
        expect(listed.text).toContain('"chat"')
      }

      const simMcpBound = await seedToken(['api:read', 'api:write'], getSimMcpUrl())
      const otherServer = await seedToken(['search:read'], getSearchMcpUrl(otherOrganizationId))
      for (const bearer of [simMcpBound, otherServer])
        expect((await search({ bearer })).status).toBe(401)

      /** A bound token cannot reach it from inside Sim MCP either: the server does not know the operation. */
      const through = await call(simMcpPost, '/api/mcp', {
        bearer: simMcpBound,
        headers: MCP_HEADERS,
        body: mcpToolCall('call_read_operation', {
          operation: 'searchOrganization',
          params: { organizationId },
          body: { query: 'x' },
        }),
      })
      expect(through.status).toBe(200)
      expect(through.text).toContain('Unknown operation')
    })
  })

  describe('what a call leaves behind', () => {
    it('records one content-free entry per admitted call, failed ones included, and counts it as API use', async () => {
      await seedGroup({ isDefault: true, config: GRANT })
      const key = await seedKey(['search:read', 'assistant:use'])
      const [stored] = await db
        .select()
        .from(apiKey)
        .where(eq(apiKey.keyHash, hashApiKey(key)))

      await flushMemberActivity()
      await db
        .delete(organizationMemberActivityDaily)
        .where(eq(organizationMemberActivityDaily.userId, userId))

      expect((await search({ key })).status).toBe(200)
      await searchMcp({ key }, mcpToolCall('search', { query: 'zebra-launch-checklist' }))
      await searchMcp({ key }, mcpToolCall('search_experts', { query: 'zebra-launch-checklist' }))
      const answered = await searchMcp(
        { key },
        mcpToolCall('chat', { query: 'zebra-launch-checklist' })
      )
      expect(answered.text).toContain('The answer.')
      const { mockRunHeadlessCopilotLifecycle } = mothershipHeadlessLifecycleMockFns
      mockRunHeadlessCopilotLifecycle.mockClear()
      mockRunHeadlessCopilotLifecycle.mockRejectedValueOnce(new Error('worker unavailable'))
      await searchMcp({ key }, mcpToolCall('chat', { query: 'zebra-launch-checklist' }))
      expect(mockRunHeadlessCopilotLifecycle).toHaveBeenCalledOnce()

      await vi.waitFor(async () => expect(await auditEntries(key)).toHaveLength(5))
      const entries = await auditEntries(key)
      for (const entry of entries) {
        expect(entry).toMatchObject({ actorId: userId, resourceId: organizationId })
        expect(entry.metadata).toMatchObject({ keyId: stored.id, keyName: stored.name })
        expect(JSON.stringify(entry)).not.toContain('zebra')
      }
      const calls = entries.map(({ metadata }) => {
        const { kind, tool, status } = metadata as Record<string, string>
        return `${kind}:${tool}:${status}`
      })
      expect(calls.sort()).toEqual([
        'assistant:chat:failed',
        'assistant:chat:succeeded',
        'search:search:succeeded',
        'search:search:succeeded',
        'search:search_experts:succeeded',
      ])

      await flushMemberActivity()
      const activity = await db
        .select({ uses: organizationMemberActivityDaily.eventCount })
        .from(organizationMemberActivityDaily)
        .where(
          and(
            eq(organizationMemberActivityDaily.userId, userId),
            eq(organizationMemberActivityDaily.surface, 'api')
          )
        )
      expect(activity).toEqual([{ uses: 1 }])
    })

    it('records one entry for a chat with an Assistant-only key', async () => {
      await seedGroup({ isDefault: true, config: GRANT })
      const key = await seedKey(['assistant:use'])
      const answered = await searchMcp({ key }, mcpToolCall('chat', { query: 'launch checklist' }))
      expect(answered.text).toContain('The answer.')
      await vi.waitFor(async () => expect(await auditEntries(key)).toHaveLength(1))
      const [{ metadata }] = await auditEntries(key)
      expect(metadata).toMatchObject({ kind: 'assistant', tool: 'chat', status: 'succeeded' })
    })

    it('records a chat answer its links push over the limit as failed', async () => {
      await seedGroup({ isDefault: true, config: GRANT })
      const key = await seedKey(['assistant:use'])
      const result = {
        success: true,
        data: {
          results: [
            { citationId: 'document:one', citationUrl: `https://docs.example/${'x'.repeat(2000)}` },
          ],
        },
      }
      mothershipHeadlessLifecycleMockFns.mockRunHeadlessCopilotLifecycle.mockResolvedValueOnce({
        success: true,
        content: 'See <source>{"id":"document:one"}</source>. '.repeat(600),
        contentBlocks: [],
        toolCalls: [{ id: 'search', name: 'search_workspace', status: 'success', result }],
      })
      const refused = await searchMcp({ key }, mcpToolCall('chat', { query: 'launch checklist' }))
      expect(refused.text).toContain('Result is too large')
      await vi.waitFor(async () => expect(await auditEntries(key)).toHaveLength(1))
      expect((await auditEntries(key))[0].metadata).toMatchObject({ status: 'failed' })
    })

    it('records a result too large to return as failed, on either surface', async () => {
      await seedGroup({ isDefault: true, config: GRANT })
      const key = await seedKey(['search:read', 'assistant:use'])
      const oversized = 'x'.repeat(1024 * 1024 + 1)
      const result = {
        results: [
          {
            documentId: 'fixture',
            title: 'Launch checklist',
            citationUrl: null,
            connectorType: null,
            sourceDate: null,
            sourceContainerUrl: undefined,
            content: oversized,
          },
        ],
        retrieval: { status: 'complete' as const },
      }
      vi.mocked(searchOrganizationSources)
        .mockResolvedValueOnce(result)
        .mockResolvedValueOnce(result)
      mothershipHeadlessLifecycleMockFns.mockRunHeadlessCopilotLifecycle.mockResolvedValueOnce({
        success: true,
        content: oversized,
        contentBlocks: [],
        toolCalls: [],
      })

      expect((await search({ key })).status).toBe(413)
      for (const tool of ['search', 'chat']) {
        const refused = await searchMcp({ key }, mcpToolCall(tool, { query: 'launch checklist' }))
        expect(refused.text.length).toBeLessThan(10_000)
      }
      await vi.waitFor(async () => expect(await auditEntries(key)).toHaveLength(3))
      for (const { metadata } of await auditEntries(key))
        expect(metadata).toMatchObject({ status: 'failed' })
    })
  })

  describe('creating and managing keys', () => {
    const create = (scopes?: PersonalApiKeyScope[], extra: Record<string, unknown> = {}) =>
      call(createPersonalKey, '/api/users/me/api-keys', {
        body: {
          name: `Created ${generateId()}`,
          ...(scopes ? { scopes, access: generalApiAccess(scopes) ?? 'none' } : {}),
          ...extra,
        },
      })
    const list = async () =>
      (await call(listPersonalKeys, '/api/users/me/api-keys')).body as {
        keys: { id: string; scopes: string[] | null }[]
        availableScopes: string[]
        generalApiUsable: boolean
      }
    const keyCount = async () =>
      (await db.select({ id: apiKey.id }).from(apiKey).where(eq(apiKey.userId, userId))).length

    it('stores a General API key as General only', async () => {
      const created = await create()
      expect(created.status, created.text).toBe(200)
      const { id } = (created.body as { key: { id: string } }).key
      const [row] = await db.select().from(apiKey).where(eq(apiKey.id, id))
      expect(row).toMatchObject({ scopes: ['api:write'], access: 'write' })
    })

    it('keeps the older access level narrow for a deployed version that reads only that', async () => {
      await seedGroup({ isDefault: true, config: GRANT })
      const created = await create(['search:read'])
      expect(created.status, created.text).toBe(200)
      const { id } = (created.body as { key: { id: string } }).key
      const [row] = await db.select().from(apiKey).where(eq(apiKey.id, id))
      expect(row).toMatchObject({ scopes: ['search:read'], access: 'read' })
    })

    it.each<[string, Record<string, unknown>, string[]]>([
      ['nothing withheld, nothing granted', {}, ['api:read', 'api:write']],
      ['granted', GRANT, ['api:read', 'api:write', 'search:read', 'assistant:use']],
      [
        'granted with API keys withheld',
        { ...GRANT, hideApiKeysTab: true },
        ['search:read', 'assistant:use'],
      ],
      [
        'granted without Chat',
        { ...GRANT, hideCopilot: true },
        ['api:read', 'api:write', 'search:read'],
      ],
      [
        'granted without knowledge',
        { ...GRANT, hideKnowledgeBaseTab: true },
        ['api:read', 'api:write'],
      ],
      ['API keys withheld', { hideApiKeysTab: true }, []],
    ])('offers and accepts exactly the scopes allowed: %s', async (_name, config, allowed) => {
      await seedGroup({ isDefault: true, config })
      expect((await list()).availableScopes).toEqual(allowed)
      for (const scope of ['api:read', 'api:write', 'search:read', 'assistant:use'] as const) {
        const before = await keyCount()
        const created = await create([scope])
        expect(created.status, `${scope}: ${created.text}`).toBe(
          allowed.includes(scope) ? 200 : 403
        )
        expect(await keyCount()).toBe(before + (allowed.includes(scope) ? 1 : 0))
      }
      /** One scope withheld refuses the whole request. */
      if (allowed.length > 0 && allowed.length < 4) {
        const before = await keyCount()
        const mixed = await create(['api:write', 'search:read', 'assistant:use'])
        expect(mixed.status).toBe(403)
        expect(await keyCount()).toBe(before)
      }
    })

    it('lets a grant that applies everywhere allow General API keys the default group withholds', async () => {
      const defaultGroupId = await seedGroup({ isDefault: true, config: { hideApiKeysTab: true } })
      /** No other group counts at account level, even one that withholds nothing. */
      await seedGroup({ workspaces: [workspaceId] })
      await seedGroup({})
      /** Nor a grant on one workspace, to someone else, or in another organization. */
      await seedGrant(API_KEYS_ITEM, { workspaces: [workspaceId] })
      await seedGrant(API_KEYS_ITEM, { userIds: [colleagueId] })
      await seedGrant(API_KEYS_ITEM, { organization: otherOrganizationId })
      expect((await list()).availableScopes).toEqual([])
      expect((await create(['api:write'])).status).toBe(403)

      const grantId = await seedGrant(API_KEYS_ITEM)
      expect((await list()).availableScopes).toEqual(['api:read', 'api:write'])
      expect((await create(['api:write'])).status).toBe(200)
      /** Search still follows its own grant, which nothing here gives. */
      expect((await create(['search:read'])).status).toBe(403)

      /** A grant lifts only what the default group leaves requestable. */
      await setGroupConfig(defaultGroupId, {
        hideApiKeysTab: true,
        deniedAccessRequests: [API_KEYS_ITEM],
      })
      expect((await list()).availableScopes).toEqual([])

      await setGroupConfig(defaultGroupId, { hideApiKeysTab: true })
      await db.delete(accessGrant).where(eq(accessGrant.id, grantId))
      expect((await list()).availableScopes).toEqual([])
      expect((await create(['api:write'])).status).toBe(403)
    })

    it('says whether a General API key works anywhere, as using one decides', async () => {
      const key = await seedKey(['api:write'])
      const use = () => call(v2ListTables, `/api/v2/tables?workspaceId=${workspaceId}`, { key })
      expect((await list()).generalApiUsable).toBe(true)
      expect((await use()).status).toBe(200)

      /** The person's only workspace sits in a group that withholds personal keys. */
      const groupId = await seedGroup({
        workspaces: [workspaceId],
        config: { disablePersonalApiKeys: true },
      })
      expect((await list()).generalApiUsable).toBe(false)
      expect(refusalCode((await use()).body)).toBe('PERSONAL_API_KEYS_DISABLED')
      /** Creation is still the account's to decide; the page only stops offering it. */
      expect((await list()).availableScopes).toEqual(['api:read', 'api:write'])

      await db.delete(permissionGroup).where(eq(permissionGroup.id, groupId))
      await db
        .update(workspace)
        .set({ allowPersonalApiKeys: false })
        .where(eq(workspace.id, workspaceId))
      try {
        expect((await list()).generalApiUsable).toBe(false)
        expect((await use()).status).toBe(403)
      } finally {
        await db
          .update(workspace)
          .set({ allowPersonalApiKeys: true })
          .where(eq(workspace.id, workspaceId))
      }
      expect((await list()).generalApiUsable).toBe(true)
    })

    it('rejects an empty, repeated or unknown scope list', async () => {
      for (const scopes of [[], ['api:read', 'api:read'], ['api:admin']])
        expect((await create(scopes as PersonalApiKeyScope[])).status).toBe(400)
      expect((await create(undefined, { access: 'none' })).status).toBe(400)
    })

    it.each<[PersonalApiKeyScope[], string | undefined]>([
      [['api:read'], undefined],
      [['api:read'], 'write'],
      [['api:write'], 'read'],
      [['api:write'], 'none'],
      [['search:read'], undefined],
      [['search:read'], 'read'],
      [['api:read', 'api:write'], 'write'],
    ])('rejects %j sent with access %s, and creates nothing', async (scopes, access) => {
      await seedGroup({ isDefault: true, config: GRANT })
      const before = await keyCount()
      expect((await create(scopes, { access })).status).toBe(400)
      expect(await keyCount()).toBe(before)
    })

    it('opens the API keys page to anyone with keys of their own to manage', async () => {
      await db.delete(apiKey).where(eq(apiKey.userId, userId))
      const groupId = await seedGroup({ isDefault: true, config: { hideApiKeysTab: true } })
      const opens = async () => {
        const page = await authorizeWorkspaceSettingsSection({
          workspaceId,
          userId,
          section: 'apikeys',
        })
        const { managesPersonalApiKeys } = await readUserPermissionConfig.execute({
          principal: { kind: 'session', userId, sessionId: 'fixture-session' },
          input: { workspaceId },
        })
        expect(page.allowed).toBe(managesPersonalApiKeys)
        return page.allowed
      }
      expect(await opens()).toBe(false)
      await mintDelegationToken({ workspaceId, userId })
      expect(await opens()).toBe(false)
      await seedKey(['search:read'])
      expect(await opens()).toBe(true)
      await db.delete(apiKey).where(eq(apiKey.userId, userId))
      await setGroupConfig(groupId, { ...GRANT, hideApiKeysTab: true })
      expect(await opens()).toBe(true)

      /** A grant that lets them create nothing opens no page. */
      await withoutMembership(async () => expect(await opens()).toBe(false))
      await setGroupConfig(groupId, { ...GRANT, hideApiKeysTab: true, hideKnowledgeBaseTab: true })
      expect(await opens()).toBe(false)
    })

    it('offers only the General API to someone in no organization', async () => {
      await withoutMembership(async () => {
        expect((await list()).availableScopes).toEqual(['api:read', 'api:write'])
        expect((await create(['search:read'])).status).toBe(403)
      })
    })

    it('gives Search through a grant, never through a group that targets no workspace', async () => {
      await expect(
        createPermissionGroupRecord(organizationId, colleagueId, { name: 'No list' })
      ).rejects.toMatchObject({ code: 'validation' })
      await seedGroup({ isDefault: true })
      await createPermissionGroupRecord(organizationId, colleagueId, {
        name: 'Approved for Search',
        workspaceIds: [],
        config: GRANT,
      })
      const key = await seedKey(['search:read'])
      expect((await search({ key })).status).toBe(403)
      await seedGrant(SEARCH_ITEM)
      expect((await search({ key })).status).toBe(200)
    })

    it('gives Search through a grant in an organization with no default group', async () => {
      await seedGroup({ workspaces: [workspaceId], config: GRANT })
      const key = await seedKey(['search:read'])
      expect((await search({ key })).status).toBe(403)
      await seedGrant(SEARCH_ITEM)
      expect((await search({ key })).status).toBe(200)
    })

    it('lets someone who lost the grant see and delete their key', async () => {
      const groupId = await seedGroup({
        isDefault: true,
        config: { ...GRANT, hideApiKeysTab: true },
      })
      const created = await create(['search:read'])
      const { id } = (created.body as { key: { id: string } }).key
      await setGroupConfig(groupId, { hideApiKeysTab: true })

      const listed = await list()
      expect(listed.availableScopes).toEqual([])
      expect(listed.keys.find((key) => key.id === id)).toMatchObject({ scopes: ['search:read'] })
      const deleted = await call(deletePersonalKey, `/api/users/me/api-keys/${id}`, {
        method: 'DELETE',
        params: { id },
      })
      expect(deleted.status).toBe(200)
      expect((await list()).keys.some((key) => key.id === id)).toBe(false)
    })
  })
})
