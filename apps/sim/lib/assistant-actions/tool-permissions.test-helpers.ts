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

/** Organization that owns the fixture credential group, chat, and run. */
export const organizationId = generateId()
/** Second organization with no members, for cross-tenant isolation checks. */
export const otherOrganizationId = generateId()
/** User who owns the chat and run and is a member of `organizationId`. */
export const ownerId = generateId()
const otherUserId = generateId()
/** Owner's primary Gmail account; the default credential `prepare` passes. */
export const credentialId = generateId()
/** Owner's second Gmail account in the same credential group. */
export const secondCredentialId = generateId()
/** Gmail account enrolled by the other member, never usable by the owner. */
export const otherCredentialId = generateId()
/**
 * Owner's Jira account with the provider's current required scopes; scopes are reset before each
 * test.
 */
export const jiraCredentialId = generateId()
/** Owner's Google Docs account with the provider's current required scopes. */
export const docsCredentialId = generateId()
/** Owner's Google Sheets account with the provider's current required scopes. */
export const sheetsCredentialId = generateId()
/** Owner's Google Calendar account with the provider's current required scopes. */
export const calendarCredentialId = generateId()
/** Owner's Google Drive account with the provider's current required scopes. */
export const driveCredentialId = generateId()
/** Owner's Salesforce account whose token set includes a refresh token. */
export const salesforceCredentialId = generateId()
/** Credential group holding the Gmail, second Gmail, Jira, Google Workspace, and Salesforce options. */
export const groupId = generateId()
/** Owner's completed enrollment in the fixture credential group. */
export const enrollmentId = generateId()
const otherEnrollmentId = generateId()
/** Assistant-mode chat that the delegated principal's resource scope is bound to. */
export const chatId = generateId()
/** Active run on `chatId`; its async tool calls are cleared before each test. */
export const runId = generateId()
/** Stream id the chat's `conversationId` is reset to before each test. */
export const streamId = generateId()
/** Session principal for the owner, used for review, decisions, and permission changes. */
export const principal: SessionPrincipal = {
  kind: 'session',
  userId: ownerId,
  sessionId: generateId(),
}
/** Permission read/update input scoped to the owner's primary Gmail account. */
export const input = { organizationId, credentialId }
/** The same person acting through Copilot in the fixture chat. */
export const delegated: OrganizationDelegatedPrincipal = {
  kind: 'organization_delegated',
  serviceId: 'copilot',
  subjectUserId: ownerId,
  userIsActing: true,
  organizationId,
  delegationId: generateId(),
  audience: 'sim:assistant-actions',
  issuedAt: new Date(),
  expiresAt: new Date(Date.now() + 600_000),
  resourceScope: { chatId },
}
/**
 * Prepares an assistant action as the Copilot delegate and records its async tool call; returns the
 * invocation plus a fresh owner token.
 */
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
/** Claims a prepared call as the Copilot delegate. */
export const claim = (call: Awaited<ReturnType<typeof prepare>>) =>
  claimOrganizationAssistantAction.execute({ principal: delegated, input: call })
/** Lists the chat's pending assistant actions as the owner. */
export const review = () =>
  listOrganizationAssistantActions.execute({ principal, input: { organizationId, chatId } })
/**
 * Allows or skips a pending action at `proposalVersion` as the owner, with optional argument edits.
 */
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
/** Reads the owner's tool permissions for the primary Gmail account. */
export const read = () => readOrganizationToolPermissions.execute({ principal, input })
/** Sets the `gmail_list_labels_v2` policy at `revision` for the primary Gmail account. */
export const change = (revision: number, policy: 'allow' | 'ask' | 'block') =>
  updateOrganizationToolPermissions.execute({
    principal,
    input: { ...input, revision, change: { kind: 'tool', toolId: 'gmail_list_labels_v2', policy } },
  })

/** Seeds the shared organization, accounts, and run once per file and resets per-test state. */
export function registerToolPermissionsFixture() {
  beforeAll(async () => {
    const [jiraPolicy, docsPolicy, sheetsPolicy, calendarPolicy, drivePolicy, salesforcePolicy] =
      await Promise.all(
        (
          [
            'jira',
            'google-docs',
            'google-sheets',
            'google-calendar',
            'google-drive',
            'salesforce',
          ] as const
        ).map((provider) => getCredentialGroupProviderAdapter(provider).getPolicy(undefined, {}))
      )
    const gmailPolicy = { authorizationAppId: 'fixture', requiredScopes: [], scopeVersion: 1 }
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
      options: (
        [
          ['gmail', 'gmail', gmailPolicy],
          ['gmail-second', 'gmail', gmailPolicy],
          ['jira', 'jira', jiraPolicy],
          ['google-docs', 'google-docs', docsPolicy],
          ['google-sheets', 'google-sheets', sheetsPolicy],
          ['google-calendar', 'google-calendar', calendarPolicy],
          ['google-drive', 'google-drive', drivePolicy],
          ['salesforce', 'salesforce', salesforcePolicy],
        ] as const
      ).map(([id, provider, policy]) => ({
        id,
        provider,
        label: 'Gmail',
        authorizationAppId: policy.authorizationAppId,
        requiredScopes: policy.requiredScopes,
        scopeVersion: policy.scopeVersion,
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
    const fixtureTokenSet = await encryptManagedOAuthTokenSet({
      accessToken: 'assistant-fixture-token',
    })
    await db.insert(credential).values(
      (
        [
          [jiraCredentialId, 'jira', 'Fixture Jira account', jiraPolicy],
          [docsCredentialId, 'google-docs', 'Fixture Docs account', docsPolicy],
          [sheetsCredentialId, 'google-sheets', 'Fixture Sheets account', sheetsPolicy],
          [calendarCredentialId, 'google-calendar', 'Fixture Calendar account', calendarPolicy],
          [driveCredentialId, 'google-drive', 'Fixture Drive account', drivePolicy],
        ] as const
      ).map(([id, providerId, displayName, policy]) => ({
        id,
        createdBy: ownerId,
        credentialGroupEnrollmentId: enrollmentId,
        credentialGroupOptionId: providerId,
        organizationId,
        type: 'managed_oauth' as const,
        displayName,
        providerId,
        managedOauthStatus: 'active' as const,
        managedOauthScopeVersion: policy.scopeVersion,
        grantedScopes: policy.requiredScopes,
        providerSubjectId: id,
        authorizationAppId: policy.authorizationAppId,
        encryptedOauthTokenSet: fixtureTokenSet,
        grantedAt: new Date(),
      }))
    )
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
      ['jira', 'google_drive', 'google_calendar'].map((connectorType) => ({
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

/** Assistant-mode Copilot execution context for the owner's chat and run. */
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

/**
 * Runs a prepared call through the Mothership tool executor on a fresh streaming context, as the
 * real orchestrator would.
 */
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
