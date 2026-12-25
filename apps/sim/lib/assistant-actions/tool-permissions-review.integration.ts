import {
  AppConfigDataClient,
  StartConfigurationSessionCommand,
} from '@aws-sdk/client-appconfigdata'
import { db } from '@sim/db'
import {
  assistantToolPermission,
  copilotAsyncToolCalls,
  copilotChats,
  copilotRuns,
  credential,
  credentialGroup,
  resourcePolicy,
  subscription,
  user,
} from '@sim/db/schema'
import { Logger } from '@sim/logger'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { generateId } from '@sim/utils/id'
import { toArray, toRecord } from '@sim/utils/object'
import { eq, inArray, sql } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { listOrganizationAssistantActions } from '@/lib/assistant-actions/application/review'
import {
  readOrganizationToolPermissions,
  updateOrganizationToolPermissions,
} from '@/lib/assistant-actions/application/tool-permissions'
import { loadAssistantIntegrationTools } from '@/lib/assistant-actions/catalog'
import {
  change,
  chatId,
  claim,
  credentialId,
  decide,
  groupId,
  jiraCredentialId,
  organizationId,
  otherCredentialId,
  otherOrganizationId,
  ownerId,
  prepare,
  principal,
  read,
  registerToolPermissionsFixture,
  review,
  runId,
  streamId,
} from '@/lib/assistant-actions/tool-permissions.test-helpers'
import { env } from '@/lib/core/config/env'
import * as envFlags from '@/lib/core/config/env-flags'
import { forgetKnowledgeAccessAvailability } from '@/lib/knowledge/access/availability'
import { loadCopilotSearchIntegrations } from '@/lib/mothership/application/load-search-integrations'
import { claimAssistantToolExecution } from '@/lib/mothership/async-runs/repository'
import { buildIntegrationToolSchemas } from '@/lib/mothership/chat/payload'
import { authenticatedPerson } from '@/lib/permission-groups/governed-subject'

vi.hoisted(() => {
  Object.assign(process.env, {
    JIRA_CLIENT_ID: 'assistant-fixture-client',
    JIRA_CLIENT_SECRET: 'assistant-fixture-client-secret',
    GOOGLE_CLIENT_ID: 'assistant-google-fixture-client',
    GOOGLE_CLIENT_SECRET: 'assistant-google-fixture-secret',
    SALESFORCE_CLIENT_ID: 'assistant-salesforce-fixture-client',
    SALESFORCE_CLIENT_SECRET: 'assistant-salesforce-fixture-secret',
  })
})

registerToolPermissionsFixture()

describe('Assistant discovery for legacy account setup', () => {
  it('returns an empty personal-accounts catalog before any account setup', async () => {
    expect(
      await buildIntegrationToolSchemas(authenticatedPerson(ownerId), {
        schemaSurface: 'copilot',
        organizationId,
        personalAccountsOnly: true,
      })
    ).toEqual([])
  })
})

