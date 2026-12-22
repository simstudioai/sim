/**
 * Organization Search tools run as the workflow run's person, against real PostgreSQL: the
 * executor delegation is bound to the real workflow, the organization comes from the workspace
 * row, and People's own authorization decides what the person may read. Each case is a way a run
 * could read the directory as someone it is not.
 */
import type {
  ExecutorOrganizationDelegatedPrincipal,
  WorkflowExecutionPrincipal,
} from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  copilotChats,
  copilotMessages,
  environment,
  member,
  memberProfile,
  organization,
  organizationSearchIntegration,
  permissions,
  user,
  workflow,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { encryptSecret } from '@/lib/core/security/encryption'
import {
  addModelInputProvenanceToRequest,
  createModelInputProvenanceRequestMetadata,
} from '@/lib/execution/model-input-provenance'
import type { InternalToolOperationContext } from '@/lib/internal/tool-operations/types'
import {
  listLiveSearchAccounts,
  type LiveContributionItem,
  readLiveDocument,
  searchLiveKnowledge,
} from '@/lib/knowledge/live/application'
import { listDepartments, listPeople } from '@/lib/people/application/use-cases'
import { executeOrganizationSearchTool } from '@/ee/sim-search/internal/execute-tool'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'
import { extractErrorMessage } from '@/tools/error-extractors'

vi.hoisted(() => {
  vi.stubEnv('PEOPLE', 'true')
})

const { searchAvailable, liveItems } = vi.hoisted(() => ({
  searchAvailable: { value: true },
  /**
   * Items a stubbed live search returns, also handed to expert search; null searches the
   * connected sources.
   */
  liveItems: { value: null as LiveContributionItem[] | null },
}))
vi.mock('@/lib/knowledge/live/application', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/knowledge/live/application')>()
  return {
    ...actual,
    searchLiveKnowledge: {
      ...actual.searchLiveKnowledge,
      operation: actual.searchLiveKnowledge.operation,
      execute: async (args: Parameters<typeof actual.searchLiveKnowledge.execute>[0]) => {
        if (!liveItems.value) return actual.searchLiveKnowledge.execute(args)
        args.input.onContributions?.(liveItems.value)
        return {
          query: args.input.query,
          results: liveItems.value.map(({ result }) => result),
          retrieval: { status: 'complete', timedOutLegs: [] },
          live: { backend: 'live', accounts: [], guidance: '' },
        }
      },
    },
  }
})
vi.mock('@/lib/knowledge/access/availability', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/knowledge/access/availability')>()),
  requireOrganizationSearchAvailable: async () => {
    if (!searchAvailable.value)
      throw new OrchestrationError('forbidden', 'Search is not enabled for this organization')
  },
}))

const organizationId = generateId()
const memberUserId = generateId()
const colleagueUserId = generateId()
const colleagueMemberId = generateId()
const outsiderUserId = generateId()
const organizationWorkspaceId = generateId()
const personalWorkspaceId = generateId()
const organizationWorkflowId = generateId()
const personalWorkflowId = generateId()
const colleagueName = `Colleague ${generateId().slice(0, 8)}`
const users = [memberUserId, colleagueUserId, outsiderUserId]

function call(
  context: Partial<InternalToolOperationContext> & { workflowId: string },
  input: unknown,
  toolId = 'organization_search_people'
) {
  return executeOrganizationSearchTool({
    toolId,
    input,
    headers: new Headers(),
    context,
    requestId: generateId(),
  })
}

/** A run of `workflowId` started by `subjectUserId`, as the manual and chat paths delegate it. */
function runAs(subjectUserId: string, workflowId: string, workspaceId: string) {
  return {
    workflowId,
    workspaceId,
    userId: subjectUserId,
    executorDelegationOrigin: { subjectUserId, workflowId },
  }
}

