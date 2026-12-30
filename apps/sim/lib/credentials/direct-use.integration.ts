import { flushAuditRollups } from '@sim/audit'
import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  account,
  auditLog,
  credential,
  credentialMember,
  permissions,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import {
  createDelegatedPrincipal,
  createOAuthAccessTokenPrincipal,
  createPersonalApiKeyPrincipal,
  createSessionPrincipal,
} from '@sim/testing/factories/principal.factory'
import { inputValidationMockFns } from '@sim/testing/mocks/input-validation.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  authorizeCredentialUseForAuth,
  NOT_A_CONNECTION_MEMBER,
} from '@/lib/auth/credential-access'
import { listCredentialsVisibleTo } from '@/lib/credentials/application/list-workspace-credentials'
import { getAccessibleOAuthCredentials } from '@/lib/credentials/environment'
import { executeLlmProviderOperation } from '@/lib/internal/llm/operations'
import { requireConnectorCredential } from '@/lib/knowledge/application/connector-credential'
import { resolveCredentialAccessToken } from '@/lib/oauth/token-resolution'
import { authorizeSelectorCredential } from '@/lib/selectors/server/credentials'
import { SelectorConnectionUnavailableError } from '@/lib/selectors/server/errors'
import { createSelectorProtectedValues } from '@/lib/selectors/server/protected-values'
import { TOOL_EXECUTION_DELEGATION_AUDIENCE } from '@/lib/tool-execution/application/authorization'
import { executeToolForCaller } from '@/lib/tool-execution/application/execute-tool'
import { resolveExecutorCredentialToken } from '@/executor/utils/credential-token'
import { executeTool } from '@/tools'

vi.mock('@/lib/core/security/input-validation.server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/security/input-validation.server')>()),
  validateUrlWithDNS: inputValidationMockFns.mockValidateUrlWithDNS,
  secureFetchWithPinnedIP: inputValidationMockFns.mockSecureFetchWithPinnedIP,
}))

const { mockValidateUrlWithDNS, mockSecureFetchWithPinnedIP } = inputValidationMockFns

/**
 * A person's OAuth connection is used directly only by its credential members: a tool or model call
 * outside a workflow (from Chat or the tool API), and Chat browsing, listing or connecting it. A
 * workspace admin's derived credential admin role manages the connection but does not let them act
 * through it there. Workflows, other setup, and every non-OAuth credential keep the admin rule.
 */
const ownerId = generateId()
const adminId = generateId()
const memberAdminId = generateId()
const userIds = [ownerId, adminId, memberAdminId]
const workspaceId = generateId()
const accountId = generateId()
const oauthCredentialId = generateId()
const serviceAccountCredentialId = generateId()

const chatPrincipal = (userId: string) =>
  createDelegatedPrincipal({ subjectUserId: userId, workspaceId })
const aiClientPrincipal = (userId: string) =>
  createOAuthAccessTokenPrincipal({ userId, tokenId: generateId() })
const apiKeyPrincipal = (userId: string) => createPersonalApiKeyPrincipal({ userId })
const sessionPrincipal = (userId: string) => createSessionPrincipal({ userId })

async function authorize(userId: string, credentialId: string, direct: boolean) {
  const result = await authorizeCredentialUseForAuth(
    { success: true, userId },
    { credentialId, workspaceId, direct }
  )
  return result.ok
}

