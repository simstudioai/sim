/**
 * The Credential block's Get Asker's Account against real PostgreSQL, real workspace authorization
 * and the real Access policy; only Slack's API and the organization's entitlement are faked. It must return the account of whoever
 * started the run and no one else's.
 *
 * Failure modes: returning the workflow owner's account to a Slack asker; trusting a Slack event
 * that names someone who did not write the message; a run with no person borrowing an account;
 * someone with no enrollment being looked up by email and landing on another person's; a
 * disconnected or expired account reported as connected; a workspace outside the Access tab
 * reading anyone's status; a caller substituting the asker through input, a rewritten asker
 * principal, or one minted for another run.
 */
import { db } from '@sim/db'
import {
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  member,
  organization,
  permissions,
  resourcePolicy,
  user,
  workflow,
  workflowDeploymentVersion,
  workflowExecutionLogs,
  workflowExecutionSnapshots,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createExecutionContext } from '@sim/testing/factories'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { markCopilotWorkspaceInvocation } from '@/lib/core/application/copilot-workspace-invocation'
import { encryptSecret } from '@/lib/core/security/encryption'
import { CREDENTIAL_GROUP_DELEGATION_AUDIENCE } from '@/lib/credential-groups/application/authorization'
import { getAskerAccountConnectionStatus } from '@/lib/credential-groups/application/connection-requests'
import { buildOrganizationAccountAccessPolicy } from '@/lib/credential-groups/application/workspace-access-policy'
import { connectRequestHandle } from '@/lib/credential-groups/connect-request-handle'
import { getCredentialGroupProviderId } from '@/lib/credential-groups/providers'
import {
  createExecutorOrganizationPrincipal,
  createExecutorPrincipalFromExecutionContext,
} from '@/lib/internal/principals/executor'
import { ASKER_ACCOUNT_PERSONS } from '@/lib/internal/principals/run-person'
import { slackMessageHash } from '@/lib/internal/slack/direct-ask'
import { NO_SECRET_AUTHORITY } from '@/lib/mothership/secret-mount-policy'
import { SELECTOR_DELEGATION_AUDIENCE } from '@/lib/selectors/application/operations'
import { SelectorOptionsUnavailableError } from '@/lib/selectors/server/errors'
import { internalSelectorAttachments } from '@/lib/selectors/server/internal'
import { createSelectorProtectedValues } from '@/lib/selectors/server/protected-values'
import { CredentialBlockHandler } from '@/executor/handlers/credential/handler'
import type { ExecutionContext, ExecutorDelegationOrigin, SlackAsk } from '@/executor/types'
import type { SerializedBlock } from '@/serializer/types'

const { mockSlack } = vi.hoisted(() => ({ mockSlack: vi.fn() }))
vi.mock('@/lib/internal/slack/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/internal/slack/client')>()),
  requestSlackApi: mockSlack,
}))
vi.mock('@/lib/credential-groups/scoped-availability', () => ({
  isScopedCredentialGroupsAvailable: async () => true,
}))

const TEAM = 'T1'
const TEXT = '<@UBOT> which tickets are mine?'
const SCOPES = { authorizationAppId: 'app', requiredScopes: ['read'], scopeVersion: 1 }
const option = (provider: 'slack' | 'jira') => ({
  id: `option-${provider}`,
  provider,
  label: provider,
  ...SCOPES,
  required: false,
  status: 'active' as const,
})
const JIRA = getCredentialGroupProviderId('jira')

const organizationId = generateId()
const askerId = generateId()
const ownerId = generateId()
const newcomerId = generateId()
/** Held the newcomer's address before them; their enrollment still carries it. */
const formerHolderId = generateId()
const workspaceId = generateId()
const outsideWorkspaceId = generateId()
const workflowId = generateId()
/** A workflow in a workspace the Access tab does not list. */
const outsideWorkflowId = generateId()
const groupId = generateId()
const botId = generateId()
const deploymentVersionId = generateId()
const snapshotId = generateId()
/** Runs Sim is executing right now: a deployed one for triggers and a draft one started in Sim. */
const deployedRunId = generateId()
const draftRunId = generateId()
const outsideRunId = generateId()
const domain = `${generateId().slice(0, 10).toLowerCase()}.test`
const emailOf = (id: string) => `${id}@${domain}`.toLowerCase()
/** Each person's Slack user ID, and the Jira account they connected, if any. */
const people = {
  [askerId]: { slack: 'UASKER', jira: 'active' },
  [ownerId]: { slack: 'UOWNER', jira: 'active' },
  [newcomerId]: { slack: null, jira: null },
  [formerHolderId]: { slack: 'UFORMER', jira: 'active' },
} as const
const enrollmentEmailOf = (userId: string) =>
  emailOf(userId === formerHolderId ? newcomerId : userId)