describe('Assistant account and tool discovery', () => {
  it('evaluates admin-gated tools using the current transaction', async () => {
    const originalConfig = {
      APPCONFIG_APPLICATION: env.APPCONFIG_APPLICATION,
      APPCONFIG_ENVIRONMENT: env.APPCONFIG_ENVIRONMENT,
      AWS_REGION: env.AWS_REGION,
    }
    Object.assign(env, {
      APPCONFIG_APPLICATION: generateId(),
      APPCONFIG_ENVIRONMENT: 'assistant-integration',
      AWS_REGION: 'us-east-1',
    })
    const appConfigEnabled = vi.spyOn(envFlags, 'isAppConfigEnabled', 'get').mockReturnValue(true)
    const transport = vi
      .spyOn(AppConfigDataClient.prototype, 'send')
      .mockImplementation(async (command) =>
        command instanceof StartConfigurationSessionCommand
          ? { $metadata: {}, InitialConfigurationToken: 'assistant-fixture' }
          : {
              $metadata: {},
              Configuration: new TextEncoder().encode(
                JSON.stringify({ gmail_v2: { adminEnabled: true } })
              ),
              NextPollConfigurationToken: 'assistant-fixture-next',
            }
      )
    try {
      const [fixtureUser] = await db
        .select({ role: user.role })
        .from(user)
        .where(eq(user.id, ownerId))
      if (!fixtureUser) throw new Error('Assistant fixture user is missing')
      const viewer = authenticatedPerson(ownerId)
      const before = await loadAssistantIntegrationTools(organizationId, viewer)
      expect(before.tools.some(({ toolId }) => toolId === 'gmail_list_labels_v2')).toBe(false)

      await db.transaction(async (tx) => {
        await tx.update(user).set({ role: 'admin' }).where(eq(user.id, ownerId))
        const during = await loadAssistantIntegrationTools(organizationId, viewer, tx)
        expect(during.tools.some(({ toolId }) => toolId === 'gmail_list_labels_v2')).toBe(true)
        await tx.update(user).set({ role: fixtureUser.role }).where(eq(user.id, ownerId))
      })

      const after = await loadAssistantIntegrationTools(organizationId, viewer)
      expect(after.tools.some(({ toolId }) => toolId === 'gmail_list_labels_v2')).toBe(false)
    } finally {
      transport.mockRestore()
      appConfigEnabled.mockRestore()
      Object.assign(env, originalConfig)
    }
  })

  it('keeps reconnectable accounts but withdraws disabled group accounts from the action inventory', async () => {
    const policyId = generateId()
    await db.insert(resourcePolicy).values({
      id: policyId,
      organizationId,
      resourceType: 'credential_group',
      resourceId: groupId,
      document: {
        version: 2,
        resource: { type: 'credential_group', id: groupId },
        statements: [],
      },
    })
    const inventory = async () =>
      toRecord(
        JSON.parse(
          await loadCopilotSearchIntegrations({
            userIsActing: true,
            organizationId,
            userId: ownerId,
            chatId,
            messageId: generateId(),
          })
        )
      )
    try {
      expect((await inventory()).actionAccounts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ credentialId: jiraCredentialId, status: 'connected' }),
        ])
      )
      await db
        .update(credential)
        .set({ managedOauthStatus: 'needs_reauth' })
        .where(eq(credential.id, jiraCredentialId))
      expect((await inventory()).actionAccounts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ credentialId: jiraCredentialId, status: 'reconnect_needed' }),
        ])
      )

      await db
        .update(credentialGroup)
        .set({ status: 'disabled' })
        .where(eq(credentialGroup.id, groupId))
      const disabled = await inventory()
      expect(disabled.actionAccounts).toEqual([])
      expect(toArray(disabled.connections).map(toRecord)).toContainEqual(
        expect.objectContaining({
          providerId: 'jira',
          connectionStatus: 'unavailable',
          action: null,
          accounts: expect.arrayContaining([
            expect.objectContaining({
              credentialId: jiraCredentialId,
              status: 'reconnect_needed',
              action: null,
            }),
          ]),
        })
      )
    } finally {
      await db
        .update(credentialGroup)
        .set({ status: 'active' })
        .where(eq(credentialGroup.id, groupId))
      await db
        .update(credential)
        .set({ managedOauthStatus: 'active' })
        .where(eq(credential.id, jiraCredentialId))
      await db.delete(resourcePolicy).where(eq(resourcePolicy.id, policyId))
    }
  })
})

