/**
 * Personal API key scopes and the Search API grant against real PostgreSQL, through the route handlers
 * a caller reaches. The table covers every legacy route that authenticates a personal key, and each v2
 * route builder and raw v2 route: a key scoped only to Search or the Assistant must be refused by all
 * of them, while a key from before scopes and a General API key get the same answer. The rest proves
 * who the grant admits, what it does not bypass, and what one admitted call leaves behind.
 */
import { db } from '@sim/db'
import type { PersonalApiKeyScope } from '@sim/db/personal-api-key-scopes'
import {
  apiKey,
  auditLog,
  copilotChats,
  knowledgeBase,
  knowledgeBaseTagDefinitions,
  member,
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  organization,
  organizationMemberActivityDaily,
  permissionGroup,
  permissionGroupMember,
  permissionGroupWorkspace,
  permissions,
  user,
  userTableDefinitions,
  workflow,
  workflowMcpServer,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { authMock, authMockFns } from '@sim/testing'
import {
  mothershipHeadlessLifecycleMock,
  mothershipHeadlessLifecycleMockFns,
} from '@sim/testing/mocks/mothership-headless-lifecycle.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, getTableColumns, inArray, sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth', () => authMock)
vi.mock('@/lib/mothership/application/load-search-integrations', () => ({
  loadCopilotSearchIntegrations: async () => '{"connections":[],"available":[]}',
}))
vi.mock('@/lib/core/utils/after-response', () => ({
  afterResponse: (task: () => Promise<void>) => void task(),
}))
/** The model worker is the one part of an answer no test can run. */
vi.mock('@/lib/mothership/request/lifecycle/headless', () => mothershipHeadlessLifecycleMock)

import { getSimMcpUrl } from '@/lib/api/mcp/urls'
import { hashApiKey } from '@/lib/api-key/crypto'
import { GENERAL_API_SCOPE_REQUIRED } from '@/lib/api-key/policy-messages'
import { hashOAuthToken } from '@/lib/auth/oauth-access-token'
import { OAUTH_ACCESS_TOKEN_PREFIX } from '@/lib/auth/oauth-provider'
import { getSearchMcpUrl } from '@/lib/knowledge/mcp/urls'
import { mintDelegationToken } from '@/lib/mothership/chat/delegation'
import { flushMemberActivity } from '@/lib/organizations/member-activity/record'
import { readUserPermissionConfig } from '@/lib/permission-groups/application/read-user-config'
import { createPermissionGroupRecord } from '@/lib/permission-groups/group-manager'
import { addPermissionGroupMemberRecord } from '@/lib/permission-groups/member-manager'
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
  POST as createPersonalKey,
  GET as listPersonalKeys,
} from '@/app/api/users/me/api-keys/route'
import { GET as usageLimits } from '@/app/api/users/me/usage-limits/route'
import { GET as v1ListAuditLogs } from '@/app/api/v1/audit-logs/route'
import { GET as v1ListFiles } from '@/app/api/v1/files/route'
import { POST as v1KnowledgeSearch } from '@/app/api/v1/knowledge/search/route'
import { GET as v1ListLogs } from '@/app/api/v1/logs/route'
import { POST as v1CreateTable, GET as v1ListTables } from '@/app/api/v1/tables/route'
import { GET as v1ListWorkflows } from '@/app/api/v1/workflows/route'
import { POST as v2Chat } from '@/app/api/v2/chat/route'
import { GET as v2DownloadFile } from '@/app/api/v2/files/[fileId]/route'
import { POST as v2CreateUpload } from '@/app/api/v2/files/uploads/route'
import { POST as v2KnowledgeSearch } from '@/app/api/v2/knowledge/search/route'
import { GET as v2Meta } from '@/app/api/v2/meta/route'
import { POST as v2Search } from '@/app/api/v2/organizations/[organizationId]/search/route'
import { POST as v2CreateTable, GET as v2ListTables } from '@/app/api/v2/tables/route'
import { POST as v2Execute } from '@/app/api/v2/workflows/[workflowId]/execute/route'
import { POST as v2CancelRun } from '@/app/api/v2/workflows/[workflowId]/runs/[runId]/cancel/route'
import { POST as v2ResumeRun } from '@/app/api/v2/workflows/[workflowId]/runs/[runId]/resume/route'
import { POST as v2StageBlobs } from '@/app/api/v2/workspaces/[workspaceId]/source/blobs/route'
import { POST as execute } from '@/app/api/workflows/[id]/execute/route'
import { POST as cancelRun } from '@/app/api/workflows/[id]/executions/[executionId]/cancel/route'
import { GET as runDetail } from '@/app/api/workflows/[id]/executions/[executionId]/route'
import { GET as pausedRun } from '@/app/api/workflows/[id]/paused/[executionId]/route'
import { GET as pausedRuns } from '@/app/api/workflows/[id]/paused/route'
import { GET as readWorkflow } from '@/app/api/workflows/[id]/route'
import { GET as workflowStatus } from '@/app/api/workflows/[id]/status/route'

