/**
 * Real authorization and persistence boundary: account/tenant isolation, session-only grants,
 * lost updates, absent defaults, revocation, and unsupported operation escalation.
 */
import type { OrganizationDelegatedPrincipal, SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  assistantToolPermission,
  copilotAsyncToolCalls,
  copilotChats,
  copilotRuns,
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  member,
  organization,
  organizationSearchIntegration,
  user,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach } from 'vitest'
import {
  claimOrganizationAssistantAction,
  prepareOrganizationAssistantAction,
} from '@/lib/assistant-actions/application/admission'
import {
  decideOrganizationAssistantAction,
  listOrganizationAssistantActions,
} from '@/lib/assistant-actions/application/review'
import {
  readOrganizationToolPermissions,
  updateOrganizationToolPermissions,
} from '@/lib/assistant-actions/application/tool-permissions'
import { getCredentialGroupProviderAdapter } from '@/lib/credential-groups/provider-registry'
import { encryptManagedOAuthTokenSet } from '@/lib/credentials/managed-oauth'
import { upsertAsyncToolCall } from '@/lib/mothership/async-runs/repository'
import { createStreamingContext } from '@/lib/mothership/request/context/request-context'
import { executeToolAndReport } from '@/lib/mothership/request/tools/executor'
import type {
  ExecutionContext,
  OrchestratorOptions,
  ToolCallState,
} from '@/lib/mothership/request/types'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

export const organizationId = generateId()
export const otherOrganizationId = generateId()
export const ownerId = generateId()
export const otherUserId = generateId()
export const credentialId = generateId()
export const secondCredentialId = generateId()
export const otherCredentialId = generateId()
export const jiraCredentialId = generateId()
export const docsCredentialId = generateId()
export const salesforceCredentialId = generateId()
export const groupId = generateId()
export const enrollmentId = generateId()
export const otherEnrollmentId = generateId()
export const chatId = generateId()
export const runId = generateId()
export const streamId = generateId()
export const principal: SessionPrincipal = {
  kind: 'session',
  userId: ownerId,
  sessionId: generateId(),
}
export const input = { organizationId, credentialId }
export const delegated: OrganizationDelegatedPrincipal = {
  kind: 'organization_delegated',
  serviceId: 'copilot',
  subjectUserId: ownerId,
  organizationId,
  delegationId: generateId(),
  audience: 'sim:assistant-actions',
  issuedAt: new Date(),
  expiresAt: new Date(Date.now() + 600_000),
  resourceScope: { chatId },
}
export const prepare = async (
  toolId = 'gmail_list_labels_v2',
  args: Record<string, unknown> = { credential: credentialId }
) => {
  const invocation = {
    organizationId,
    runId,
    toolCallId: generateId(),
    toolId,
    args,
  }
  const prepared = await prepareOrganizationAssistantAction.execute({
    principal: delegated,
    input: invocation,
  })
  await upsertAsyncToolCall({
    ...invocation,
    toolName: invocation.toolId,
    assistantAction: prepared.binding,
    permissionRequested: prepared.policy === 'ask',
    executionRetryable: prepared.binding.effect === 'read',
  })
  return { ...invocation, ownerToken: generateId() }
}
export const claim = (call: Awaited<ReturnType<typeof prepare>>) =>
  claimOrganizationAssistantAction.execute({ principal: delegated, input: call })
export const review = () =>
  listOrganizationAssistantActions.execute({ principal, input: { organizationId, chatId } })
export const decide = (
  toolCallId: string,
  proposalVersion: string,
  decision: 'allow' | 'skip',
  edits?: Record<string, string>
) =>
  decideOrganizationAssistantAction.execute({
    principal,
    input: { organizationId, chatId, runId, toolCallId, proposalVersion, decision, edits },
  })
export const read = () => readOrganizationToolPermissions.execute({ principal, input })
export const change = (revision: number, policy: 'allow' | 'ask' | 'block') =>
  updateOrganizationToolPermissions.execute({
    principal,
    input: { ...input, revision, change: { kind: 'tool', toolId: 'gmail_list_labels_v2', policy } },
  })