describe('organization Assistant tool permissions', () => {
  it.each(['list', 'decide', 'prepare', 'claim', 'owner_claim'] as const)(
    'rejects an orphaned earlier turn at the %s boundary',
    async (boundary) => {
      await change(0, 'ask')
      const call = await prepare()
      const proposal = (await review()).actions[0]
      if (!proposal) throw new Error('Pending action not available for review')
      if (boundary === 'claim' || boundary === 'owner_claim')
        await decide(call.toolCallId, proposal.proposalVersion, 'allow')
      const successorId = generateId()
      const successorStream = generateId()
      await db.transaction(async (tx) => {
        await tx
          .update(copilotChats)
          .set({ conversationId: successorStream })
          .where(eq(copilotChats.id, chatId))
        await tx.insert(copilotRuns).values({
          id: successorId,
          chatId,
          userId: ownerId,
          organizationId,
          executionId: generateId(),
          streamId: successorStream,
          status: 'complete',
          toolExecutionVersion: 3,
        })
      })
      try {
        if (boundary === 'list') {
          expect(
            await listOrganizationAssistantActions.execute({
              principal,
              input: { organizationId, chatId },
            })
          ).toEqual({
            runId: null,
            streamId: null,
            actions: [],
            nextCursor: null,
          })
        } else if (boundary === 'decide') {
          await expect(decide(call.toolCallId, proposal.proposalVersion, 'allow')).rejects.toThrow(
            'no longer accepting actions'
          )
        } else if (boundary === 'prepare') {
          await expect(prepare()).rejects.toThrow('no longer accepting actions')
        } else if (boundary === 'claim') {
          await expect(claim(call)).rejects.toThrow('no longer accepting actions')
        } else {
          expect(
            await db.transaction((tx) =>
              claimAssistantToolExecution({ ...call, userId: ownerId }, tx)
            )
          ).toEqual({ outcome: 'closed' })
        }
        const [record] = await db
          .select({ started: copilotAsyncToolCalls.executionStartedAt })
          .from(copilotAsyncToolCalls)
          .where(eq(copilotAsyncToolCalls.toolCallId, call.toolCallId))
        expect(record?.started).toBeNull()
      } finally {
        await db.delete(copilotRuns).where(eq(copilotRuns.id, successorId))
      }
    }
  )

  it('reads a run that closes during the review read as nothing to review', async () => {
    await change(0, 'ask')
    await prepare()
    const held = createDeferred<number>()
    const release = createDeferred<void>()
    const closing = db.transaction(async (tx) => {
      const [blocker] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
      if (!blocker) throw new Error('Missing closing transaction')
      await tx.update(copilotChats).set({ conversationId: null }).where(eq(copilotChats.id, chatId))
      await tx
        .update(copilotRuns)
        .set({ status: 'complete', toolAdmissionClosedAt: new Date() })
        .where(eq(copilotRuns.id, runId))
      held.resolve(blocker.pid)
      await release.promise
    })
    void closing.catch((error: unknown) => held.reject(error))
    try {
      const blockerPid = await held.promise
      const reading = review()
      void reading.catch(() => undefined)
      await vi.waitFor(
        async () => {
          const [waiting] = await db.execute<{ pid: number }>(sql`
            SELECT pid FROM pg_stat_activity
            WHERE datname = current_database()
              AND ${blockerPid}::int = ANY(pg_blocking_pids(pid))
          `)
          expect(waiting).toBeDefined()
        },
        { timeout: 10_000, interval: 25 }
      )
      release.resolve()
      await closing
      expect(await reading).toEqual({
        runId: null,
        streamId: null,
        actions: [],
        nextCursor: null,
      })
    } finally {
      release.resolve()
      await Promise.allSettled([closing])
      await db
        .update(copilotChats)
        .set({ conversationId: streamId })
        .where(eq(copilotChats.id, chatId))
    }
  })

  it('pages eligible proposals past expired rows and keeps canonical turn metadata', async () => {
    await change(0, 'ask')
    const expired = []
    for (let index = 0; index < 33; index++) expired.push(await prepare())
    await db
      .update(copilotAsyncToolCalls)
      .set({ executionDeadlineAt: new Date(Date.now() + 30_000) })
      .where(
        inArray(
          copilotAsyncToolCalls.toolCallId,
          expired.map((call) => call.toolCallId)
        )
      )
    const eligible = await prepare()
    const result = await listOrganizationAssistantActions.execute({
      principal,
      input: { organizationId, chatId },
    })
    expect(result).toMatchObject({ runId, streamId, nextCursor: null })
    expect(result.actions.map((action) => action.toolCallId)).toEqual([eligible.toolCallId])
    const [expiredProposal] = expired
    if (!expiredProposal) throw new Error('Missing expired proposal')
    const [record] = await db
      .select()
      .from(copilotAsyncToolCalls)
      .where(eq(copilotAsyncToolCalls.toolCallId, expiredProposal.toolCallId))
    expect(record?.executionStartedAt).toBeNull()
  })

  it('keeps a revoked account identifiable and cancellable without offering active access', async () => {
    await change(0, 'ask')
    const call = await prepare()
    await db
      .update(credential)
      .set({ managedOauthStatus: 'revoked' })
      .where(eq(credential.id, credentialId))
    const action = (await review()).actions[0]
    expect(action?.account).toMatchObject({ credentialId, active: false })
    if (!action) throw new Error('Pending action not available for cancellation')
    await expect(decide(call.toolCallId, action.proposalVersion, 'allow')).rejects.toThrow(
      'active connected account'
    )
    expect(await decide(call.toolCallId, action.proposalVersion, 'skip')).toMatchObject({
      decision: 'skip',
      applied: true,
    })
  })

  it('reads safe defaults without persisting a grant', async () => {
    const result = await read()
    expect(result).toMatchObject({ revision: 0, readPolicy: 'allow', writePolicy: 'ask' })
    expect(result.tools.find((tool) => tool.toolId === 'gmail_list_labels_v2')?.policy).toBe(
      'allow'
    )
    expect(
      await db
        .select()
        .from(assistantToolPermission)
        .where(eq(assistantToolPermission.credentialId, credentialId))
    ).toEqual([])
  })

  it.each([
    { organizationId: otherOrganizationId, credentialId },
    { organizationId, credentialId: otherCredentialId },
  ])('conceals an account outside the current own organization grant: %j', async (scope) => {
    await expect(
      readOrganizationToolPermissions.execute({ principal, input: scope })
    ).rejects.toThrow()
    await expect(
      updateOrganizationToolPermissions.execute({
        principal,
        input: {
          ...scope,
          revision: 0,
          change: { kind: 'group', effect: 'read', policy: 'allow' },
        },
      })
    ).rejects.toThrow()
    expect(
      await db
        .select()
        .from(assistantToolPermission)
        .where(eq(assistantToolPermission.userId, ownerId))
    ).toEqual([])
  })

  it('saves permissions, then allows and claims an action on an Enterprise plan without a second pool connection', async () => {
    const subscriptionId = generateId()
    await db.insert(subscription).values({
      id: subscriptionId,
      plan: 'enterprise',
      referenceId: organizationId,
      status: 'active',
      seats: 10,
      metadata: { plan: 'enterprise', referenceId: organizationId, seats: 10, monthlyPrice: 100 },
      periodStart: new Date(),
      periodEnd: new Date(Date.now() + 86_400_000),
    })
    const tripwireMode = process.env.DB_TX_TRIPWIRE
    /** Production logs a nested pool checkout instead of throwing it, so a swallowed read still shows. */
    vi.stubEnv('DB_TX_TRIPWIRE', 'warn')
    const hosted = vi.spyOn(envFlags, 'isHosted', 'get').mockReturnValue(true)
    const billing = vi.spyOn(envFlags, 'isBillingEnabled', 'get').mockReturnValue(true)
    const errors = vi.spyOn(Logger.prototype, 'error')
    try {
      /** A warm availability cache would skip the read, so each transaction starts cold. */
      forgetKnowledgeAccessAvailability()
      await change(0, 'ask')
      const call = await prepare()
      const proposal = (await review()).actions[0]
      if (!proposal) throw new Error('Pending action not available for review')
      forgetKnowledgeAccessAvailability()
      expect(await decide(call.toolCallId, proposal.proposalVersion, 'allow')).toMatchObject({
        decision: 'allow',
        applied: true,
      })
      forgetKnowledgeAccessAvailability()
      await claim(call)
      expect(
        errors.mock.calls.filter(([message]) => message.startsWith('Query on the global'))
      ).toEqual([])
    } finally {
      errors.mockRestore()
      billing.mockRestore()
      hosted.mockRestore()
      vi.stubEnv('DB_TX_TRIPWIRE', tripwireMode)
      forgetKnowledgeAccessAvailability()
      await db.delete(subscription).where(eq(subscription.id, subscriptionId))
    }
  })
})
