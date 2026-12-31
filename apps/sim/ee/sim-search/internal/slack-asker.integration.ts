import { PrincipalSubjectUserRequiredError } from '@sim/auth/principal'
/**
 * Organization Search in a run a customer's own Slack bot started, against real PostgreSQL: it acts
 * as the member who asked the bot, known by the Slack account they connected. Each refusal is a way
 * a run could otherwise read as someone who did not ask.
 */
import { db } from '@sim/db'
import {
  copilotChats,
  copilotMessages,
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  member,
  organization,
  user,
  workflow,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { encryptSecret } from '@/lib/core/security/encryption'
import { createExecutorOrganizationPrincipal } from '@/lib/internal/principals/executor'
import { ORGANIZATION_SEARCH_PERSONS } from '@/lib/internal/principals/run-person'
import { slackMessageHash } from '@/lib/internal/slack/direct-ask'
import { KNOWLEDGE_DELEGATION_AUDIENCE } from '@/lib/knowledge/application/authorization'
import { executeOrganizationSearchTool } from '@/ee/sim-search/internal/execute-tool'
import type { ExecutorDelegationOrigin, SlackAsk } from '@/executor/types'

const { mockSlack } = vi.hoisted(() => ({ mockSlack: vi.fn() }))
vi.mock('@/lib/internal/slack/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/internal/slack/client')>()),
  requestSlackApi: mockSlack,
}))
vi.mock('@/lib/knowledge/access/availability', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/knowledge/access/availability')>()),
  requireOrganizationSearchAvailable: async () => undefined,
}))

