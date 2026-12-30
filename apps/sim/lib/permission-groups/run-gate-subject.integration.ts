/**
 * What a workflow run's own writes and calls are gated on, against real Postgres (SIM-1785): the
 * subject a run's table write stamps on the cell runs it starts, what an MCP call in such a cell
 * run counts, and whose grants an organization read by a run counts. Each run binds its executor
 * principal the way its tools do.
 */

import type {
  ExecutorGovernedSubject,
  ExecutorOrganizationDelegatedPrincipal,
  SessionPrincipal,
  SubjectDelegatedPrincipal,
  WorkflowExecutionDelegatedPrincipal,
  WorkflowExecutionPrincipal,
} from '@sim/auth/principal'
import { serializePrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  accessGrant,
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  mcpServers,
  member,
  organization,
  permissionGroup,
  permissions,
  user,
  workflow,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { featureFlagsMock, featureFlagsMockFns } from '@sim/testing/mocks/feature-flags.mock'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

vi.mock('@/lib/core/config/env-flags', () => ({ ...envFlagsMock, isAccessControlEnabled: true }))
vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)

import { createAccessGrant } from '@/lib/access-grants/application/use-cases'
import { capabilityGovernedPrincipalSubject } from '@/lib/core/application/workspace-authorization'
import { MANAGED_MCP_DELEGATION_AUDIENCE } from '@/lib/credentials/application/authorization'
import { encryptManagedMcpTokens } from '@/lib/credentials/managed-mcp'
import { createExecutorPrincipalFromExecutionContext } from '@/lib/internal/principals/executor'
import type { InternalToolOperationContext } from '@/lib/internal/tool-operations/types'
import { MCP_SERVER_DELEGATION_AUDIENCE } from '@/lib/mcp/application/authorization'
import { executeManagedMcpToolUseCase } from '@/lib/mcp/application/execute-managed-tool'
import { executeMcpToolUseCase } from '@/lib/mcp/application/execute-tool'
import {
  INTEGRATION_CATALOG_AUDIENCE,
  readIntegrationCatalog,
} from '@/lib/mothership/integrations/application/catalog'
import { countPeople } from '@/lib/people/application/use-cases'
import { PermissionGroupCapabilityError } from '@/lib/permission-groups/capability-error'
import {
  governedSubjectHoldsGrants,
  governedSubjectUserId,
} from '@/lib/permission-groups/governed-subject'
import {
  assertPermissionsAllowed,
  McpToolsNotAllowedError,
} from '@/lib/permission-groups/permission-check'
import { TABLE_DELEGATION_AUDIENCE } from '@/lib/table/application/authorization'
import type { ExecutionContext } from '@/executor/types'

const organizationId = generateId()
const workspaceId = generateId()
const workflowId = generateId()
const billedId = generateId()
const granteeId = generateId()
const bystanderId = generateId()
const people = [billedId, granteeId, bystanderId]
const mcpServerId = generateId()
const managedServerId = generateId()
const credentialGroupId = generateId()
const enrollmentId = generateId()
const managedCredentialId = `mcp-cg-${generateId()}`
const MCP_REFUSAL = 'MCP tools are not allowed'

const session = (userId: string): SessionPrincipal => ({
  kind: 'session',
  userId,
  sessionId: `fixture-${userId}`,
})

async function grant(item: string, userId: string) {
  await createAccessGrant.execute({
    principal: session(billedId),
    input: {
      organizationId,
      name: `Grant ${generateId()}`,
      reason: 'Fixture',
      items: [item],
      appliesEverywhere: true,
      endsAt: null,
      members: [{ userId, endsAt: null }],
    },
  })
}

function run(input: {
  userId: string
  principal: WorkflowExecutionPrincipal
  metadata?: Partial<ExecutionContext['metadata']>
}): ExecutionContext {
  const context: Partial<ExecutionContext> = {
    workflowId,
    workspaceId,
    userId: input.userId,
    principal: input.principal,
    metadata: { duration: 0, ...input.metadata },
    executorDelegationOrigin: { workflowId, principal: input.principal },
  }
  return context as ExecutionContext
}

/** The principal a run's tool binds, from the operation context the run hands its tools. */
function bindRunTool(ctx: ExecutionContext, audience: string) {
  const governed = governedSubjectUserId(ctx.userId, ctx)
  const context: InternalToolOperationContext = {
    workflowId,
    workspaceId,
    userId: ctx.userId,
    governedUserId: governed ?? null,
    governedSubjectHoldsGrants: governed ? governedSubjectHoldsGrants(governed, ctx, false) : false,
    executorDelegationOrigin: ctx.executorDelegationOrigin,
  }
  return createExecutorPrincipalFromExecutionContext({ context, audience })
}

