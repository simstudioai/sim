import { db } from '@sim/db'
import { copilotAsyncToolCalls, credential } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { updateOrganizationToolPermissions } from '@/lib/assistant-actions/application/tool-permissions'
import {
  assistantExecutionContext,
  change,
  chatId,
  credentialId,
  decide,
  deliver,
  jiraCredentialId,
  organizationId,
  prepare,
  principal,
  registerToolPermissionsFixture,
  review,
  runId,
} from '@/lib/assistant-actions/tool-permissions.test-helpers'
import { credentialGroupScopePolicyVersion } from '@/lib/credential-groups/provider-adapter'
import { getCredentialGroupProviderAdapter } from '@/lib/credential-groups/provider-registry'
import { createStreamingContext } from '@/lib/mothership/request/context/request-context'
import { createEvent } from '@/lib/mothership/request/session/event'
import type { StreamEvent } from '@/lib/mothership/request/types'
import { runStreamLoop } from '@/lib/mothership/request/worker/stream'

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

describe('Assistant action delivery through the durable executor', () => {
  it.each([
    'allow',
    'skip',
    'block',
    'provider_error',
    'assignment_error',
    'assignment_transport_error',
    'legacy_grant',
    'different_app',
  ] as const)('delivers only the approved action, once, when the result is %s', async (outcome) => {
    const requests: Array<{ url: string; body: unknown; authorization: string | null }> = []
    const originalFetch = globalThis.fetch
    const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = new Request(input, init)
      if (new URL(request.url).hostname !== 'api.atlassian.com') return originalFetch(input, init)
      if (request.url.endsWith('/oauth/token/accessible-resources'))
        return Response.json([
          { id: '11111111-1111-4111-8111-111111111111', url: 'https://fixture.atlassian.net' },
        ])
      requests.push({
        url: request.url,
        body: await request.json(),
        authorization: request.headers.get('authorization'),
      })
      if (request.url.endsWith('/assignee') && outcome === 'assignment_transport_error')
        throw new TypeError('Fixture connection closed after assignment request')
      if (request.url.endsWith('/assignee') && outcome === 'assignment_error')
        return Response.json({ errorMessages: ['Assignment denied'] }, { status: 403 })
      return outcome === 'provider_error'
        ? Response.json({ errorMessages: ['Fixture unavailable'] }, { status: 503 })
        : Response.json({ id: '10001', key: 'SIM-1', self: request.url }, { status: 201 })
    })
    try {
      if (outcome === 'legacy_grant') {
        const policy = await getCredentialGroupProviderAdapter('jira').getPolicy(undefined, {})
        const scopes = policy.requiredScopes.filter(
          (scope) => scope !== 'write:sprint:jira-software'
        )
        await db
          .update(credential)
          .set({
            grantedScopes: scopes,
            managedOauthScopeVersion: credentialGroupScopePolicyVersion(scopes),
          })
          .where(eq(credential.id, jiraCredentialId))
      }
      const call = await prepare('jira_write', {
        credential: jiraCredentialId,
        domain: 'fixture.atlassian.net',
        projectId: 'SIM',
        issueType: 'Task',
        summary: 'Original proposal',
        assignee: 'fixture-assignee',
      })
      const proposal = (await review()).actions.find(
        (action) => action.toolCallId === call.toolCallId
      )
      if (!proposal) throw new Error('Expected a pending action review')
      await decide(
        call.toolCallId,
        proposal.proposalVersion,
        outcome === 'skip' ? 'skip' : 'allow',
        outcome === 'skip' ? undefined : { summary: 'Reviewed summary' }
      )
      if (outcome === 'block')
        await updateOrganizationToolPermissions.execute({
          principal,
          input: {
            organizationId,
            credentialId: jiraCredentialId,
            revision: 0,
            change: { kind: 'tool', toolId: 'jira_write', policy: 'block' },
          },
        })
      if (outcome === 'different_app')
        await db
          .update(credential)
          .set({ authorizationAppId: 'jira:other-client' })
          .where(eq(credential.id, jiraCredentialId))
      const execute = () => deliver(call)
      const result = await execute()
      expect(result.status, JSON.stringify(result)).toBe(
        outcome === 'allow' || outcome === 'legacy_grant' || outcome.startsWith('assignment_')
          ? 'success'
          : outcome === 'skip'
            ? 'cancelled'
            : 'error'
      )
      const delivered =
        outcome === 'allow' ||
        outcome === 'legacy_grant' ||
        outcome === 'provider_error' ||
        outcome.startsWith('assignment_')
      const requestCount =
        outcome === 'allow' || outcome === 'legacy_grant' || outcome.startsWith('assignment_')
          ? 2
          : delivered
            ? 1
            : 0
      expect(requests).toHaveLength(requestCount)
      if (outcome === 'block') {
        expect(result).toMatchObject({
          message: 'This tool is blocked in your account permissions.',
          data: { notStarted: true },
        })
        expect(result.data).not.toHaveProperty('outcomeUnknown')
        expect(result.data).not.toHaveProperty('doNotRetry')
        const [receipt] = await db
          .select()
          .from(copilotAsyncToolCalls)
          .where(eq(copilotAsyncToolCalls.toolCallId, call.toolCallId))
        expect(receipt?.executionStartedAt).toBeNull()
        expect(await execute()).toEqual(result)
      }
      if (delivered)
        expect(requests[0]).toMatchObject({
          url: 'https://api.atlassian.com/ex/jira/11111111-1111-4111-8111-111111111111/rest/api/3/issue',
          authorization: 'Bearer assistant-fixture-token',
          body: {
            fields: {
              project: { key: 'SIM' },
              summary: 'Reviewed summary',
              issuetype: { name: 'Task' },
            },
          },
        })
      if (outcome.startsWith('assignment_')) {
        expect(JSON.stringify(result)).toContain('SIM-1')
        expect(JSON.stringify(result)).toContain('Do not recreate the issue.')
      }
      if (requestCount === 2)
        expect(requests[1]).toMatchObject({ body: { accountId: 'fixture-assignee' } })
      if (outcome === 'allow') {
        await updateOrganizationToolPermissions.execute({
          principal,
          input: {
            organizationId,
            credentialId: jiraCredentialId,
            revision: 0,
            change: { kind: 'tool', toolId: 'jira_write', policy: 'block' },
          },
        })
        const events: StreamEvent[] = []
        expect(
          await deliver(call, {
            onEvent: (event) => {
              events.push(event)
            },
          })
        ).toMatchObject({ status: 'success' })
        expect(events).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              type: 'tool',
              payload: expect.objectContaining({
                phase: 'result',
                status: 'success',
                success: true,
              }),
            }),
          ])
        )
        const resultEvent = events.find(
          (event) =>
            event.type === 'tool' && 'phase' in event.payload && event.payload.phase === 'result'
        )
        expect(resultEvent?.payload).not.toHaveProperty('error')
      }
      await execute()
      expect(requests).toHaveLength(requestCount)
    } finally {
      provider.mockRestore()
    }
  })
})