const TEAM = 'T1'
const OTHER_TEAM = 'T2'
const TEXT = '<@UBOT> what did I ask last week?'
const OPTION = { id: 'slack-option', status: 'active' }
const organizationId = generateId()
const otherOrganizationId = generateId()
const askerId = generateId()
const ownerId = generateId()
const formerMemberId = generateId()
const workspaceId = generateId()
const workflowId = generateId()
const groupId = generateId()
const botId = generateId()
const foreignBotId = generateId()
const otherWorkspaceId = generateId()
const people: Record<string, string> = {
  [askerId]: 'UASKER',
  [ownerId]: 'UOWNER',
  [formerMemberId]: 'UFORMER',
}
const chatTitle = (userId: string) => `Question by ${people[userId]}`

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    Object.keys(people).map((id) => ({
      id,
      name: id,
      email: `${id}@slack-asker.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(organization).values(
    [organizationId, otherOrganizationId].map((id) => ({
      id,
      slug: id,
      name: 'Asker fixture',
      createdAt: now,
    }))
  )
  await db.insert(member).values(
    [
      [askerId, organizationId],
      [ownerId, organizationId],
      [formerMemberId, otherOrganizationId],
    ].map(([userId, organizationId]) => ({
      id: generateId(),
      organizationId,
      userId,
      role: 'member',
    }))
  )
  await insertWorkspaceFixture(
    db,
    [workspaceId, otherWorkspaceId].map((id) => ({
      id,
      name: 'Asker workspace',
      ownerId,
      billedAccountUserId: ownerId,
      organizationId,
    }))
  )
  await db.insert(workflow).values({
    id: workflowId,
    userId: ownerId,
    workspaceId,
    name: 'Slack agent',
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(credentialGroup).values({
    id: groupId,
    organizationId,
    publicId: groupId,
    name: 'Accounts',
    options: [OPTION] as never,
  })
  for (const [userId, slackUserId] of Object.entries(people)) {
    const enrollmentId = generateId()
    await db.insert(credentialGroupEnrollment).values({
      id: enrollmentId,
      credentialGroupId: groupId,
      email: `${userId}@slack-asker.test`,
      userId,
      status: 'completed',
      invitationExpiresAt: now,
      invitedAt: now,
    })
    const connected = [{ tenant: TEAM, subject: slackUserId }]
    /** Slack user IDs are unique only within a workspace: the owner has the asker's in another. */
    if (userId === ownerId) connected.push({ tenant: OTHER_TEAM, subject: people[askerId] })
    await db.insert(credential).values(
      connected.map(({ tenant, subject }) => ({
        id: generateId(),
        organizationId,
        type: 'managed_oauth' as const,
        displayName: subject,
        providerId: 'slack',
        authorizationAppId: 'app',
        credentialGroupEnrollmentId: enrollmentId,
        credentialGroupOptionId: OPTION.id,
        managedOauthScopeVersion: 1,
        managedOauthStatus: 'active' as const,
        grantedScopes: [],
        encryptedOauthTokenSet: 'unused',
        grantedAt: now,
        providerSubjectId: subject,
        providerTenantId: tenant,
        createdBy: userId,
      }))
    )
    const chatId = generateId()
    await db.insert(copilotChats).values({
      id: chatId,
      userId,
      organizationId,
      type: 'mothership',
      title: chatTitle(userId),
    })
    await db.insert(copilotMessages).values({
      chatId,
      messageId: generateId(),
      role: 'user',
      content: { id: generateId(), role: 'user', content: chatTitle(userId) } as never,
      seq: 0,
    })
  }
  const { encrypted } = await encryptSecret(JSON.stringify({ botToken: 'xoxb-test' }))
  await db.insert(credential).values(
    [
      [botId, workspaceId],
      [foreignBotId, otherWorkspaceId],
    ].map(([id, workspaceId]) => ({
      id,
      workspaceId,
      type: 'service_account' as const,
      displayName: 'Their bot',
      providerId: 'slack-custom-bot',
      encryptedServiceAccountKey: encrypted,
      createdBy: ownerId,
    }))
  )
})

afterAll(async () => {
  await db.delete(copilotChats).where(inArray(copilotChats.userId, Object.keys(people)))
  await db.delete(credentialGroup).where(eq(credentialGroup.id, groupId))
  await db.delete(workflow).where(eq(workflow.id, workflowId))
  await deleteWorkspaceFixture(db, inArray(workspace.id, [workspaceId, otherWorkspaceId]))
  await db
    .delete(organization)
    .where(inArray(organization.id, [organizationId, otherOrganizationId]))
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

/** Slack's own record of the message, whatever the delivered event claimed. */
const slackShows = (author: string) =>
  mockSlack.mockImplementation(async ({ method }: { method: string }) => ({
    status: 200,
    data:
      method === 'auth.test'
        ? { ok: true, team_id: TEAM, user_id: 'UBOT', bot_id: 'B1' }
        : { ok: true, messages: [{ ts: messageTs, user: author, text: TEXT }] },
  }))

function origin(
  sender: string,
  change: Partial<ExecutorDelegationOrigin> = {},
  tenantId = TEAM
): ExecutorDelegationOrigin {
  return {
    workflowId,
    principal: {
      kind: 'system',
      serviceId: 'webhook',
      workspaceId,
      workflowId,
      webhookId: 'webhook',
      provider: 'slack',
      subject: { kind: 'external_user', provider: 'slack', tenantId, subjectId: sender },
    },
    personClaim: { proof: 'slack_ask', ask: ask() },
    ...change,
  }
}

/** Lists the acting person's own chat questions, which no one else may read. */
async function listMyQuestions(executorDelegationOrigin: ExecutorDelegationOrigin) {
  const response = await executeOrganizationSearchTool({
    toolId: 'organization_list_my_chat_history',
    input: {},
    headers: new Headers(),
    context: { workflowId, workspaceId, userId: ownerId, executorDelegationOrigin },
    requestId: generateId(),
  })
  return { status: response.status, text: JSON.stringify(await response.json()) }
}

describe('Organization Search in a run a Slack bot started', () => {
  beforeEach(() => {
    mockSlack.mockReset()
  })

  it('acts as the member who asked, not the workflow owner the run is billed to', async () => {
    slackShows('UASKER')
    const { status, text } = await listMyQuestions(origin('UASKER'))
    expect(status).toBe(200)
    expect(text).toContain(chatTitle(askerId))
    expect(text).not.toContain(chatTitle(ownerId))
  })

  it('asks Slack once for a run that searches more than once', async () => {
    slackShows('UASKER')
    const run = origin('UASKER')
    await listMyQuestions(run)
    expect((await listMyQuestions(run)).status).toBe(200)
    expect(
      mockSlack.mock.calls.filter(([{ method }]) => method === 'conversations.history')
    ).toHaveLength(1)
  })

  it('refuses an event naming someone who did not write the message', async () => {
    slackShows('UASKER')
    const { status, text } = await listMyQuestions(origin('UOWNER'))
    expect(status).toBe(403)
    expect(text).toContain('did not confirm who sent')
  })

  it('tells someone who has not connected Slack where to connect it', async () => {
    slackShows('UNEW')
    const { status, text } = await listMyQuestions(origin('UNEW'))
    expect(status).toBe(403)
    expect(text).toContain('has not connected their Slack account')
    expect(text).toContain(organizationId)
  })

  it('refuses someone who connected Slack but has left for another organization', async () => {
    slackShows('UFORMER')
    const { status, text } = await listMyQuestions(origin('UFORMER'))
    expect(status).toBe(403)
    expect(text).toContain('has not connected their Slack account')
  })

  it.each([
    ['is banned', { banned: true }, 'is blocked or suspended'],
    ['is suspended', { suspendedAt: new Date() }, 'is blocked or suspended'],
    ['lost their verified email', { emailVerified: false }, 'no longer has a verified email'],
  ])('refuses an asker who %s after connecting Slack', async (_case, change, refusal) => {
    slackShows('UASKER')
    await db.update(user).set(change).where(eq(user.id, askerId))
    try {
      const { status, text } = await listMyQuestions(origin('UASKER'))
      expect(status).toBe(403)
      expect(text).toContain(refusal)
      expect(text).not.toContain(chatTitle(askerId))
    } finally {
      await db
        .update(user)
        .set({ banned: false, suspendedAt: null, emailVerified: true })
        .where(eq(user.id, askerId))
    }
  })

  it('says Slack could not be reached, so the run may try again', async () => {
    mockSlack.mockRejectedValue(new Error('socket hang up'))
    const { status, text } = await listMyQuestions(origin('UASKER'))
    expect(status).toBe(503)
    expect(text).toContain('could not be reached')
  })

  it('refuses a Slack account two members connected, since either could be asking', async () => {
    slackShows('UASKER')
    const [enrollment] = await db
      .select({ id: credentialGroupEnrollment.id })
      .from(credentialGroupEnrollment)
      .where(
        and(
          eq(credentialGroupEnrollment.credentialGroupId, groupId),
          eq(credentialGroupEnrollment.userId, ownerId)
        )
      )
    const duplicateId = generateId()
    await db.insert(credential).values({
      id: duplicateId,
      organizationId,
      type: 'managed_oauth',
      displayName: 'UASKER',
      providerId: 'slack',
      authorizationAppId: 'app',
      credentialGroupEnrollmentId: enrollment.id,
      credentialGroupOptionId: OPTION.id,
      managedOauthScopeVersion: 1,
      managedOauthStatus: 'active',
      grantedScopes: [],
      encryptedOauthTokenSet: 'unused',
      grantedAt: new Date(),
      providerSubjectId: 'UASKER',
      providerTenantId: TEAM,
      createdBy: ownerId,
    })
    try {
      const { status, text } = await listMyQuestions(origin('UASKER'))
      expect(status).toBe(403)
      expect(text).toContain('connected to more than one Sim account')
    } finally {
      await db.delete(credential).where(eq(credential.id, duplicateId))
    }
  })

  it('refuses the asker to an operation whose policy does not accept a Slack ask', async () => {
    slackShows('UASKER')
    const refusal = createExecutorOrganizationPrincipal({
      context: {
        workflowId,
        workspaceId,
        userId: ownerId,
        executorDelegationOrigin: origin('UASKER'),
      },
      audience: KNOWLEDGE_DELEGATION_AUDIENCE,
      accepts: ORGANIZATION_SEARCH_PERSONS.filter((proof) => proof !== 'slack_ask'),
    })
    await expect(refusal).rejects.toBeInstanceOf(PrincipalSubjectUserRequiredError)
    expect(mockSlack).not.toHaveBeenCalled()
  })

  it.each([
    [
      'a sender claimed from another Slack workspace, where the same ID is someone else',
      () => origin('UASKER', {}, OTHER_TEAM),
    ],
    ['a run with no message to confirm', () => origin('UASKER', { personClaim: undefined })],
    [
      'a run someone else resumed',
      () => origin('UASKER', { resumedBy: { subjectUserId: ownerId } }),
    ],
    [
      'a run the asker resumed, since a later resume by someone else would look the same',
      () => origin('UASKER', { resumedBy: { subjectUserId: askerId } }),
    ],
    [
      'a bot from another workspace',
      () =>
        origin('UASKER', {
          personClaim: { proof: 'slack_ask', ask: { ...ask(), credentialId: foreignBotId } },
        }),
    ],
  ])('refuses %s', async (_case, run) => {
    slackShows('UASKER')
    expect((await listMyQuestions(run())).status).toBe(403)
  })
})