/** The cell run a run's table write starts: the table's principal, billed to the workspace. */
async function cellRunAfterWriteBy(writer: ExecutionContext) {
  const stamp = capabilityGovernedPrincipalSubject(
    await bindRunTool(writer, TABLE_DELEGATION_AUDIENCE)
  )
  return run({
    userId: billedId,
    principal: { kind: 'system', serviceId: 'table', workspaceId, workflowId },
    metadata: stamp,
  })
}

const grantMcp = (userId: string) => grant('feature:disableMcpTools', userId)

/**
 * `bound` as a deployed run binds it: its deployment and the billed account it runs as. The run's
 * execution record is not part of this fixture, so these are added to the in-process binding.
 */
function deployed(
  bound: WorkflowExecutionDelegatedPrincipal,
  resourceScope: WorkflowExecutionDelegatedPrincipal['resourceScope']
): WorkflowExecutionDelegatedPrincipal {
  if (!bound.delegationContext) throw new Error('Expected a bound executor principal')
  return {
    ...bound,
    resourceScope,
    delegationContext: {
      ...bound.delegationContext,
      currentWorkflow: { workflowId, mode: 'deployment', deploymentVersionId: generateId() },
      ...(bound.subjectUserId
        ? {}
        : { compatibilityActor: { kind: 'legacy_execution_user', userId: billedId } }),
    },
  }
}

/** The thrown error, or `undefined` when the call succeeded. */
const failureOf = (call: Promise<unknown>) =>
  call.then(
    () => undefined,
    (error: unknown) => error
  )

const assertMcpIn = (ctx: ExecutionContext) =>
  assertPermissionsAllowed({ userId: ctx.userId, workspaceId, toolKind: 'mcp', ctx })

const editorRun = (userId: string) => run({ userId, principal: session(userId) })
const scheduleRun = () =>
  run({
    userId: billedId,
    principal: { kind: 'system', serviceId: 'schedule', workspaceId, workflowId },
  })

