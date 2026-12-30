/**
 * Who a question to a customer's own Slack app runs as, from the signed event to the Assistant run,
 * against real PostgreSQL and Redis. The app's creator holds its signing secret and may run the
 * whole Slack workspace, so neither the event nor a Slack email says who is asking. Slack's HTTP API
 * and the model run are stood in.
 */
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { billingAttributionMock } from '@sim/testing/mocks/billing-attribution.mock'
import {
  mothershipChatPayloadMock,
  mothershipChatPayloadMockFns,
} from '@sim/testing/mocks/mothership-chat-payload.mock'
import { mothershipEnvironmentContextMock } from '@sim/testing/mocks/mothership-environment-context.mock'
import {
  mothershipHeadlessLifecycleMock,
  mothershipHeadlessLifecycleMockFns,
} from '@sim/testing/mocks/mothership-headless-lifecycle.mock'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockSlack } = vi.hoisted(() => ({ mockSlack: vi.fn() }))
vi.mock('@/lib/internal/slack/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/internal/slack/client')>()),
  requestSlackApi: mockSlack,
  postSlackMessage: (accessToken: string, body: unknown) =>
    mockSlack({ accessToken, method: 'chat.postMessage', body }),
  openSlackDm: async () => 'DROUTED',
}))
vi.mock('@/lib/knowledge/access/availability', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/knowledge/access/availability')>()),
  requireOrganizationSearchAvailable: async () => undefined,
}))
/** The suite runs each turn itself, so its outcome is known when the call returns. */
vi.mock('@/ee/slack-search/lib/queue', () => ({ enqueueSlackSearch: async () => undefined }))
vi.mock('@/ee/slack-search/application/title', () => ({
  generateSlackSearchChatTitle: async () => undefined,
}))
vi.mock('@/lib/billing/core/attribution', () => billingAttributionMock)
vi.mock('@/lib/mothership/application/load-search-integrations', () => ({
  loadCopilotSearchIntegrations: async () => '{"connections":[],"available":[]}',
}))
vi.mock('@/lib/mothership/chat/payload', () => mothershipChatPayloadMock)
vi.mock('@/lib/mothership/environment-context', () => mothershipEnvironmentContextMock)
vi.mock('@/lib/mothership/request/lifecycle/headless', () => mothershipHeadlessLifecycleMock)
vi.mock('@/executor/utils/resolved-secret-content-projection', () => ({
  projectResolvedSecretDiagnosticContent: (value: unknown) => ({ safe: true, value }),
}))
vi.mock('@/ee/slack-search/lib/assistant-stream', () => ({
  SlackSearchAssistantStream: class {
    start = async () => undefined
    finish = async () => undefined
    finishWithError = async () => undefined
    terminateAfterFailure = async () => undefined
    onEvent = async () => undefined
    assertHealthy = () => undefined
  },
}))