async function visibleIds(principal: Principal) {
  const { credentials } = await listCredentialsVisibleTo(principal, workspaceId, {
    sortBy: 'createdAt',
    sortOrder: 'asc',
    limit: 50,
  })
  return credentials.map((row) => row.id).sort()
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    userIds.map((id) => ({
      id,
      name: id,
      email: `${id}@direct-credential-use.invalid`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Direct credential use',
    ownerId,
    billedAccountUserId: ownerId,
  })
  await db.insert(permissions).values(
    userIds.map((userId) => ({
      id: generateId(),
      userId,
      entityType: 'workspace' as const,
      entityId: workspaceId,
      permissionType: 'admin' as const,
    }))
  )
  await db.insert(account).values({
    id: accountId,
    accountId: 'owner@example.com',
    providerId: 'airtable',
    userId: ownerId,
    accessToken: 'owner-airtable-token',
    accessTokenExpiresAt: new Date(now.getTime() + 60 * 60 * 1000),
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(credential).values([
    {
      id: oauthCredentialId,
      workspaceId,
      type: 'oauth',
      displayName: 'owner@example.com',
      providerId: 'airtable',
      accountId,
      createdBy: ownerId,
    },
    {
      id: serviceAccountCredentialId,
      workspaceId,
      type: 'service_account',
      displayName: 'robot@example.iam.gserviceaccount.com',
      providerId: 'google-service-account',
      createdBy: ownerId,
    },
  ])
  await db.insert(credentialMember).values([
    ...[oauthCredentialId, serviceAccountCredentialId].map((credentialId) => ({
      id: generateId(),
      credentialId,
      userId: ownerId,
      role: 'admin' as const,
      status: 'active' as const,
    })),
    {
      id: generateId(),
      credentialId: oauthCredentialId,
      userId: memberAdminId,
      role: 'member' as const,
      status: 'active' as const,
    },
  ])
})

afterAll(async () => {
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(inArray(user.id, userIds))
})

describe('direct credential use', () => {
  it('allows direct use for its owner and an added member', async () => {
    expect(await authorize(ownerId, oauthCredentialId, true)).toBe(true)
    expect(await authorize(memberAdminId, oauthCredentialId, true)).toBe(true)
  })

  it('keeps the derived admin rule for a service account used directly', async () => {
    expect(await authorize(adminId, serviceAccountCredentialId, true)).toBe(true)
  })

  it("refuses a teammate's OAuth connection to a workspace admin who is not its member, used directly", async () => {
    const direct = await resolveCredentialAccessToken({
      requestId: 'direct-use',
      credentialId: oauthCredentialId,
      userId: adminId,
      callerUserId: adminId,
      direct: true,
    })
    expect(direct.ok ? undefined : direct.error).toBe(NOT_A_CONNECTION_MEMBER)
  })

  it("refuses Chat's own integration tool call before any request leaves Sim", async () => {
    const context = { userId: adminId, workspaceId, copilotToolExecution: true }
    const result = await executeTool(
      'airtable_list_bases',
      { credential: oauthCredentialId, _context: { ...context, enforceCredentialAccess: true } },
      { operationContext: { ...context, workflowId: '' } }
    )
    expect(result.success).toBe(false)
    expect(result.error).toContain(NOT_A_CONNECTION_MEMBER)
  })

  it("refuses the token when Sim's tool API reaches the executor for a direct caller", async () => {
    const context = { userId: adminId, workspaceId }
    const result = await executeTool(
      'airtable_list_bases',
      { credential: oauthCredentialId, _context: { ...context, enforceCredentialAccess: true } },
      {
        operationContext: { ...context, workflowId: '', callerPrincipal: apiKeyPrincipal(adminId) },
      }
    )
    expect(result.success).toBe(false)
    expect(result.error).toContain(NOT_A_CONNECTION_MEMBER)
  })

  it.each([
    [
      'Chat',
      createDelegatedPrincipal({
        subjectUserId: adminId,
        workspaceId,
        audience: TOOL_EXECUTION_DELEGATION_AUDIENCE,
      }),
    ],
    ['an outside AI client', aiClientPrincipal(adminId)],
    ['a personal API key', apiKeyPrincipal(adminId)],
  ] as const)("refuses a direct tool call from %s through Sim's tool API", async (_, principal) => {
    await expect(
      executeToolForCaller.execute({
        principal,
        input: {
          workspaceId,
          toolId: 'airtable_list_bases',
          credentialId: oauthCredentialId,
          input: {},
        },
      })
    ).rejects.toThrow(NOT_A_CONNECTION_MEMBER)
  })

  it.each([
    ['Chat', { copilotToolExecution: true }],
    ["Sim's tool API", { callerPrincipal: apiKeyPrincipal(adminId) }],
  ] as const)('refuses a Vertex model call through the connection from %s', async (_, caller) => {
    await expect(
      executeLlmProviderOperation(
        { provider: 'vertex', model: 'vertex/gemini-2.5-pro', vertexCredential: oauthCredentialId },
        {
          actorUserId: adminId,
          grants: true,
          headers: new Headers(),
          requestId: 'direct-use',
          auditContext: { userId: adminId, ...caller },
        }
      )
    ).rejects.toThrow(NOT_A_CONNECTION_MEMBER)
  })

  it("still runs the admin's workflow tool call through the teammate's connection", async () => {
    mockValidateUrlWithDNS.mockResolvedValue({ isValid: true, resolvedIP: '93.184.216.34' })
    mockSecureFetchWithPinnedIP.mockRejectedValue(new Error('not sent'))
    const context = { userId: adminId, workspaceId }
    await executeTool(
      'airtable_list_bases',
      { credential: oauthCredentialId, _context: { ...context, enforceCredentialAccess: true } },
      { operationContext: { ...context, workflowId: '' } }
    )
    expect(mockSecureFetchWithPinnedIP.mock.calls.map(([, , options]) => options.headers)).toEqual([
      expect.objectContaining({ authorization: 'Bearer owner-airtable-token' }),
    ])
  })

  it("refuses Chat browsing, listing or connecting the teammate's connection, but not Sim's app", async () => {
    const browse = (principal: Parameters<typeof authorizeSelectorCredential>[0]['principal']) =>
      authorizeSelectorCredential({
        principal,
        context: { oauthCredential: oauthCredentialId },
        scope: { kind: 'workspace', workspaceId },
        workspaceId,
        policy: { kind: 'stored', field: 'oauthCredential', serviceIds: ['airtable'] },
        protectedValues: createSelectorProtectedValues(),
        references: new Map(),
      })
    const attach = (principal: Principal) =>
      requireConnectorCredential({
        principal,
        credentialId: oauthCredentialId,
        scope: { kind: 'workspace', workspaceId },
        actingUserId: adminId,
        requestId: 'direct-use',
      })
    await expect(browse(chatPrincipal(adminId))).rejects.toBeInstanceOf(
      SelectorConnectionUnavailableError
    )
    expect(await visibleIds(chatPrincipal(adminId))).toEqual([serviceAccountCredentialId])
    await expect(attach(chatPrincipal(adminId))).rejects.toThrow('not available to you')
    await expect(browse(sessionPrincipal(adminId))).resolves.toMatchObject({
      suppliedId: oauthCredentialId,
    })
    expect(await visibleIds(sessionPrincipal(adminId))).toEqual(
      [oauthCredentialId, serviceAccountCredentialId].sort()
    )
    await expect(attach(sessionPrincipal(adminId))).resolves.toMatchObject({
      id: oauthCredentialId,
    })
  })

  it("ranks Chat's integrations only by connections it can use", async () => {
    const usableIds = async (userId: string) =>
      (await getAccessibleOAuthCredentials(workspaceId, userId)).map((row) => row.id).sort()
    expect(await usableIds(adminId)).toEqual([serviceAccountCredentialId])
    expect(await usableIds(ownerId)).toEqual([oauthCredentialId, serviceAccountCredentialId].sort())
  })

  it("names the direct caller's kind in the audit entry for the token it used", async () => {
    const tokenId = generateId()
    await resolveExecutorCredentialToken({
      requestId: 'direct-use',
      credentialId: oauthCredentialId,
      userId: ownerId,
      enforceCredentialAccess: true,
      auditContext: {
        userId: ownerId,
        callerPrincipal: createOAuthAccessTokenPrincipal({ userId: ownerId, tokenId }),
      },
    })
    await flushAuditRollups()
    const rows = await db
      .select({ actorId: auditLog.actorId, metadata: auditLog.metadata })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.workspaceId, workspaceId),
          eq(auditLog.action, 'credential.accessed'),
          eq(auditLog.resourceId, oauthCredentialId)
        )
      )
    expect(rows).toContainEqual(
      expect.objectContaining({
        actorId: ownerId,
        metadata: expect.objectContaining({
          actor: expect.objectContaining({ kind: 'oauth_access_token', tokenId }),
        }),
      })
    )
  })
})