function executorPrincipal(
  overrides: Partial<ExecutorOrganizationDelegatedPrincipal> = {}
): ExecutorOrganizationDelegatedPrincipal {
  const issuedAt = new Date(Date.now() - 1000)
  return {
    kind: 'organization_delegated',
    serviceId: 'executor',
    organizationId,
    subjectUserId: memberUserId,
    delegationId: generateId(),
    audience: 'sim:knowledge',
    issuedAt,
    expiresAt: new Date(issuedAt.getTime() + 60_000),
    resourceScope: { workflowId: organizationWorkflowId, workspaceId: organizationWorkspaceId },
    delegationContext: { kind: 'workflow_execution', workflowId: organizationWorkflowId },
    ...overrides,
  }
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    users.map((id) => ({
      id,
      name: id === colleagueUserId ? colleagueName : `Person ${id.slice(0, 8)}`,
      email: `${id}@organization-search.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db
    .insert(organization)
    .values({ id: organizationId, slug: organizationId, name: 'Search fixture', createdAt: now })
  await db.insert(member).values([
    { id: generateId(), organizationId, userId: memberUserId, role: 'member' },
    { id: colleagueMemberId, organizationId, userId: colleagueUserId, role: 'member' },
  ])
  await insertWorkspaceFixture(db, [
    {
      id: organizationWorkspaceId,
      name: 'Organization workspace',
      ownerId: memberUserId,
      billedAccountUserId: memberUserId,
      organizationId,
    },
    {
      id: personalWorkspaceId,
      name: 'Personal workspace',
      ownerId: memberUserId,
      billedAccountUserId: memberUserId,
    },
  ])
  await db.insert(permissions).values({
    id: generateId(),
    entityType: 'workspace',
    entityId: organizationWorkspaceId,
    userId: memberUserId,
    permissionType: 'admin',
  })
  await db.insert(workflow).values(
    [
      [organizationWorkflowId, organizationWorkspaceId],
      [personalWorkflowId, personalWorkspaceId],
    ].map(([id, workspaceId]) => ({
      id,
      userId: memberUserId,
      workspaceId,
      name: 'Organization Search fixture',
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    }))
  )
})

afterAll(async () => {
  await db
    .delete(workflow)
    .where(inArray(workflow.id, [organizationWorkflowId, personalWorkflowId]))
  await db.delete(permissions).where(eq(permissions.entityId, organizationWorkspaceId))
  await deleteWorkspaceFixture(
    db,
    inArray(workspace.id, [organizationWorkspaceId, personalWorkspaceId])
  )
  await db.delete(organization).where(inArray(organization.id, [organizationId]))
  await db.delete(user).where(inArray(user.id, users))
  vi.unstubAllEnvs()
})

describe('Organization Search tools in a workflow run', () => {
  it("finds a colleague as the run's person, in the workspace's organization", async () => {
    const response = await call(
      runAs(memberUserId, organizationWorkflowId, organizationWorkspaceId),
      { query: colleagueName }
    )
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.person).toMatchObject({
      name: colleagueName,
      email: `${colleagueUserId}@organization-search.test`,
    })
  })

  it("lists the run's person's own chat history, never a colleague's", async () => {
    for (const [userId, question] of [
      [memberUserId, 'my question'],
      [colleagueUserId, 'colleague question'],
    ] as const) {
      const chatId = generateId()
      await db
        .insert(copilotChats)
        .values({ id: chatId, userId, organizationId, type: 'mothership' })
      await db.insert(copilotMessages).values({
        chatId,
        messageId: generateId(),
        role: 'user',
        content: { content: question },
        createdAt: new Date('2026-11-02T10:00:00Z'),
      })
    }

    /** Dates without an offset read as UTC, as the Search MCP reads them. */
    const response = await call(
      runAs(memberUserId, organizationWorkflowId, organizationWorkspaceId),
      { startDate: '2026-11-01T00:00:00', endDate: '2026-11-08T00:00:00' },
      'organization_list_my_chat_history'
    )
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.questions.map((q: { question: string }) => q.question)).toEqual(['my question'])
    expect(body.window).toEqual({
      startDate: '2026-11-01T00:00:00.000Z',
      endDate: '2026-11-08T00:00:00.000Z',
    })
  })

  it("lists the run's person's activity sources in the workflow's organization", async () => {
    await db
      .insert(organizationSearchIntegration)
      .values({ organizationId, connectorType: 'slack', approved: true })
    const response = await call(
      runAs(memberUserId, organizationWorkflowId, organizationWorkspaceId),
      {},
      'organization_list_my_activity'
    )
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.sources.map((source: { source: string }) => source.source)).toEqual(['slack'])
  })

  it('applies the People field filters a workflow passes', async () => {
    const response = await call(
      runAs(memberUserId, organizationWorkflowId, organizationWorkspaceId),
      { email: `${colleagueUserId}@organization-search.test` }
    )
    expect(response.status).toBe(200)
    expect((await response.json()).person).toMatchObject({ name: colleagueName })
  })

  it('names every invalid field of a refused search by its path, in the message the model reads', async () => {
    const response = await call(
      runAs(memberUserId, organizationWorkflowId, organizationWorkspaceId),
      { nativeQueries: [{ source: 'jira', query: 'billing' }], sortBy: 'date', topK: 100 },
      'organization_search'
    )
    expect(response.status).toBe(400)
    const message = extractErrorMessage({ status: 400, data: await response.json() })
    expect(message).toMatch(/^Validation error: /)
    expect(message).toContain('nativeQueries[0].provider: ')
    expect(message).toContain('nativeQueries[0]: Unrecognized key: "source"')
    expect(message).toContain('sortBy: ')
    expect(message).toContain('topK: ')
  })

  it('searches experts in a workflow run, pointing to integrations when no source is connected', async () => {
    const response = await executeOrganizationSearchTool({
      toolId: 'organization_search_experts',
      input: { query: 'billing migration' },
      headers: new Headers(),
      context: runAs(memberUserId, organizationWorkflowId, organizationWorkspaceId),
      requestId: generateId(),
    })
    expect(response.status).toBe(200)
    /** Slack is approved but not connected, so it is named with where to connect it. */
    expect(await response.json()).toMatchObject({
      experts: [],
      sources: [
        {
          source: 'slack',
          status: 'not_connected',
          connect: { providerId: 'slack', url: expect.stringContaining('/integrations') },
        },
      ],
      coverage: 'partial',
      note: expect.stringMatching(/no connected sources.*\/integrations/),
    })
  })

  it('refuses a run in an organization without Search', async () => {
    searchAvailable.value = false
    try {
      const response = await call(
        runAs(memberUserId, organizationWorkflowId, organizationWorkspaceId),
        { query: colleagueName }
      )
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({
        error: 'Search is not enabled for this organization',
      })
    } finally {
      searchAvailable.value = true
    }
  })

  it.each([
    ['another member', () => colleagueUserId],
    ['a workspace API key', () => null],
  ])('refuses a run resumed by %s', async (_resumer, resumer) => {
    const run = runAs(memberUserId, organizationWorkflowId, organizationWorkspaceId)
    const response = await call(
      {
        ...run,
        executorDelegationOrigin: {
          ...run.executorDelegationOrigin,
          resumedBy: { subjectUserId: resumer() },
        },
      },
      { query: colleagueName }
    )
    expect(response.status).toBe(403)
    expect((await response.json()).error).toMatch(/resumed by someone else/)
  })

  it('searches as the person who started a run they resumed themselves', async () => {
    const run = runAs(memberUserId, organizationWorkflowId, organizationWorkspaceId)
    const response = await call(
      {
        ...run,
        executorDelegationOrigin: {
          ...run.executorDelegationOrigin,
          resumedBy: { subjectUserId: memberUserId },
        },
      },
      { query: colleagueName }
    )
    expect(response.status).toBe(200)
  })

  it.each([
    ['organization_search_people', { query: colleagueName }],
    ['organization_list_my_chat_history', { startDate: '2026-11-01T00:00:00Z' }],
    ['organization_list_my_activity', {}],
  ] as const)(
    'refuses a scheduled run of %s, which has no person to act as',
    async (toolId, input) => {
      const response = await call(
        {
          workflowId: organizationWorkflowId,
          workspaceId: organizationWorkspaceId,
          userId: memberUserId,
          executorDelegationOrigin: {
            workflowId: organizationWorkflowId,
            principal: {
              kind: 'system',
              serviceId: 'schedule',
              workspaceId: organizationWorkspaceId,
              workflowId: organizationWorkflowId,
            },
          },
        },
        input,
        toolId
      )
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({
        error: expect.stringContaining('scheduled and webhook triggers run without a user'),
      })
    }
  )

  it.each<[string, WorkflowExecutionPrincipal]>([
    [
      'a webhook run whose sender is an external user',
      {
        kind: 'system',
        serviceId: 'webhook',
        workspaceId: organizationWorkspaceId,
        workflowId: organizationWorkflowId,
        webhookId: 'webhook-1',
        provider: 'slack',
        subject: {
          kind: 'external_user',
          provider: 'slack',
          tenantId: 'T-EXTERNAL',
          subjectId: 'U-EXTERNAL',
        },
      },
    ],
    [
      'a run started with a workspace API key',
      {
        kind: 'workspace_api_key',
        keyId: 'key-1',
        workspaceId: organizationWorkspaceId,
        access: 'read',
      },
    ],
  ])('refuses %s, which has no Sim user to search as', async (_case, principal) => {
    const response = await call(
      {
        workflowId: organizationWorkflowId,
        workspaceId: organizationWorkspaceId,
        userId: memberUserId,
        executorDelegationOrigin: {
          workflowId: organizationWorkflowId,
          principal,
        },
      },
      { query: colleagueName }
    )
    expect(response.status).toBe(403)
  })

  it('projects a run secret in the query out of what the directory returns', async () => {
    const { encrypted } = await encryptSecret(colleagueName)
    await db
      .insert(environment)
      .values({ id: memberUserId, userId: memberUserId, variables: { COLLEAGUE: encrypted } })
    try {
      const registry = new ResolvedSecretTraceRegistry(
        [{ name: 'COLLEAGUE', plaintext: colleagueName, encryptedValue: encrypted }],
        { userId: memberUserId, workspaceId: organizationWorkspaceId }
      )
      registry.recordResolvedAtInputPath('COLLEAGUE', colleagueName, ['query'])
      const headers = new Headers()
      const input = addModelInputProvenanceToRequest(
        { query: colleagueName },
        headers,
        createModelInputProvenanceRequestMetadata(registry, [['query']])
      )
      const response = await executeOrganizationSearchTool({
        toolId: 'organization_search_people',
        input,
        headers,
        context: runAs(memberUserId, organizationWorkflowId, organizationWorkspaceId),
        requestId: generateId(),
      })
      expect(response.status).toBe(200)
      const text = await response.text()
      expect(text).toContain('organization-search.test')
      expect(text).not.toContain(colleagueName)
    } finally {
      await db.delete(environment).where(eq(environment.userId, memberUserId))
    }
  })

  it('projects a run secret in an expert filter out of the profiles expert search returns', async () => {
    const team = `Team ${generateId().slice(0, 8)}`
    const { encrypted } = await encryptSecret(team)
    await db.insert(memberProfile).values({ memberId: colleagueMemberId, department: team })
    await db
      .insert(environment)
      .values({ id: memberUserId, userId: memberUserId, variables: { TEAM: encrypted } })
    liveItems.value = [
      {
        provider: 'jira',
        rank: 1,
        contributors: [{ role: 'assignee', email: `${colleagueUserId}@organization-search.test` }],
        result: {
          documentId: 'ENG-1',
          knowledgeBaseId: '',
          knowledgeBaseName: 'jira',
          documentName: 'Billing migration',
          sourceUrl: 'https://example.test/ENG-1',
          connectorType: 'jira',
          sourceModifiedAt: null,
          sourceDate: null,
          author: null,
          content: '',
          chunkIndex: 0,
          similarity: 1,
        },
      },
    ]
    try {
      const registry = new ResolvedSecretTraceRegistry(
        [{ name: 'TEAM', plaintext: team, encryptedValue: encrypted }],
        { userId: memberUserId, workspaceId: organizationWorkspaceId }
      )
      registry.recordResolvedAtInputPath('TEAM', team, ['department'])
      const headers = new Headers()
      const input = addModelInputProvenanceToRequest(
        { query: 'billing migration', department: team },
        headers,
        createModelInputProvenanceRequestMetadata(registry, [['department']])
      )
      const response = await executeOrganizationSearchTool({
        toolId: 'organization_search_experts',
        input,
        headers,
        context: runAs(memberUserId, organizationWorkflowId, organizationWorkspaceId),
        requestId: generateId(),
      })
      expect(response.status).toBe(200)
      const text = await response.text()
      expect(text).toContain(colleagueName)
      expect(text).not.toContain(team)
    } finally {
      liveItems.value = null
      await db.delete(environment).where(eq(environment.userId, memberUserId))
      await db.delete(memberProfile).where(eq(memberProfile.memberId, colleagueMemberId))
    }
  })

  it('projects a run secret in the involving filter out of what the sources return', async () => {
    const colleagueEmail = `${colleagueUserId}@organization-search.test`
    const { encrypted } = await encryptSecret(colleagueEmail)
    await db
      .insert(environment)
      .values({ id: memberUserId, userId: memberUserId, variables: { PERSON: encrypted } })
    liveItems.value = [
      {
        provider: 'jira',
        rank: 1,
        contributors: [],
        result: {
          documentId: 'ENG-2',
          knowledgeBaseId: '',
          knowledgeBaseName: 'jira',
          documentName: 'Handover',
          sourceUrl: 'https://example.test/ENG-2',
          connectorType: 'jira',
          sourceModifiedAt: null,
          sourceDate: null,
          author: null,
          content: `Assigned to ${colleagueEmail} for the handover`,
          chunkIndex: 0,
          similarity: 1,
        },
      },
    ]
    try {
      const registry = new ResolvedSecretTraceRegistry(
        [{ name: 'PERSON', plaintext: colleagueEmail, encryptedValue: encrypted }],
        { userId: memberUserId, workspaceId: organizationWorkspaceId }
      )
      registry.recordResolvedAtInputPath('PERSON', colleagueEmail, ['involving'])
      const headers = new Headers()
      const input = addModelInputProvenanceToRequest(
        { query: 'handover', involving: colleagueEmail },
        headers,
        createModelInputProvenanceRequestMetadata(registry, [['involving']])
      )
      const response = await executeOrganizationSearchTool({
        toolId: 'organization_search',
        input,
        headers,
        context: runAs(memberUserId, organizationWorkflowId, organizationWorkspaceId),
        requestId: generateId(),
      })
      expect(response.status).toBe(200)
      const text = await response.text()
      expect(text).toContain('for the handover')
      expect(text).not.toContain(colleagueEmail)
    } finally {
      liveItems.value = null
      await db.delete(environment).where(eq(environment.userId, memberUserId))
    }
  })

  it("refuses a person who is not a member of the workflow's organization", async () => {
    const response = await call(
      runAs(outsiderUserId, organizationWorkflowId, organizationWorkspaceId),
      { query: colleagueName }
    )
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({
      error:
        'Organization not found for this account or key. Sign in with an account that belongs to the organization, or use one of its keys.',
    })
  })

  it('takes the organization from the workflow, refusing one outside any organization', async () => {
    const response = await call(
      {
        ...runAs(memberUserId, personalWorkflowId, personalWorkspaceId),
        organizationId,
        workspaceId: organizationWorkspaceId,
      },
      { query: colleagueName }
    )
    expect(response.status).toBe(403)
    expect((await response.json()).error).toMatch(/belong to an organization/)
  })
})

describe('executor organization delegation', () => {
  it('reaches the organization forms of knowledge search and read, and nothing a workflow is not admitted to', async () => {
    const principal = executorPrincipal()
    await expect(
      searchLiveKnowledge.execute({
        principal,
        input: { organizationId, query: 'billing', topK: 5, surface: 'workflow' },
      })
    ).resolves.toMatchObject({ results: [] })
    await expect(
      readLiveDocument.execute({
        principal,
        input: {
          organizationId,
          documentId: 'not-a-live-reference',
          surface: 'workflow',
          limit: 1,
          resultSecretRegistry: new ResolvedSecretTraceRegistry(),
        },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
    await expect(
      listLiveSearchAccounts.execute({ principal, input: { organizationId } })
    ).rejects.toThrow(/cannot perform/)
  })

  const issuedAt = new Date(Date.now() - 1000)
  it.each([
    [
      'outlives the executor grant',
      { issuedAt, expiresAt: new Date(issuedAt.getTime() + 10 * 60_000) },
    ],
    [
      'has no workflow',
      { resourceScope: { workflowId: '', workspaceId: organizationWorkspaceId } },
    ],
    [
      'has no workspace',
      { resourceScope: { workflowId: organizationWorkflowId, workspaceId: '' } },
    ],
  ] as const)('refuses a delegation that %s', async (_case, overrides) => {
    await expect(
      listPeople.execute({ principal: executorPrincipal(overrides), input: { organizationId } })
    ).rejects.toThrow('Organization delegation is no longer valid')
  })

  it('is refused by an operation that does not admit workflows', async () => {
    await expect(
      listDepartments.execute({ principal: executorPrincipal(), input: { organizationId } })
    ).rejects.toThrow('cannot perform operation organization.people.departments.list')
    await expect(
      listPeople.execute({ principal: executorPrincipal(), input: { organizationId } })
    ).resolves.toMatchObject({ data: expect.any(Array) })
  })
})