import { db } from '@sim/db'
import {
  copilotChats,
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  member,
  organization,
  slackApp,
  slackSearchInstallation,
  slackSearchTurn,
  user,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { desc, eq, inArray } from 'drizzle-orm'
import { encryptSecret } from '@/lib/core/security/encryption'
import { slackBotCredentialVersion } from '@/lib/oauth/slack-bot-credential-version'
import {
  getSlackSearchOnboarding,
  retrySlackSearchOnboarding,
} from '@/ee/slack-search/application/onboarding'
import { dispatchSlackSearch } from '@/ee/slack-search/lib/dispatcher'
import { handleSlackSearchMessage } from '@/ee/slack-search/lib/handlers/search-message'

const { mockRunHeadlessCopilotLifecycle } = mothershipHeadlessLifecycleMockFns

const suffix = generateId().replaceAll('-', '').toUpperCase()
const TEAM = `T${suffix}`
const APP = `A${suffix}`
const TEXT = 'What did I ask last week?'
const OPTION = { id: 'slack-option', status: 'active' }
const organizationId = generateId()
const groupId = generateId()
const credentialId = generateId()
/** Connected Slack to Sim. */
const connectedId = generateId()
/** A member of the organization who has not. */
const unconnectedId = generateId()
/** A member whose enrollment still holds a Slack account someone else connected. */
const reassignedId = generateId()
const emailOf = (userId: string) => `${userId}@custom-app-sender.test`
/** Slack's own accounts, with the email its workspace's owner gave each one. */
const slackEmails: Record<string, string> = {
  UCONNECTED: emailOf(connectedId),
  UUNCONNECTED: emailOf(unconnectedId),
  UREASSIGNED: emailOf(reassignedId),
  UADMIN: 'admin@custom-app-sender.test',
}
let credentialVersion = ''

async function connectSlack(userId: string, slackUserId: string, connectedBy = userId) {
  const now = new Date()
  const enrollmentId = generateId()
  await db.insert(credentialGroupEnrollment).values({
    id: enrollmentId,
    credentialGroupId: groupId,
    email: emailOf(userId),
    userId,
    status: 'completed',
    invitationExpiresAt: now,
    invitedAt: now,
  })
  await db.insert(credential).values({
    id: generateId(),
    organizationId,
    type: 'managed_oauth',
    displayName: slackUserId,
    providerId: 'slack',
    authorizationAppId: APP,
    credentialGroupEnrollmentId: enrollmentId,
    credentialGroupOptionId: OPTION.id,
    managedOauthScopeVersion: 1,
    managedOauthStatus: 'active',
    grantedScopes: [],
    encryptedOauthTokenSet: 'unused',
    grantedAt: now,
    providerSubjectId: slackUserId,
    providerTenantId: TEAM,
    createdBy: connectedBy,
  })
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    [connectedId, unconnectedId, reassignedId].map((id) => ({
      id,
      name: id,
      email: emailOf(id),
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db
    .insert(organization)
    .values({ id: organizationId, slug: organizationId, name: 'Custom app fixture' })
  await db.insert(member).values(
    [connectedId, unconnectedId, reassignedId].map((userId) => ({
      id: generateId(),
      organizationId,
      userId,
      role: 'member',
    }))
  )
  await db.insert(credentialGroup).values({
    id: groupId,
    organizationId,
    publicId: groupId,
    name: 'Accounts',
    options: [OPTION] as never,
  })
  await connectSlack(connectedId, 'UCONNECTED')
  await connectSlack(reassignedId, 'UREASSIGNED', connectedId)
  const { encrypted: secret } = await encryptSecret('fixture-secret')
  await db.insert(slackApp).values({
    id: APP,
    kind: 'custom',
    organizationId,
    clientId: 'client',
    encryptedClientSecret: secret,
    encryptedSigningSecret: secret,
    revision: 'app-revision',
  })
  const { encrypted: botToken } = await encryptSecret(JSON.stringify({ botToken: 'xoxb-fixture' }))
  credentialVersion = slackBotCredentialVersion(botToken, 'app-revision')
  await db.insert(credential).values({
    id: credentialId,
    organizationId,
    type: 'service_account',
    displayName: 'Their bot',
    providerId: 'slack-custom-bot',
    slackAppId: APP,
    encryptedServiceAccountKey: botToken,
    createdBy: connectedId,
  })
  await db.insert(slackSearchInstallation).values({
    id: generateId(),
    organizationId,
    credentialId,
    appId: APP,
    slackAppId: APP,
    teamId: TEAM,
    teamName: 'Fixture',
    botUserId: 'UBOT',
    enabled: true,
    credentialVersion,
    revision: 'installation-revision',
  })
  mothershipChatPayloadMockFns.mockBuildCopilotRequestPayload.mockResolvedValue({
    mode: 'assistant',
  })
})

afterAll(async () => {
  await db.delete(copilotChats).where(eq(copilotChats.organizationId, organizationId))
  await db.delete(slackSearchInstallation).where(eq(slackSearchInstallation.appId, APP))
  await db.delete(credential).where(eq(credential.organizationId, organizationId))
  await db.delete(credentialGroup).where(eq(credentialGroup.id, groupId))
  await db.delete(slackApp).where(eq(slackApp.id, APP))
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(inArray(user.id, [connectedId, unconnectedId, reassignedId]))
})

interface Message {
  user: string
  channel: string
  text: string
}
let sequence = 0
/** What the bot said, newest last. */
let replies: string[] = []
/** The last event delivered. */
let delivery: Record<string, unknown> = {}

/** Delivers an event claiming `claimed` and runs its turn, where Slack's own record is `sent`. */
async function ask(sent: Message, claimed: Message = sent) {
  sequence += 1
  const now = Date.now()
  const ts = `${Math.floor(now / 1000) - 5}.${String(sequence).padStart(6, '0')}`
  replies = []
  mockSlack.mockImplementation(
    async (call: { method: string; query?: Record<string, string>; body?: unknown }) => {
      const reply = (data: Record<string, unknown>) => ({
        status: 200,
        data: { ok: true, ...data },
      })
      switch (call.method) {
        case 'users.info': {
          const id = call.query?.user ?? ''
          return reply({
            user: {
              id,
              team_id: TEAM,
              deleted: false,
              is_bot: false,
              profile: { email: slackEmails[id] },
            },
          })
        }
        case 'auth.test':
          return reply({ team_id: TEAM, user_id: 'UBOT', bot_id: 'B1' })
        case 'conversations.history':
          return reply({
            messages:
              call.query?.channel === sent.channel && call.query.latest === ts
                ? [{ ts, user: sent.user, text: sent.text }]
                : [],
          })
        case 'chat.getPermalink':
          return reply({ permalink: `https://fixture.slack.com/archives/${sent.channel}/p1` })
        case 'chat.postEphemeral':
          replies.push(JSON.stringify(call.body))
          return reply({})
        case 'chat.postMessage':
          replies.push(JSON.stringify(call.body))
          return reply({
            ts: `${Math.floor(now / 1000)}.${String(sequence).padStart(6, '0')}`,
            channel: (call.body as { channel: string }).channel,
          })
        default:
          throw new Error(`Unexpected Slack call: ${call.method}`)
      }
    }
  )
  delivery = {
    type: 'event_callback',
    api_app_id: APP,
    team_id: TEAM,
    event_id: `Ev${suffix}${sequence}`,
    event_time: Math.floor(now / 1000),
    event: {
      type: claimed.channel.startsWith('D') ? 'message' : 'app_mention',
      ...(claimed.channel.startsWith('D') ? { channel_type: 'im' } : {}),
      ...claimed,
      ts,
    },
  }
  await deliver()
  await runLatestTurn()
}

const deliver = () =>
  dispatchSlackSearch({
    credentialId,
    credentialVersion,
    receivedAt: Date.now(),
    body: delivery,
  })

async function runLatestTurn() {
  const [turn] = await db
    .select({ id: slackSearchTurn.id })
    .from(slackSearchTurn)
    .innerJoin(
      slackSearchInstallation,
      eq(slackSearchTurn.installationId, slackSearchInstallation.id)
    )
    .where(eq(slackSearchInstallation.appId, APP))
    .orderBy(desc(slackSearchTurn.ordinal))
    .limit(1)
  await handleSlackSearchMessage({ turnId: turn.id })
}

/** The Sim users the Assistant ran as. */
const ranAs = () => mockRunHeadlessCopilotLifecycle.mock.calls.map(([, options]) => options.userId)

describe("a question to a customer's own Slack app", () => {
  beforeEach(() => {
    mockRunHeadlessCopilotLifecycle.mockReset().mockResolvedValue({
      success: true,
      content: 'Answer',
      contentBlocks: [],
      toolCalls: [],
    })
  })

  it('runs as the member who sent it', async () => {
    await ask({ user: 'UCONNECTED', channel: 'D1', text: TEXT })
    expect(ranAs()).toEqual([connectedId])
  })

  it('confirms a channel mention in its channel after the answer moved to a DM', async () => {
    await ask({ user: 'UCONNECTED', channel: 'C1', text: `<@UBOT> ${TEXT}` })
    expect(ranAs()).toEqual([connectedId])
  })

  it('refuses an event that names someone who did not send the message', async () => {
    const claimed = { user: 'UCONNECTED', channel: 'D1', text: TEXT }
    await ask({ ...claimed, user: 'UADMIN' }, claimed)
    expect(ranAs()).toEqual([])
    expect(replies.join()).toContain('couldn’t confirm with Slack')
  })

  it('repeats nothing from an unconfirmed mention to the person it names', async () => {
    const claimed = { user: 'UCONNECTED', channel: 'C1', text: `<@UBOT> ${TEXT}` }
    await ask({ ...claimed, user: 'UADMIN' }, claimed)
    expect(ranAs()).toEqual([])
    expect(replies).toHaveLength(1)
    expect(replies.join()).not.toContain(TEXT)
  })

  it('refuses an event that changes what its sender wrote', async () => {
    const sent = { user: 'UCONNECTED', channel: 'D1', text: 'thanks!' }
    await ask(sent, { ...sent, text: TEXT })
    expect(ranAs()).toEqual([])
  })

  it('answers a message once, however often its event is signed again', async () => {
    await ask({ user: 'UCONNECTED', channel: 'D1', text: TEXT })
    delivery = { ...delivery, event_id: `EvAgain${suffix}` }
    await deliver()
    await runLatestTurn()
    expect(ranAs()).toEqual([connectedId])
  })

  it('refuses a Slack account the member did not connect themselves', async () => {
    await ask({ user: 'UREASSIGNED', channel: 'D3', text: TEXT })
    expect(ranAs()).toEqual([])
  })

  describe('when the member lost good standing after connecting Slack', () => {
    const change = (values: Partial<typeof user.$inferInsert>) =>
      db.update(user).set(values).where(eq(user.id, connectedId))
    afterEach(() => change({ banned: false, emailVerified: true }))

    it('refuses a banned member', async () => {
      await change({ banned: true })
      await expect(ask({ user: 'UCONNECTED', channel: 'D1', text: TEXT })).rejects.toThrow(
        'is blocked or suspended'
      )
      expect(ranAs()).toEqual([])
    })

    it('asks a member without a verified email to finish setting up', async () => {
      await change({ emailVerified: false })
      await ask({ user: 'UCONNECTED', channel: 'D1', text: TEXT })
      expect(ranAs()).toEqual([])
      expect(replies.join()).toContain('Get started with Sim')
    })
  })

  it('never trusts a Slack email, and answers the original question once Slack is connected', async () => {
    await ask({ user: 'UUNCONNECTED', channel: 'D2', text: TEXT })
    expect(ranAs()).toEqual([])
    const token = /slack-search\/connect\/([0-9a-f-]{36})/.exec(replies.join())?.[1] ?? ''
    const call = { principal: createSessionPrincipal({ userId: unconnectedId }), input: { token } }
    await expect(getSlackSearchOnboarding.execute(call)).resolves.toMatchObject({
      status: 'needs_sources',
    })
    await expect(retrySlackSearchOnboarding.execute(call)).rejects.toThrow(
      'Connect your Slack account'
    )

    await connectSlack(unconnectedId, 'UUNCONNECTED')
    await retrySlackSearchOnboarding.execute(call)
    await runLatestTurn()
    expect(ranAs()).toEqual([unconnectedId])
  })
})