/** Seeds the shared organization, accounts, and run once per file and resets per-test state. */
export function registerToolPermissionsFixture() {
  beforeAll(async () => {
    const jiraPolicy = await getCredentialGroupProviderAdapter('jira').getPolicy(undefined, {})
    const docsPolicy = await getCredentialGroupProviderAdapter('google-docs').getPolicy(
      undefined,
      {}
    )
    const salesforcePolicy = await getCredentialGroupProviderAdapter('salesforce').getPolicy(
      undefined,
      {}
    )
    await db.insert(user).values(
      [ownerId, otherUserId].map((id) => ({
        id,
        email: `${id}@example.test`,
        name: 'Assistant permission fixture',
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      }))
    )
    await db.insert(organization).values(
      [organizationId, otherOrganizationId].map((id) => ({
        id,
        name: 'Assistant permission fixture',
        slug: id,
        createdAt: new Date(),
      }))
    )
    await db.insert(member).values(
      [ownerId, otherUserId].map((userId) => ({
        id: generateId(),
        userId,
        organizationId,
        role: 'member',
      }))
    )
    await db.insert(credentialGroup).values({
      id: groupId,
      organizationId,
      publicId: generateId(),
      name: 'Connected account fixture',
      options: ['gmail', 'gmail-second', 'jira', 'google-docs', 'salesforce'].map((id) => ({
        id,
        provider:
          id === 'jira'
            ? 'jira'
            : id === 'google-docs'
              ? 'google-docs'
              : id === 'salesforce'
                ? 'salesforce'
                : 'gmail',
        label: 'Gmail',
        authorizationAppId:
          id === 'jira'
            ? jiraPolicy.authorizationAppId
            : id === 'google-docs'
              ? docsPolicy.authorizationAppId
              : id === 'salesforce'
                ? salesforcePolicy.authorizationAppId
                : 'fixture',
        requiredScopes:
          id === 'jira'
            ? jiraPolicy.requiredScopes
            : id === 'google-docs'
              ? docsPolicy.requiredScopes
              : id === 'salesforce'
                ? salesforcePolicy.requiredScopes
                : [],
        scopeVersion:
          id === 'jira'
            ? jiraPolicy.scopeVersion
            : id === 'google-docs'
              ? docsPolicy.scopeVersion
              : id === 'salesforce'
                ? salesforcePolicy.scopeVersion
                : 1,
        required: false,
        status: 'active',
      })),
    })
    await db.insert(credentialGroupEnrollment).values(
      [
        { id: enrollmentId, userId: ownerId },
        { id: otherEnrollmentId, userId: otherUserId },
      ].map(({ id, userId }) => ({
        id,
        userId,
        credentialGroupId: groupId,
        email: `${userId}@example.test`,
        status: 'completed' as const,
        invitationExpiresAt: new Date(Date.now() + 60_000),
        invitedAt: new Date(),
      }))
    )
    await db.insert(credential).values({
      id: jiraCredentialId,
      createdBy: ownerId,
      credentialGroupEnrollmentId: enrollmentId,
      credentialGroupOptionId: 'jira',
      organizationId,
      type: 'managed_oauth',
      displayName: 'Fixture Jira account',
      providerId: 'jira',
      managedOauthStatus: 'active',
      managedOauthScopeVersion: jiraPolicy.scopeVersion,
      grantedScopes: jiraPolicy.requiredScopes,
      providerSubjectId: jiraCredentialId,
      authorizationAppId: jiraPolicy.authorizationAppId,
      encryptedOauthTokenSet: await encryptManagedOAuthTokenSet({
        accessToken: 'assistant-fixture-token',
      }),
      grantedAt: new Date(),
    })
    await db.insert(credential).values({
      id: docsCredentialId,
      createdBy: ownerId,
      credentialGroupEnrollmentId: enrollmentId,
      credentialGroupOptionId: 'google-docs',
      organizationId,
      type: 'managed_oauth',
      displayName: 'Fixture Docs account',
      providerId: 'google-docs',
      managedOauthStatus: 'active',
      managedOauthScopeVersion: docsPolicy.scopeVersion,
      grantedScopes: docsPolicy.requiredScopes,
      providerSubjectId: docsCredentialId,
      authorizationAppId: docsPolicy.authorizationAppId,
      encryptedOauthTokenSet: await encryptManagedOAuthTokenSet({
        accessToken: 'assistant-fixture-token',
      }),
      grantedAt: new Date(),
    })
    await db.insert(credential).values({
      id: salesforceCredentialId,
      createdBy: ownerId,
      credentialGroupEnrollmentId: enrollmentId,
      credentialGroupOptionId: 'salesforce',
      organizationId,
      type: 'managed_oauth',
      displayName: 'Fixture Salesforce account',
      providerId: 'salesforce',
      managedOauthStatus: 'active',
      managedOauthScopeVersion: salesforcePolicy.scopeVersion,
      grantedScopes: salesforcePolicy.requiredScopes,
      providerSubjectId: salesforceCredentialId,
      authorizationAppId: salesforcePolicy.authorizationAppId,
      encryptedOauthTokenSet: await encryptManagedOAuthTokenSet({
        accessToken: 'assistant-salesforce-token',
        refreshToken: 'assistant-salesforce-refresh',
      }),
      grantedAt: new Date(),
    })
    await db.insert(credential).values(
      [
        {
          id: credentialId,
          createdBy: ownerId,
          credentialGroupEnrollmentId: enrollmentId,
          credentialGroupOptionId: 'gmail',
        },
        {
          id: secondCredentialId,
          createdBy: ownerId,
          credentialGroupEnrollmentId: enrollmentId,
          credentialGroupOptionId: 'gmail-second',
        },
        {
          id: otherCredentialId,
          createdBy: otherUserId,
          credentialGroupEnrollmentId: otherEnrollmentId,
          credentialGroupOptionId: 'gmail',
        },
      ].map((account) => ({
        ...account,
        organizationId,
        type: 'managed_oauth' as const,
        displayName: 'Fixture Gmail account',
        providerId: 'google-email',
        managedOauthStatus: 'active' as const,
        managedOauthScopeVersion: 1,
        grantedScopes: [],
        providerSubjectId: account.id,
        authorizationAppId: 'fixture',
        encryptedOauthTokenSet: 'fixture-not-a-provider-token',
        grantedAt: new Date(),
        providerMetadata: { email: `${account.id}@example.test` },
      }))
    )
    await db.insert(organizationSearchIntegration).values(
      ['jira', 'google_drive'].map((connectorType) => ({
        organizationId,
        connectorType,
        approved: true,
      }))
    )
    await db.insert(copilotChats).values({
      id: chatId,
      userId: ownerId,
      organizationId,
      type: 'mothership',
      config: { conversationMode: 'assistant' },
      conversationId: streamId,
    })
    await db.insert(copilotRuns).values({
      id: runId,
      chatId,
      userId: ownerId,
      organizationId,
      executionId: generateId(),
      streamId,
      toolExecutionVersion: 3,
    })
  })

  beforeEach(async () => {
    await db
      .update(copilotChats)
      .set({ conversationId: streamId })
      .where(eq(copilotChats.id, chatId))
    const jiraPolicy = await getCredentialGroupProviderAdapter('jira').getPolicy(undefined, {})
    await db
      .update(credential)
      .set({
        grantedScopes: jiraPolicy.requiredScopes,
        managedOauthStatus: 'active',
        managedOauthScopeVersion: jiraPolicy.scopeVersion,
        authorizationAppId: jiraPolicy.authorizationAppId,
      })
      .where(eq(credential.id, jiraCredentialId))
    await db.update(organization).set({ metadata: {} }).where(eq(organization.id, organizationId))
    await db
      .update(organizationSearchIntegration)
      .set({ approved: true })
      .where(eq(organizationSearchIntegration.organizationId, organizationId))
    await db
      .delete(assistantToolPermission)
      .where(eq(assistantToolPermission.organizationId, organizationId))
    await db
      .update(credential)
      .set({ managedOauthStatus: 'active' })
      .where(eq(credential.id, credentialId))
    await db
      .insert(member)
      .values({ id: generateId(), userId: ownerId, organizationId, role: 'member' })
      .onConflictDoNothing()
    await db.delete(copilotAsyncToolCalls).where(eq(copilotAsyncToolCalls.runId, runId))
    await db
      .update(copilotRuns)
      .set({ status: 'active', toolAdmissionClosedAt: null })
      .where(eq(copilotRuns.id, runId))
  })

  afterAll(async () => {
    await db
      .delete(organization)
      .where(inArray(organization.id, [organizationId, otherOrganizationId]))
    await db.delete(user).where(inArray(user.id, [ownerId, otherUserId]))
  })
}

export function assistantExecutionContext(): ExecutionContext {
  return {
    userId: ownerId,
    workflowId: '',
    organizationId,
    chatOrganizationId: organizationId,
    chatId,
    runId,
    requestMode: 'assistant',
    copilotToolExecution: true,
    resolvedSecretTraceRegistry: new ResolvedSecretTraceRegistry(),
  }
}

export function deliver(call: Awaited<ReturnType<typeof prepare>>, options?: OrchestratorOptions) {
  const toolCall: ToolCallState = {
    id: call.toolCallId,
    name: call.toolId,
    params: call.args,
    status: 'pending',
  }
  return executeToolAndReport(
    call.toolCallId,
    createStreamingContext({ runId, chatId, toolCalls: new Map([[call.toolCallId, toolCall]]) }),
    assistantExecutionContext(),
    options
  )
}