const ORIGIN = 'http://localhost:3000'
const MCP_HEADERS = { accept: 'application/json, text/event-stream' }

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

type RouteHandler = (request: NextRequest, context: { params: Promise<never> }) => Promise<Response>

interface CallOptions {
  method?: string
  key?: string
  bearer?: string
  body?: unknown
  params?: Record<string, string>
  headers?: Record<string, string>
}

async function call(handler: unknown, path: string, options: CallOptions = {}) {
  const headers = new Headers({ 'x-forwarded-for': '127.0.0.1', ...options.headers })
  if (options.key) headers.set('x-api-key', options.key)
  if (options.bearer) headers.set('authorization', `Bearer ${options.bearer}`)
  if (options.body !== undefined) headers.set('content-type', 'application/json')
  const request = new NextRequest(`${ORIGIN}${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  })
  const response = await (handler as RouteHandler)(request, {
    params: Promise.resolve(options.params ?? {}) as Promise<never>,
  })
  const text = await response.text()
  let body: unknown = text
  try {
    body = JSON.parse(text)
  } catch {}
  return { status: response.status, body, text }
}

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

const mcpCall = (name: string, args: Record<string, unknown>) => ({
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/call',
  params: { name, arguments: args },
})

const tableBody = (label: string) => ({
  workspaceId,
  name: `${label}_${generateId().replaceAll('-', '_')}`,
  schema: { columns: [{ name: 'title', type: 'string' }] },
})

const tagSearch = {
  workspaceId,
  knowledgeBaseIds: knowledgeBaseId,
  tagFilters: [{ tagName: 'Topic', value: 'fixture' }],
}

/**
 * Every surface that authenticates a personal key, and what a General API key gets there. A run or job
 * that does not exist answers 404, which only an admitted key learns.
 */
const SURFACES: {
  name: string
  general: number
  /** What an admitted key is told, where its status alone could be a scope refusal. */
  says?: string
  /** The refusal a scoped key gets: the older authenticator's, or the v2 operation check's. */
  refusal: 'authenticator' | 'operation'
  send: (key: string) => ReturnType<typeof call>
}[] = [
  {
    name: 'v1 read',
    general: 200,
    refusal: 'authenticator',
    send: (key) => call(v1ListTables, `/api/v1/tables?workspaceId=${workspaceId}`, { key }),
  },
  {
    name: 'v1 write',
    general: 200,
    refusal: 'authenticator',
    send: (key) => call(v1CreateTable, '/api/v1/tables', { key, body: tableBody('v1') }),
  },
  {
    name: 'v1 knowledge search',
    general: 200,
    refusal: 'authenticator',
    send: (key) => call(v1KnowledgeSearch, '/api/v1/knowledge/search', { key, body: tagSearch }),
  },
  {
    name: 'v1 workflows',
    general: 200,
    refusal: 'authenticator',
    send: (key) => call(v1ListWorkflows, `/api/v1/workflows?workspaceId=${workspaceId}`, { key }),
  },
  {
    name: 'v1 audit logs',
    general: 403,
    says: 'admin',
    refusal: 'authenticator',
    send: (key) => call(v1ListAuditLogs, '/api/v1/audit-logs', { key }),
  },
  {
    name: 'v1 logs',
    general: 200,
    refusal: 'authenticator',
    send: (key) => call(v1ListLogs, `/api/v1/logs?workspaceId=${workspaceId}`, { key }),
  },
  {
    name: 'v1 files',
    general: 200,
    refusal: 'authenticator',
    send: (key) => call(v1ListFiles, `/api/v1/files?workspaceId=${workspaceId}`, { key }),
  },
  {
    name: 'workflow execution',
    general: 403,
    says: 'Workflow is not deployed',
    refusal: 'authenticator',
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
    refusal: 'authenticator',
    send: (key) =>
      call(workflowMcpPost, `/api/mcp/serve/${mcpServerId}`, {
        key,
        params: { serverId: mcpServerId },
        body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      }),
  },
  {
    name: 'workflow MCP tools/call',
    general: 200,
    refusal: 'authenticator',
    send: (key) =>
      call(workflowMcpPost, `/api/mcp/serve/${mcpServerId}`, {
        key,
        params: { serverId: mcpServerId },
        body: mcpCall('missing_tool', {}),
      }),
  },
  {
    name: 'workflow MCP discovery',
    general: 200,
    refusal: 'authenticator',
    send: (key) => call(mcpDiscover, '/api/mcp/discover', { key }),
  },
  {
    name: 'job status',
    general: 404,
    refusal: 'authenticator',
    send: (key) =>
      call(jobStatus, '/api/jobs/missing-job', { key, params: { jobId: 'missing-job' } }),
  },
  {
    name: 'usage limits',
    general: 200,
    refusal: 'authenticator',
    send: (key) => call(usageLimits, '/api/users/me/usage-limits', { key }),
  },
  {
    name: 'paused runs',
    general: 200,
    refusal: 'authenticator',
    send: (key) =>
      call(pausedRuns, `/api/workflows/${workflowId}/paused`, { key, params: { id: workflowId } }),
  },
  {
    name: 'paused run',
    general: 404,
    refusal: 'authenticator',
    send: (key) =>
      call(pausedRun, `/api/workflows/${workflowId}/paused/${runId}`, {
        key,
        params: { id: workflowId, executionId: runId },
      }),
  },
  {
    name: 'run detail',
    general: 404,
    refusal: 'authenticator',
    send: (key) =>
      call(runDetail, `/api/workflows/${workflowId}/executions/${runId}`, {
        key,
        params: { id: workflowId, executionId: runId },
      }),
  },
  {
    name: 'run cancel',
    general: 404,
    refusal: 'authenticator',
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
    refusal: 'authenticator',
    send: (key) =>
      call(resumeRunDetail, `/api/resume/${workflowId}/${runId}`, {
        key,
        params: { workflowId, executionId: runId },
      }),
  },
  {
    name: 'resume context',
    general: 404,
    refusal: 'authenticator',
    send: (key) =>
      call(resumeContext, `/api/resume/${workflowId}/${runId}/${contextId}`, {
        key,
        params: { workflowId, executionId: runId, contextId },
      }),
  },
  {
    name: 'resume',
    general: 404,
    refusal: 'authenticator',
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
    refusal: 'authenticator',
    send: (key) =>
      call(readWorkflow, `/api/workflows/${workflowId}`, { key, params: { id: workflowId } }),
  },
  {
    name: 'workflow status',
    general: 200,
    refusal: 'authenticator',
    send: (key) =>
      call(workflowStatus, `/api/workflows/${workflowId}/status`, {
        key,
        params: { id: workflowId },
      }),
  },
  {
    name: 'v2 read',
    general: 200,
    refusal: 'operation',
    send: (key) => call(v2ListTables, `/api/v2/tables?workspaceId=${workspaceId}`, { key }),
  },
  {
    name: 'v2 write',
    general: 201,
    refusal: 'operation',
    send: (key) => call(v2CreateTable, '/api/v2/tables', { key, body: tableBody('v2') }),
  },
  {
    name: 'v2 workspace knowledge search',
    general: 200,
    refusal: 'operation',
    send: (key) => call(v2KnowledgeSearch, '/api/v2/knowledge/search', { key, body: tagSearch }),
  },
  {
    name: 'v2 file upload',
    general: 400,
    refusal: 'operation',
    send: (key) => call(v2CreateUpload, '/api/v2/files/uploads', { key, body: {} }),
  },
  {
    name: 'v2 file download',
    general: 404,
    refusal: 'operation',
    send: (key) =>
      call(v2DownloadFile, `/api/v2/files/${runId}?workspaceId=${workspaceId}`, {
        key,
        params: { fileId: runId },
      }),
  },
  {
    name: 'v2 streamed body',
    general: 400,
    refusal: 'operation',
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
    refusal: 'operation',
    send: (key) => call(v2Chat, '/api/v2/chat', { key, body: {} }),
  },
  {
    name: 'v2 workflow execution',
    general: 404,
    refusal: 'operation',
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
    refusal: 'operation',
    send: (key) =>
      call(v2ResumeRun, `/api/v2/workflows/${workflowId}/runs/${runId}/resume`, {
        key,
        params: { workflowId, runId },
        body: { contextId, input: {} },
      }),
  },
  {
    name: 'v2 cancel',
    general: 404,
    refusal: 'operation',
    send: (key) =>
      call(v2CancelRun, `/api/v2/workflows/${workflowId}/runs/${runId}/cancel`, {
        key,
        method: 'POST',
        params: { workflowId, runId },
      }),
  },
  {
    name: 'Sim MCP',
    general: 200,
    refusal: 'operation',
    send: (key) =>
      call(simMcpPost, '/api/mcp', {
        key,
        headers: MCP_HEADERS,
        body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      }),
  },
]

const search = (credential: Pick<CallOptions, 'key' | 'bearer'>, organization = organizationId) =>
  call(v2Search, `/api/v2/organizations/${organization}/search`, {
    ...credential,
    params: { organizationId: organization },
    body: { query: 'zebra-launch-checklist' },
  })

const searchMcp = (credential: Pick<CallOptions, 'key' | 'bearer'>, body: unknown) =>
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
  membershipMode?: 'inherit' | 'explicit'
  members?: string[]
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
    membershipMode: fixture.membershipMode ?? 'inherit',
    config: fixture.config ?? {},
  })
  for (const memberUserId of fixture.members ?? [])
    await db.insert(permissionGroupMember).values({
      id: generateId(),
      permissionGroupId: id,
      organizationId: owner,
      userId: memberUserId,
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

const GRANT = { allowSearchApi: true }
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
    await db
      .delete(permissionGroup)
      .where(inArray(permissionGroup.organizationId, [organizationId, otherOrganizationId]))
    await db.delete(auditLog).where(inArray(auditLog.actorId, [userId, colleagueId]))
  })

  afterAll(async () => {
    await flushMemberActivity()
    await db.delete(copilotChats).where(eq(copilotChats.userId, userId))
    await db.delete(oauthClient).where(eq(oauthClient.clientId, oauthClientId))
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db
      .delete(organization)
      .where(inArray(organization.id, [organizationId, otherOrganizationId]))
    await db.delete(user).where(inArray(user.id, [userId, colleagueId, outsiderId]))
    await db.$client.end()
  })

  function expectRefused(
    { refusal }: (typeof SURFACES)[number],
    response: Awaited<ReturnType<typeof call>>
  ) {
    if (refusal === 'authenticator') {
      expect(response.status, response.text).toBe(401)
      expect(response.text).toContain(GENERAL_API_SCOPE_REQUIRED)
    } else {
      expect(response.status, response.text).toBe(403)
      expect(refusalCode(response.body)).toBe('API_KEY_SCOPE_REQUIRED')
    }
  }

  describe.each(SURFACES)('$name', (surface) => {
    it.each([
      ['Search-only', ['search:read']],
      ['Assistant-only', ['assistant:use']],
    ])('refuses a %s key', async (_name, scopes) => {
      /** Granted, so a refusal can only be about the key's scopes. */
      await seedGroup({ isDefault: true, config: GRANT })
      expectRefused(surface, await surface.send(await seedKey(scopes)))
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
        expectRefused(surface, await surface.send(await seedKey(scopes, { access })))
        expect(await tables()).toHaveLength(before.length)
      })
    }
  )

  it('keeps a read-only key to reads, with or without stored scopes', async () => {
    for (const key of [await seedKey(null, { access: 'read' }), await seedKey(['api:read'])]) {
      const read = await call(v2ListTables, `/api/v2/tables?workspaceId=${workspaceId}`, { key })
      expect(read.status).toBe(200)
      const write = await call(v2CreateTable, '/api/v2/tables', { key, body: tableBody('read') })
      expect(write.status).toBe(403)
      expect(refusalCode(write.body)).toBe('READ_ONLY_API_KEY')
    }
  })

  it('reports each key’s own scopes on meta', async () => {
    const scopes = async (key: string) =>
      ((await call(v2Meta, '/api/v2/meta', { key })).body as { data: { scopes: string[] } }).data
        .scopes
    expect(await scopes(await seedKey(null))).toEqual([
      'api:read',
      'api:write',
      'search:read',
      'assistant:use',
    ])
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

      const general = await searchMcp({ key: generalKey }, mcpCall('search', { query: 'x' }))
      expect(general.status).toBe(403)
      expect(refusalCode(general.body)).toBe('API_KEY_SCOPE_REQUIRED')

      /** A tool the server did not offer is unknown to it, however it is called. */
      for (const [key, tool, args] of [
        [searchKey, 'chat', { query: 'x' }],
        [assistantKey, 'search', { query: 'x' }],
      ] as const) {
        const called = await searchMcp({ key }, mcpCall(tool, args))
        expect(called.text).toContain('not found')
      }
      await vi.waitFor(async () => expect(await auditEntries(searchKey)).toHaveLength(1))
      for (const key of [assistantKey, generalKey]) expect(await auditEntries(key)).toHaveLength(0)
    })

    it.each<[string, GroupFixture[], boolean]>([
      ['no groups', [], false],
      ['a default group without it', [{ isDefault: true }], false],
      ['the default group', [{ isDefault: true, config: GRANT }], true],
      [
        'a group that names them, beside a default without it',
        [{ isDefault: true }, { members: [userId], config: GRANT }],
        true,
      ],
      [
        'an identity-provider group that names them',
        [{ membershipMode: 'explicit', members: [userId], config: GRANT }],
        true,
      ],
      [
        'a group that names them beside the workspace group that governs them',
        [
          { members: [userId], workspaces: [workspaceId] },
          { members: [userId], config: GRANT },
        ],
        true,
      ],
      ['a group that names someone else', [{ members: [colleagueId], config: GRANT }], false],
      [
        'an unnamed group on their workspace',
        [{ workspaces: [workspaceId], config: GRANT }],
        false,
      ],
      [
        'an empty identity-provider group',
        [{ membershipMode: 'explicit', workspaces: [workspaceId], config: GRANT }],
        false,
      ],
      [
        'another organization’s group that names them',
        [{ organization: otherOrganizationId, members: [userId], config: GRANT }],
        false,
      ],
      ['a malformed value', [{ isDefault: true, config: { allowSearchApi: 'true' } }], false],
    ])('admits a key by grant: %s', async (_name, groups, admitted) => {
      for (const group of groups) await seedGroup(group)
      for (const scopes of [['search:read'], null]) {
        const key = await seedKey(scopes)
        const response = await search({ key })
        expect(response.status, response.text).toBe(admitted ? 200 : 403)
        if (!admitted) expect(refusalCode(response.body)).toBe(GRANT_REFUSAL)
        const connected = await searchMcp({ key }, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
        expect(connected.status).toBe(admitted ? 200 : 403)
      }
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

    it('does not exempt an organization owner', async () => {
      const key = await seedKey(['search:read'], { owner: colleagueId })
      expect((await search({ key })).status).toBe(403)
    })

    it('stops at the next request once the grant is taken away', async () => {
      const groupId = await seedGroup({ members: [userId], config: GRANT })
      const key = await seedKey(['search:read'])
      expect((await search({ key })).status).toBe(200)
      await db
        .delete(permissionGroupMember)
        .where(eq(permissionGroupMember.permissionGroupId, groupId))
      expect((await search({ key })).status).toBe(403)

      /** The refused call leaves no entry; the one after it proves the writes were waited for. */
      await db.insert(permissionGroupMember).values({
        id: generateId(),
        permissionGroupId: groupId,
        organizationId,
        userId,
      })
      expect((await search({ key })).status).toBe(200)
      await vi.waitFor(async () => expect(await auditEntries(key)).toHaveLength(2))
      for (const { metadata } of await auditEntries(key))
        expect(metadata).toMatchObject({ status: 'succeeded' })
    })

    it('stands in for the personal key rule and nothing else', async () => {
      await seedGroup({
        isDefault: true,
        config: { disablePersonalApiKeys: true, hideApiKeysTab: true },
      })
      await seedGroup({ members: [userId], config: GRANT })
      const key = await seedKey(['search:read', 'assistant:use', 'api:write'])
      expect((await search({ key })).status).toBe(200)
      expect(await offeredTools(key)).toContain('search')
      const general = await call(v2ListTables, `/api/v2/tables?workspaceId=${workspaceId}`, { key })
      expect(general.status).toBe(403)
      expect(refusalCode(general.body)).toBe('PERSONAL_API_KEYS_DISABLED')

      await db
        .update(permissionGroup)
        .set({ config: { hideKnowledgeBaseTab: true } })
        .where(
          and(
            eq(permissionGroup.organizationId, organizationId),
            eq(permissionGroup.isDefault, true)
          )
        )
      const withoutKnowledge = await search({ key })
      expect(withoutKnowledge.status).toBe(403)
      expect(withoutKnowledge.text).toContain('is not available under your organization')

      await db
        .update(permissionGroup)
        .set({ config: { hideCopilot: true } })
        .where(
          and(
            eq(permissionGroup.organizationId, organizationId),
            eq(permissionGroup.isDefault, true)
          )
        )
      expect((await search({ key })).status).toBe(200)
      const chat = await searchMcp({ key }, mcpCall('chat', { query: 'x' }))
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

      const foreign = await search({ key }, otherOrganizationId)
      expect(foreign.status).toBe(404)

      const expired = await seedKey(['search:read'], { expiresAt: new Date(Date.now() - 1000) })
      expect((await search({ key: expired })).status).toBe(401)

      for (const blocked of [{ suspendedAt: new Date() }, { banned: true }]) {
        await db.update(user).set(blocked).where(eq(user.id, userId))
        expect((await search({ key })).status).toBe(401)
        await db.update(user).set({ suspendedAt: null, banned: false }).where(eq(user.id, userId))
      }

      const [membership] = await db.delete(member).where(eq(member.userId, userId)).returning()
      expect((await search({ key })).status).toBe(404)
      await db.insert(member).values(membership)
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
        body: mcpCall('call_read_operation', {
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

      expect((await search({ key })).status).toBe(200)
      await searchMcp({ key }, mcpCall('search', { query: 'zebra-launch-checklist' }))
      await searchMcp({ key }, mcpCall('search_experts', { query: 'zebra-launch-checklist' }))
      const answered = await searchMcp(
        { key },
        mcpCall('chat', { query: 'zebra-launch-checklist' })
      )
      expect(answered.text).toContain('The answer.')
      const { mockRunHeadlessCopilotLifecycle } = mothershipHeadlessLifecycleMockFns
      mockRunHeadlessCopilotLifecycle.mockClear()
      mockRunHeadlessCopilotLifecycle.mockRejectedValueOnce(new Error('worker unavailable'))
      await searchMcp({ key }, mcpCall('chat', { query: 'zebra-launch-checklist' }))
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
        .select({ surface: organizationMemberActivityDaily.surface })
        .from(organizationMemberActivityDaily)
        .where(eq(organizationMemberActivityDaily.userId, userId))
      expect(activity.map(({ surface }) => surface)).toContain('api')
    })

    it('answers the caller when the audit entry cannot be written', async () => {
      await seedGroup({ isDefault: true, config: GRANT })
      const key = await seedKey(['search:read'])
      const insert = db.insert.bind(db)
      const spy = vi.spyOn(db, 'insert').mockImplementation(((table: never) => {
        if (table === auditLog) throw new Error('audit unavailable')
        return insert(table)
      }) as typeof db.insert)
      try {
        expect((await search({ key })).status).toBe(200)
        await vi.waitFor(() => expect(spy).toHaveBeenCalledWith(auditLog))
      } finally {
        spy.mockRestore()
      }
      expect(await auditEntries(key)).toHaveLength(0)
    })
  })

  describe('creating and managing keys', () => {
    const create = (scopes?: PersonalApiKeyScope[], extra: Record<string, unknown> = {}) =>
      call(createPersonalKey, '/api/users/me/api-keys', {
        body: { name: `Created ${generateId()}`, ...(scopes ? { scopes } : {}), ...extra },
      })
    const list = async () =>
      (await call(listPersonalKeys, '/api/users/me/api-keys')).body as {
        keys: { id: string; scopes: string[] | null }[]
        availableScopes: string[]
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
      const created = await create(['search:read'], { access: 'none' })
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
        const mixed = await create(['api:read', 'api:write', 'search:read', 'assistant:use'])
        expect(mixed.status).toBe(403)
        expect(await keyCount()).toBe(before)
      }
    })

    it('rejects an empty, repeated or unknown scope list', async () => {
      for (const scopes of [[], ['api:read', 'api:read'], ['api:admin']])
        expect((await create(scopes as PersonalApiKeyScope[])).status).toBe(400)
      expect((await create(undefined, { access: 'none' })).status).toBe(400)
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
      await db
        .update(permissionGroup)
        .set({ config: { ...GRANT, hideApiKeysTab: true } })
        .where(eq(permissionGroup.id, groupId))
      expect(await opens()).toBe(true)
    })

    it('offers only the General API to someone in no organization', async () => {
      const [membership] = await db.delete(member).where(eq(member.userId, userId)).returning()
      try {
        expect((await list()).availableScopes).toEqual(['api:read', 'api:write'])
        expect((await create(['search:read'])).status).toBe(403)
      } finally {
        await db.insert(member).values(membership)
      }
    })

    it('lets an admin approve people with a group that targets no workspace', async () => {
      await expect(
        createPermissionGroupRecord(organizationId, colleagueId, { name: 'No list' })
      ).rejects.toMatchObject({ code: 'validation' })
      const group = await createPermissionGroupRecord(organizationId, colleagueId, {
        name: 'Approved for Search',
        workspaceIds: [],
        config: GRANT,
      })
      const key = await seedKey(['search:read'])
      expect((await search({ key })).status).toBe(403)
      await addPermissionGroupMemberRecord(organizationId, group.id, userId, colleagueId)
      expect((await search({ key })).status).toBe(200)
    })

    it('lets someone who lost the grant see and delete their key', async () => {
      const groupId = await seedGroup({
        isDefault: true,
        config: { ...GRANT, hideApiKeysTab: true },
      })
      const created = await create(['search:read'])
      const { id } = (created.body as { key: { id: string } }).key
      await db
        .update(permissionGroup)
        .set({ config: { hideApiKeysTab: true } })
        .where(eq(permissionGroup.id, groupId))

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