const jiraCredentialOf: Record<string, string> = {}

async function setJira(userId: string, status: 'active' | 'needs_reauth') {
  await db
    .update(credential)
    .set({ managedOauthStatus: status })
    .where(eq(credential.id, jiraCredentialOf[userId]))
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    Object.keys(people).map((id) => ({
      id,
      name: id,
      email: id === formerHolderId ? `former-${emailOf(id)}` : emailOf(id),
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(organization).values({
    id: organizationId,
    slug: organizationId,
    name: 'Asker account fixture',
    createdAt: now,
  })
  await db.insert(member).values(
    Object.keys(people).map((userId) => ({
      id: generateId(),
      organizationId,
      userId,
      role: userId === ownerId ? 'owner' : 'member',
    }))
  )
  await insertWorkspaceFixture(
    db,
    [workspaceId, outsideWorkspaceId].map((id) => ({
      id,
      name: 'Asker account workspace',
      ownerId,
      billedAccountUserId: ownerId,
      organizationId,
    }))
  )
  await db.insert(permissions).values(
    [ownerId, newcomerId].map((userId) => ({
      id: generateId(),
      entityType: 'workspace' as const,
      entityId: workspaceId,
      userId,
      permissionType: 'read' as const,
    }))
  )
  await db.insert(permissions).values({
    id: generateId(),
    entityType: 'workspace' as const,
    entityId: outsideWorkspaceId,
    userId: ownerId,
    permissionType: 'read' as const,
  })
  await db.insert(workflow).values(
    [
      [workflowId, workspaceId],
      [outsideWorkflowId, outsideWorkspaceId],
    ].map(([id, inWorkspaceId]) => ({
      id,
      userId: ownerId,
      workspaceId: inWorkspaceId,
      name: 'Slack agent',
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(workflowDeploymentVersion).values({
    id: deploymentVersionId,
    workflowId,
    version: 1,
    isActive: true,
    state: { blocks: {}, edges: [], loops: {}, parallels: {} },
  })
  await db.insert(workflowExecutionSnapshots).values(
    [workflowId, outsideWorkflowId].map((id) => ({
      id: id === workflowId ? snapshotId : generateId(),
      workflowId: id,
      stateHash: `${snapshotId}-${id}`,
      stateData: {},
    }))
  )
  await db.insert(workflowExecutionLogs).values(
    [
      { executionId: deployedRunId, deploymentVersionId, trigger: 'webhook' },
      { executionId: draftRunId, deploymentVersionId: null, trigger: 'manual' },
    ].map((run) => ({
      id: generateId(),
      workflowId,
      workspaceId,
      stateSnapshotId: snapshotId,
      level: 'info',
      status: 'running',
      startedAt: now,
      ...run,
    }))
  )
  const [outsideSnapshot] = await db
    .select({ id: workflowExecutionSnapshots.id })
    .from(workflowExecutionSnapshots)
    .where(eq(workflowExecutionSnapshots.workflowId, outsideWorkflowId))
  await db.insert(workflowExecutionLogs).values({
    id: generateId(),
    workflowId: outsideWorkflowId,
    workspaceId: outsideWorkspaceId,
    executionId: outsideRunId,
    deploymentVersionId: null,
    trigger: 'manual',
    stateSnapshotId: outsideSnapshot.id,
    level: 'info',
    status: 'running',
    startedAt: now,
  })
  await db.insert(credentialGroup).values({
    id: groupId,
    organizationId,
    publicId: groupId,
    name: 'Accounts',
    options: [option('slack'), option('jira')],
  })
  await db.insert(resourcePolicy).values({
    id: generateId(),
    organizationId,
    resourceType: 'credential_group',
    resourceId: groupId,
    document: buildOrganizationAccountAccessPolicy(groupId, [
      { workspaceId, access: { mode: 'all' } },
    ]),
  })
  for (const [userId, accounts] of Object.entries(people)) {
    if (!accounts.slack) continue
    const enrollmentId = generateId()
    await db.insert(credentialGroupEnrollment).values({
      id: enrollmentId,
      credentialGroupId: groupId,
      email: enrollmentEmailOf(userId),
      userId,
      status: 'completed',
      invitationExpiresAt: now,
      invitedAt: now,
    })
    const connected = (provider: 'slack' | 'jira', subject: string) => ({
      id: generateId(),
      organizationId,
      type: 'managed_oauth' as const,
      displayName: `${provider} of ${userId}`,
      providerId: getCredentialGroupProviderId(provider),
      authorizationAppId: 'app',
      credentialGroupEnrollmentId: enrollmentId,
      credentialGroupOptionId: `option-${provider}`,
      managedOauthScopeVersion: 1,
      managedOauthStatus: 'active' as const,
      grantedScopes: ['read'],
      encryptedOauthTokenSet: 'unused',
      grantedAt: now,
      providerSubjectId: subject,
      providerTenantId: provider === 'slack' ? TEAM : 'site',
      providerMetadata: { email: emailOf(userId) },
      createdBy: userId,
    })
    const jira = connected('jira', `jira-${userId}`)
    jiraCredentialOf[userId] = jira.id
    await db.insert(credential).values([connected('slack', accounts.slack), jira])
  }
  const { encrypted } = await encryptSecret(JSON.stringify({ botToken: 'xoxb-test' }))
  await db.insert(credential).values({
    id: botId,
    workspaceId,
    type: 'service_account',
    displayName: 'Their bot',
    providerId: 'slack-custom-bot',
    encryptedServiceAccountKey: encrypted,
    createdBy: ownerId,
  })
})

afterAll(async () => {
  await db.delete(credentialGroup).where(eq(credentialGroup.id, groupId))
  const workflowIds = [workflowId, outsideWorkflowId]
  await db
    .delete(workflowExecutionLogs)
    .where(inArray(workflowExecutionLogs.workflowId, workflowIds))
  await db
    .delete(workflowExecutionSnapshots)
    .where(inArray(workflowExecutionSnapshots.workflowId, workflowIds))
  await db.delete(workflow).where(inArray(workflow.id, workflowIds))
  await deleteWorkspaceFixture(db, inArray(workspace.id, [workspaceId, outsideWorkspaceId]))
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(inArray(user.id, Object.keys(people)))
})

const messageTs = `${Math.floor(Date.now() / 1000) - 5}.000100`
const ask = (): SlackAsk => ({
  credentialId: botId,
  channelId: 'C1',
  messageTs,
  contentHash: slackMessageHash({ text: TEXT }),
  receivedAt: Date.now(),
})

/** Slack's own record of who wrote the message, whatever the delivered event claimed. */
const slackShows = (author: string) =>
  mockSlack.mockImplementation(async ({ method }: { method: string }) => ({
    status: 200,
    data:
      method === 'auth.test'
        ? { ok: true, team_id: TEAM, user_id: 'UBOT', bot_id: 'B1' }
        : { ok: true, messages: [{ ts: messageTs, user: author, text: TEXT }] },
  }))

const fromSlack = (sender: string): ExecutorDelegationOrigin => ({
  workflowId,
  principal: {
    kind: 'system',
    serviceId: 'webhook',
    workspaceId,
    workflowId,
    webhookId: 'webhook',
    provider: 'slack',
    subject: { kind: 'external_user', provider: 'slack', tenantId: TEAM, subjectId: sender },
  },
  executionId: deployedRunId,
  currentWorkflow: { workflowId, mode: 'deployment', deploymentVersionId },
  personClaim: { proof: 'slack_ask', ask: ask() },
})
const startedInSim = (userId: string): ExecutorDelegationOrigin => ({
  workflowId,
  subjectUserId: userId,
  principal: { kind: 'session', userId, sessionId: generateId() },
  executionId: draftRunId,
  currentWorkflow: { workflowId, mode: 'draft' },
})
const scheduled: ExecutorDelegationOrigin = {
  workflowId,
  principal: { kind: 'system', serviceId: 'schedule', workspaceId, workflowId },
  executionId: deployedRunId,
  currentWorkflow: { workflowId, mode: 'deployment', deploymentVersionId },
}

const fromChat = (visitorId: string): ExecutorDelegationOrigin => ({
  workflowId,
  principal: {
    kind: 'system',
    serviceId: 'chat',
    workspaceId,
    workflowId,
    subject: { kind: 'authenticated_email', email: emailOf(visitorId) },
  },
  personClaim: { proof: 'chat_sso', userId: visitorId },
  executionId: deployedRunId,
  currentWorkflow: { workflowId, mode: 'deployment', deploymentVersionId },
})

const runContext = (
  executorDelegationOrigin: ExecutorDelegationOrigin,
  run: { workflowId: string; workspaceId: string } = { workflowId, workspaceId }
): ExecutionContext => ({
  ...createExecutionContext({ workflowId: run.workflowId }),
  workspaceId: run.workspaceId,
  userId: ownerId,
  executorDelegationOrigin,
})

const askerAccount = (ctx: ExecutionContext) =>
  new CredentialBlockHandler().execute(ctx, {} as SerializedBlock, {
    operation: 'get_asker_account',
    organizationProvider: JIRA,
  })

describe("Get Asker's Account", () => {
  beforeEach(() => {
    mockSlack.mockReset()
  })

  it('returns the Slack asker’s own account, not the workflow owner’s', async () => {
    slackShows('UASKER')
    const result = await askerAccount(runContext(fromSlack('UASKER')))
    expect(result).toMatchObject({
      status: 'connected',
      connected: true,
      credentialId: jiraCredentialOf[askerId],
    })
  })

  it('refuses an event naming someone who did not write the message', async () => {
    slackShows('UASKER')
    await expect(askerAccount(runContext(fromSlack('UOWNER')))).rejects.toThrow(
      'did not confirm who sent'
    )
  })

  it('returns the account of the person who started the run in Sim', async () => {
    const result = await askerAccount(runContext(startedInSim(ownerId)))
    expect(result).toMatchObject({ connected: true, credentialId: jiraCredentialOf[ownerId] })
  })

  it('refuses a run with no person instead of using anyone’s account', async () => {
    await expect(askerAccount(runContext(scheduled))).rejects.toThrow('this run has no person')
  })

  it('refuses a deployed chat, whose visitor asked a question but did not hand over an account', async () => {
    await expect(askerAccount(runContext(fromChat(askerId)))).rejects.toThrow(
      'this run has no person'
    )
  })

  /** The run's workspace authority and the asker principal, minted from one binding as the block does. */
  const principalsOf = async (ctx: ExecutionContext) => {
    const audience = CREDENTIAL_GROUP_DELEGATION_AUDIENCE
    const principal = await createExecutorPrincipalFromExecutionContext({ context: ctx, audience })
    const asker = await createExecutorOrganizationPrincipal({
      context: ctx,
      audience,
      accepts: ASKER_ACCOUNT_PERSONS,
      bound: principal,
    })
    return { principal, asker }
  }

  it('acts as the asker principal’s person, whoever an input field names', async () => {
    slackShows('UASKER')
    const { principal, asker } = await principalsOf(runContext(fromSlack('UASKER')))
    const injected = { askerUserId: ownerId }
    const result = await getAskerAccountConnectionStatus.execute({
      principal,
      input: { ...injected, workspaceId, asker, providerId: JIRA },
    })
    expect(result).toMatchObject({ connected: true, credentialId: jiraCredentialOf[askerId] })
  })

  it('refuses an asker principal rewritten to name someone other than the run’s person', async () => {
    slackShows('UASKER')
    const { principal, asker } = await principalsOf(runContext(fromSlack('UASKER')))
    await expect(
      getAskerAccountConnectionStatus.execute({
        principal,
        input: { workspaceId, asker: { ...asker, subjectUserId: ownerId }, providerId: JIRA },
      })
    ).rejects.toThrow('could not match the person asking')
  })

  it('refuses an asker principal minted for another run', async () => {
    slackShows('UASKER')
    const { principal } = await principalsOf(runContext(fromSlack('UASKER')))
    const { asker } = await principalsOf(runContext(startedInSim(askerId)))
    await expect(
      getAskerAccountConnectionStatus.execute({
        principal,
        input: { workspaceId, asker, providerId: JIRA },
      })
    ).rejects.toThrow('could not match the person asking')
  })

  it('never hands someone with no enrollment the account of a former holder of their address', async () => {
    const result = await askerAccount(runContext(startedInSim(newcomerId)))
    expect(result).toMatchObject({ status: 'not_connected', connected: false, credentialId: null })
  })

  it('says an account the provider stopped honoring needs reconnecting', async () => {
    await setJira(askerId, 'needs_reauth')
    try {
      slackShows('UASKER')
      const result = await askerAccount(runContext(fromSlack('UASKER')))
      expect(result).toMatchObject({ status: 'needs_reconnect', credentialId: null })
    } finally {
      await setJira(askerId, 'active')
    }
  })

  it('links someone who changed their email since enrolling to their current address', async () => {
    const current = `renamed-${emailOf(askerId)}`
    await db.update(user).set({ email: current }).where(eq(user.id, askerId))
    try {
      slackShows('UASKER')
      const result = await askerAccount(runContext(fromSlack('UASKER')))
      expect(result).toMatchObject({ connected: true, credentialId: jiraCredentialOf[askerId] })
      const { connectUrl } = result as { connectUrl: string }
      expect(new URL(connectUrl).searchParams.get('for')).toBe(
        connectRequestHandle(groupId, current)
      )
    } finally {
      await db
        .update(user)
        .set({ email: emailOf(askerId) })
        .where(eq(user.id, askerId))
    }
  })

  it('refuses a workspace the Access tab does not allow', async () => {
    const run = { workflowId: outsideWorkflowId, workspaceId: outsideWorkspaceId }
    const origin = {
      workflowId: outsideWorkflowId,
      subjectUserId: ownerId,
      principal: { kind: 'session' as const, userId: ownerId, sessionId: generateId() },
      executionId: outsideRunId,
      currentWorkflow: { workflowId: outsideWorkflowId, mode: 'draft' as const },
    }
    await expect(askerAccount(runContext(origin, run))).rejects.toThrow(
      'Connected account groups → Access'
    )
  })
})

/** Which integrations Mothership may pick for a workspace, read as the member it acts for. */
describe('the integration picker Mothership reads', () => {
  const asMothership = async (userId: string, inWorkspaceId = workspaceId) => {
    const principal = {
      kind: 'delegated' as const,
      serviceId: 'copilot' as const,
      userIsActing: true,
      workspaceId: inWorkspaceId,
      subjectUserId: userId,
      delegationId: generateId(),
      audience: SELECTOR_DELEGATION_AUDIENCE,
      issuedAt: new Date(Date.now() - 1000),
      expiresAt: new Date(Date.now() + 60_000),
    }
    markCopilotWorkspaceInvocation(principal, NO_SECRET_AUTHORITY)
    return internalSelectorAttachments['workspace.credentialGroupProviders'].execute({
      selectorKey: 'workspace.credentialGroupProviders',
      context: {},
      request: { kind: 'list' },
      scope: { kind: 'workspace', workspaceId: inWorkspaceId },
      workspaceId: inWorkspaceId,
      principal,
      requesterUserId: userId,
      references: new Map(),
      protectedValues: createSelectorProtectedValues(),
    })
  }

  it('lists the integrations an allowed workspace may use', async () => {
    const result = await asMothership(ownerId)
    expect(result).toMatchObject({ kind: 'list' })
    const ids = 'items' in result ? result.items.map(({ id }) => id).sort() : []
    expect(ids).toEqual([JIRA, getCredentialGroupProviderId('slack')].sort())
  })

  it('says a workspace the Access tab leaves out has none', async () => {
    await expect(asMothership(ownerId, outsideWorkspaceId)).rejects.toBeInstanceOf(
      SelectorOptionsUnavailableError
    )
  })

  it('refuses Mothership acting for someone with no access to the workspace', async () => {
    await expect(asMothership(askerId)).rejects.toThrow('Insufficient workspace permissions')
  })
})