describe('a run gate subject', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      people.map((id) => ({
        id,
        name: `Run gate fixture ${id.slice(0, 4)}`,
        email: `${id}@run-gate-subject.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db.insert(organization).values({
      id: organizationId,
      name: 'Run gate fixture',
      slug: organizationId,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(member).values(
      people.map((userId) => ({
        id: generateId(),
        userId,
        organizationId,
        role: userId === billedId ? 'owner' : 'member',
        createdAt: now,
      }))
    )
    await insertWorkspaceFixture(db, [
      {
        id: workspaceId,
        name: 'Run gate fixture',
        ownerId: billedId,
        billedAccountUserId: billedId,
        organizationId,
        workspaceMode: 'organization' as const,
      },
    ])
    await db.insert(permissions).values(
      [granteeId, bystanderId].map((userId) => ({
        id: generateId(),
        userId,
        entityType: 'workspace',
        entityId: workspaceId,
        permissionType: 'write' as const,
      }))
    )
    await db.insert(credentialGroup).values({
      id: credentialGroupId,
      organizationId,
      publicId: generateId(),
      name: 'Connected accounts',
      options: [],
    })
    await db.insert(permissionGroup).values({
      id: generateId(),
      organizationId,
      name: 'Basic',
      createdBy: billedId,
      isDefault: true,
      config: {
        disableMcpTools: true,
        hideIntegrationsTab: true,
        hideOrgMemberDirectory: true,
        deniedTools: ['exa_search'],
      },
    })
    await db.insert(mcpServers).values([
      {
        id: mcpServerId,
        workspaceId,
        name: 'Run gate fixture',
        transport: 'streamable-http',
        url: 'https://mcp.example.test/mcp',
        enabled: true,
        createdBy: billedId,
      },
      {
        id: managedServerId,
        organizationId,
        credentialGroupId,
        managedConnectorId: 'notion',
        name: 'Notion',
        transport: 'streamable-http',
        url: 'https://mcp.notion.com/mcp',
        authType: 'oauth',
        enabled: true,
        createdBy: billedId,
      },
    ])
    await db.insert(credentialGroupEnrollment).values({
      id: enrollmentId,
      credentialGroupId,
      userId: billedId,
      email: `${billedId}@run-gate-subject.test`,
      status: 'completed',
      invitationExpiresAt: new Date(Date.now() + 3_600_000),
      invitedAt: now,
      createdBy: billedId,
    })
    await db.insert(credential).values({
      id: managedCredentialId,
      organizationId,
      type: 'managed_mcp',
      displayName: 'Notion',
      credentialGroupEnrollmentId: enrollmentId,
      mcpServerId: managedServerId,
      managedOauthStatus: 'active',
      grantedAt: now,
      mcpTools: [],
      encryptedOauthTokenSet: await encryptManagedMcpTokens({
        access_token: 'fixture-access',
        token_type: 'Bearer',
      }),
    })
    await db.insert(workflow).values({
      id: workflowId,
      userId: billedId,
      workspaceId,
      name: 'Run gate fixture',
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    })
  })

  afterEach(async () => {
    await db.delete(accessGrant).where(eq(accessGrant.organizationId, organizationId))
  })

  afterAll(async () => {
    await db.delete(workflow).where(eq(workflow.id, workflowId))
    await db.delete(mcpServers).where(inArray(mcpServers.id, [mcpServerId, managedServerId]))
    await db.delete(permissionGroup).where(eq(permissionGroup.organizationId, organizationId))
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(organization).where(eq(organization.id, organizationId))
    await db.delete(user).where(inArray(user.id, people))
  })

  it('gates the cell run an editor run’s table write starts on that person, with their grants', async () => {
    await grantMcp(granteeId)

    await expect(
      assertMcpIn(await cellRunAfterWriteBy(editorRun(granteeId)))
    ).resolves.toBeUndefined()
    /** The whole message: a person's own run is not told that automated runs ignore grants. */
    await expect(assertMcpIn(await cellRunAfterWriteBy(editorRun(bystanderId)))).rejects.toThrow(
      new RegExp(`^${MCP_REFUSAL} based on your permission group settings$`)
    )
  })

  it('gates the cell run a schedule run’s table write starts on the billed account, without its grants', async () => {
    await grantMcp(billedId)

    const cellRun = await cellRunAfterWriteBy(scheduleRun())

    expect(cellRun.metadata.capabilityGovernedUserId).toBe(billedId)
    await expect(assertMcpIn(cellRun)).rejects.toThrow(
      new RegExp(`^${MCP_REFUSAL}.*Ask an admin to grant this to the workspace\\.$`)
    )
  })

  it('tells a scheduled run to ask for a workspace grant only when one could be given', async () => {
    const [group] = await db
      .select({ config: permissionGroup.config })
      .from(permissionGroup)
      .where(eq(permissionGroup.organizationId, organizationId))
    const setConfig = (config: unknown) =>
      db
        .update(permissionGroup)
        .set({ config })
        .where(eq(permissionGroup.organizationId, organizationId))
    const refusalUnder = async (
      config: Record<string, unknown>,
      call: { blockType: string } | { model: string } | { toolId: string }
    ) => {
      await setConfig(config)
      const error = await failureOf(
        assertPermissionsAllowed({ userId: billedId, workspaceId, ctx: scheduleRun(), ...call })
      )
      const message = getErrorMessage(error, '')
      expect(message).toContain('not allowed based on your permission group settings')
      return message.endsWith('Ask an admin to grant this to the workspace.') ? 'advised' : 'plain'
    }
    const retired = 'bedrock/amazon.titan-text-premier-v1:0'
    const noMcpTools = {
      allowedIntegrations: [],
      disableMcpTools: true,
      deniedAccessRequests: ['feature:disableMcpTools'],
    }

    try {
      expect({
        block: await refusalUnder({ allowedIntegrations: [] }, { blockType: 'mcp' }),
        blockWithPrerequisiteWithheld: await refusalUnder(noMcpTools, { blockType: 'mcp' }),
        legacyBlockWithPrerequisiteWithheld: await refusalUnder(
          {
            allowedIntegrations: [],
            hideTablesTab: true,
            deniedAccessRequests: ['feature:hideTablesTab'],
          },
          { blockType: 'table' }
        ),
        customBlock: await refusalUnder(
          { allowedIntegrations: [] },
          { blockType: 'custom_block_fixture' }
        ),
        model: await refusalUnder({ deniedModels: ['gpt-4o'] }, { model: 'gpt-4o' }),
        automaticModel: await refusalUnder({ deniedModels: ['sim-auto'] }, { model: 'sim-auto' }),
        retiredModel: await refusalUnder({ deniedModels: [retired] }, { model: retired }),
        discoveredModel: await refusalUnder(
          { deniedModels: ['openrouter/fixture/model'] },
          { model: 'openrouter/fixture/model' }
        ),
        tool: await refusalUnder({ deniedTools: ['slack_canvas'] }, { toolId: 'slack_canvas' }),
        legacyTool: await refusalUnder({ deniedTools: ['github_pr'] }, { toolId: 'github_pr' }),
        unlistedTool: await refusalUnder({ deniedTools: ['fixture'] }, { toolId: 'fixture' }),
      }).toEqual({
        block: 'advised',
        blockWithPrerequisiteWithheld: 'plain',
        legacyBlockWithPrerequisiteWithheld: 'plain',
        customBlock: 'plain',
        model: 'advised',
        automaticModel: 'plain',
        retiredModel: 'plain',
        discoveredModel: 'plain',
        tool: 'advised',
        legacyTool: 'plain',
        unlistedTool: 'plain',
      })
    } finally {
      await setConfig(group.config)
    }
  })

  it('counts the person’s grants for an MCP call in a cell run their own edit started', async () => {
    await grantMcp(granteeId)
    const mcpCallIn = async (cellRun: ExecutionContext) =>
      failureOf(
        executeMcpToolUseCase.execute({
          principal: deployed(await bindRunTool(cellRun, MCP_SERVER_DELEGATION_AUDIENCE), {
            mcpServerId,
            mcpBlockId: 'mcp-block',
          }),
          input: { workspaceId, serverId: mcpServerId, toolName: 'echo' },
        })
      )

    /** Past the gate, the call stops at the block policy, which this fixture does not deploy. */
    expect(await mcpCallIn(await cellRunAfterWriteBy(editorRun(granteeId)))).toMatchObject({
      message: 'MCP source block is missing or disabled',
    })
    expect(await mcpCallIn(await cellRunAfterWriteBy(editorRun(bystanderId)))).toBeInstanceOf(
      McpToolsNotAllowedError
    )
  })

  it('holds managed MCP calls to Managing integrations only for a run a person stands behind', async () => {
    const managedCallBy = (
      runPrincipal: WorkflowExecutionPrincipal,
      governedSubject: ExecutorGovernedSubject
    ) =>
      failureOf(
        executeManagedMcpToolUseCase.execute({
          principal: deployed(
            {
              kind: 'delegated',
              serviceId: 'executor',
              ...(runPrincipal.kind === 'session' ? { subjectUserId: runPrincipal.userId } : {}),
              workspaceId,
              delegationId: generateId(),
              audience: MANAGED_MCP_DELEGATION_AUDIENCE,
              issuedAt: new Date(),
              expiresAt: new Date(Date.now() + 60_000),
              delegationContext: {
                kind: 'workflow_execution',
                workflowId,
                principal: runPrincipal,
                governedSubject,
              },
            },
            { credentialId: managedCredentialId }
          ),
          input: { workspaceId, credentialId: managedCredentialId, toolName: 'search' },
        })
      )
    const scheduledCell = await managedCallBy(
      { kind: 'system', serviceId: 'table', workspaceId, workflowId },
      { userId: billedId, holdsGrants: false }
    )
    const bystanderEdit = await managedCallBy(session(bystanderId), {
      userId: bystanderId,
      holdsGrants: false,
    })

    expect(scheduledCell).not.toBeInstanceOf(PermissionGroupCapabilityError)
    expect(bystanderEdit).toBeInstanceOf(PermissionGroupCapabilityError)
  })

  it('counts the member directory grant for a run’s organization read only when its person is acting', async () => {
    await grant('feature:hideOrgMemberDirectory', granteeId)
    featureFlagsMockFns.mockIsFeatureEnabled.mockImplementation(async (flag) => flag === 'people')
    const readDirectory = (governedSubject: ExecutorGovernedSubject) => {
      const principal: ExecutorOrganizationDelegatedPrincipal = {
        kind: 'organization_delegated',
        serviceId: 'executor',
        organizationId,
        subjectUserId: granteeId,
        delegationId: generateId(),
        audience: 'sim:knowledge',
        issuedAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
        resourceScope: { workflowId, workspaceId },
        delegationContext: {
          kind: 'workflow_execution',
          workflowId,
          principal: session(granteeId),
          governedSubject,
        },
      }
      return failureOf(countPeople.execute({ principal, input: { organizationId } }))
    }

    expect(await readDirectory({ userId: granteeId, holdsGrants: true })).toBeUndefined()
    expect(await readDirectory({ userId: granteeId, holdsGrants: false })).toBeInstanceOf(
      PermissionGroupCapabilityError
    )
  })

  it("lists a tool a person's grant allows to a Sim Chat block in a run their Chat turn started", async () => {
    const chatTurn: SubjectDelegatedPrincipal = {
      kind: 'delegated',
      serviceId: 'copilot',
      userIsActing: true,
      subjectUserId: granteeId,
      workspaceId,
      delegationId: generateId(),
      audience: INTEGRATION_CATALOG_AUDIENCE,
      issuedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    }
    const listExaSearch = async () => {
      const catalog = await readIntegrationCatalog.execute({
        principal: chatTurn,
        input: {
          mode: 'agent',
          toolId: 'exa_search',
          mcpServerIds: [],
          limit: 20,
          mcpExecution: {
            workflowId,
            mcpBlockId: 'block-1',
            subjectUserId: granteeId,
            principal: z.json().parse(serializePrincipal(chatTurn)),
          },
        },
      })
      return catalog.operations.map((operation) => operation.toolId)
    }

    expect(await listExaSearch()).toEqual([])
    await grant('tool:exa_search', granteeId)
    expect(await listExaSearch()).toEqual(['exa_search'])
  })
})