describe('Assistant streamed refusals', () => {
  it('reports a blocked call once and continues the stream across retransmission', async () => {
    await change(0, 'block')
    const streamId = generateId()
    const toolCallId = generateId()
    const frame = { streamId, chatId, requestId: generateId() }
    const events = [
      createEvent({
        ...frame,
        seq: 1,
        cursor: '1',
        type: 'tool',
        payload: {
          toolCallId,
          toolName: 'gmail_list_labels_v2',
          arguments: { credential: credentialId },
          executor: 'sim',
          mode: 'async',
          phase: 'call',
        },
      }),
      createEvent({
        ...frame,
        seq: 2,
        cursor: '2',
        type: 'text',
        payload: { channel: 'assistant', text: 'The action was refused.', textOffset: 0 },
      }),
      createEvent({
        ...frame,
        seq: 3,
        cursor: '3',
        type: 'complete',
        payload: { status: 'complete', textLength: 23 },
      }),
    ]
    const workerUrl = 'https://assistant-stream.example.test/stream'
    const providerRequests: string[] = []
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new Request(input).url
      if (url !== workerUrl) {
        providerRequests.push(url)
        throw new Error('Unexpected request')
      }
      return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    })
    try {
      for (let delivery = 0; delivery < 2; delivery++) {
        const context = createStreamingContext({ runId, chatId, requestId: frame.requestId })
        const forwarded: StreamEvent[] = []
        await runStreamLoop(workerUrl, {}, context, assistantExecutionContext(), {
          flushAfterEvent: false,
          onEvent: (event) => {
            forwarded.push(event)
          },
        })
        await Promise.all(context.pendingToolPromises.values())
        expect(context.accumulatedContent).toBe('The action was refused.')
        expect(forwarded).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              type: 'tool',
              payload: expect.objectContaining({
                phase: 'result',
                status: 'error',
              }),
            }),
          ])
        )
      }
      const receipts = await db
        .select()
        .from(copilotAsyncToolCalls)
        .where(eq(copilotAsyncToolCalls.runId, runId))
      expect(receipts).toHaveLength(1)
      expect(receipts[0]).toMatchObject({
        status: 'failed',
        executionStartedAt: null,
        error: 'This tool is blocked in your account permissions.',
      })
      expect(providerRequests).toEqual([])
    } finally {
      transport.mockRestore()
    }
  })
})

describe('Assistant argument refusals', () => {
  it.each([
    { args: {}, message: 'Select one of your connected accounts for this integration.' },
    {
      args: { credential: credentialId, accessToken: 'untrusted-token' },
      message: 'Assistant cannot supply authentication or unsupported parameters.',
    },
  ])('persists a never-started refusal for $args', async ({ args, message }) => {
    const call = {
      organizationId,
      runId,
      toolCallId: generateId(),
      toolId: 'gmail_list_labels_v2',
      args,
      ownerToken: generateId(),
    }
    const provider = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('Unexpected provider request'))
    try {
      const result = await deliver(call)
      expect(result.status).toBe('error')
      expect(result.message).toContain(message)
      expect(result.data).toMatchObject({ notStarted: true })
      expect(result.data).not.toHaveProperty('outcomeUnknown')
      const [receipt] = await db
        .select()
        .from(copilotAsyncToolCalls)
        .where(eq(copilotAsyncToolCalls.toolCallId, call.toolCallId))
      expect(receipt).toMatchObject({ status: 'failed', executionStartedAt: null })
      expect(await deliver(call)).toEqual(result)
      expect(provider).not.toHaveBeenCalled()
    } finally {
      provider.mockRestore()
    }
  })
})
