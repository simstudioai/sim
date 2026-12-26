import { db } from '@sim/db'
import { credential, organization, organizationSearchIntegration } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import {
  requireAssistantActionExecution,
  withAssistantActionExecution,
} from '@/lib/assistant-actions/execution-scope'
import {
  calendarCredentialId,
  chatId,
  decide,
  deliver,
  docsCredentialId,
  driveCredentialId,
  jiraCredentialId,
  organizationId,
  ownerId,
  prepare,
  registerToolPermissionsFixture,
  review,
  salesforceCredentialId,
  sheetsCredentialId,
} from '@/lib/assistant-actions/tool-permissions.test-helpers'
import * as providerTransport from '@/lib/core/security/input-validation.server'
import { credentialGroupScopePolicyVersion } from '@/lib/credential-groups/provider-adapter'
import { getCredentialGroupProviderAdapter } from '@/lib/credential-groups/provider-registry'
import {
  decryptManagedOAuthTokenSet,
  rejectManagedOAuthToken,
} from '@/lib/credentials/managed-oauth'
import { defaultLiveSearchPolicy } from '@/lib/knowledge/live/policy-schema'
import { executeTool } from '@/tools'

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

/**
 * Records every Google API request, over the pinned transport or the egress `fetch`, and answers
 * each with `payload`. Other pinned requests are refused; other `fetch` calls pass through.
 */
function interceptGoogle(payload: Record<string, unknown>) {
  const requests: Request[] = []
  const answer = (request: Request) => {
    requests.push(request.clone())
    return Response.json(payload)
  }
  const isGoogle = (url: string) => new URL(url).hostname.endsWith('googleapis.com')
  const pinned = vi
    .spyOn(providerTransport, 'secureFetchWithPinnedIP')
    .mockImplementation(async (url, _ip, options) => {
      if (!isGoogle(url)) throw new Error('Unexpected provider request')
      const response = answer(
        new Request(url, {
          method: options.method,
          headers: options.headers,
          body:
            options.body === undefined || typeof options.body === 'string'
              ? options.body
              : new Uint8Array(options.body),
        })
      )
      return {
        status: 200,
        statusText: 'OK',
        ok: true,
        url,
        headers: new providerTransport.SecureFetchHeaders({
          'content-type': 'application/json',
        }),
        body: response.body,
        text: () => response.text(),
        json: () => response.json(),
        arrayBuffer: () => response.arrayBuffer(),
      }
    })
  const passThrough = globalThis.fetch
  const direct = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = new Request(input, init)
    return isGoogle(request.url) ? answer(request) : passThrough(input, init)
  })
  return {
    requests,
    restore: () => {
      pinned.mockRestore()
      direct.mockRestore()
    },
  }
}

describe('Assistant Google Docs delivery', () => {
  it.each([false, true])(
    'creates the reviewed content in one write (markdown=%s)',
    async (markdown) => {
      const { requests, restore } = interceptGoogle({
        id: 'fixture-document',
        name: 'Reviewed title',
      })
      try {
        const call = await prepare('google_docs_create', {
          credential: docsCredentialId,
          title: 'Original title',
          content: 'Original content',
          folderSelector: 'fixture-folder',
          markdown,
        })
        const proposal = (await review()).actions.find(
          (action) => action.toolCallId === call.toolCallId
        )
        if (!proposal) throw new Error('Expected a pending document review')
        await decide(call.toolCallId, proposal.proposalVersion, 'allow', {
          title: 'Reviewed title',
          content: '# Reviewed content\nKeep the complete text.',
        })
        const result = await deliver(call)
        expect(result.status, JSON.stringify(result)).toBe('success')
        expect(requests).toHaveLength(1)
        const request = requests[0]
        expect(request.url).toContain('/upload/drive/v3/files?uploadType=multipart')
        expect(request.headers.get('authorization')).toBe('Bearer assistant-fixture-token')
        const body = await request.text()
        expect(body).toContain('"name":"Reviewed title"')
        expect(body).toContain('"parents":["fixture-folder"]')
        expect(body).toContain(
          markdown ? 'Content-Type: text/markdown' : 'Content-Type: text/plain'
        )
        expect(body).toContain('# Reviewed content\nKeep the complete text.')
        expect(body).not.toContain('Original content')
        await deliver(call)
        expect(requests).toHaveLength(1)
      } finally {
        restore()
      }
    }
  )
})

/** One reviewed Google Workspace write and the provider requests it must send, in order. */
interface WorkspaceWrite {
  toolId: string
  credential: string
  args: Record<string, unknown>
  edits?: Record<string, string>
  payload: Record<string, unknown>
  writes: {
    method: string
    path: string
    query?: Record<string, string>
    body?: Record<string, unknown>
    contains?: string[]
  }[]
}

describe('Assistant Google Workspace delivery', () => {
  const event = {
    id: 'fixture-event',
    status: 'confirmed',
    attendees: [
      { email: 'owner@example.test', self: true, responseStatus: 'accepted', comment: 'On my way' },
    ],
  }
  const file = { id: 'fixture-file', name: 'Reviewed name', mimeType: 'text/plain' }
  const sheet = {
    spreadsheetId: 'fixture-sheet',
    properties: { title: 'Reviewed title' },
    replies: [{ addSheet: { properties: { sheetId: 7, title: 'Summary' } } }],
  }
  const grid = [
    ['Name', 'Score'],
    ['Ada', 3],
  ]
  it.each<WorkspaceWrite>([
    {
      toolId: 'google_sheets_create_spreadsheet_v2',
      credential: sheetsCredentialId,
      args: { title: 'Original title', sheetTitles: ['Data', 'Summary'] },
      edits: { title: 'Reviewed title' },
      payload: sheet,
      writes: [
        {
          method: 'POST',
          path: '/v4/spreadsheets',
          body: {
            properties: { title: 'Reviewed title' },
            sheets: [
              { properties: { title: 'Data', index: 0 } },
              { properties: { title: 'Summary', index: 1 } },
            ],
          },
        },
      ],
    },
    {
      toolId: 'google_sheets_append_v2',
      credential: sheetsCredentialId,
      args: { spreadsheetId: 'fixture-sheet', sheetName: 'Data', values: grid },
      payload: sheet,
      writes: [
        {
          method: 'POST',
          path: '/v4/spreadsheets/fixture-sheet/values/Data:append',
          body: { values: grid },
        },
      ],
    },
    {
      toolId: 'google_sheets_add_sheet_v2',
      credential: sheetsCredentialId,
      args: { spreadsheetId: 'fixture-sheet', title: 'Original tab' },
      edits: { title: 'Summary' },
      payload: sheet,
      writes: [
        {
          method: 'POST',
          path: '/v4/spreadsheets/fixture-sheet:batchUpdate',
          body: { requests: [{ addSheet: { properties: { title: 'Summary' } } }] },
        },
      ],
    },
    {
      toolId: 'google_sheets_format_cells_v2',
      credential: sheetsCredentialId,
      args: { spreadsheetId: 'fixture-sheet', sheetId: 0, range: 'A1:B1', bold: true },
      payload: sheet,
      writes: [
        {
          method: 'POST',
          path: '/v4/spreadsheets/fixture-sheet:batchUpdate',
          body: {
            requests: [
              { repeatCell: { cell: { userEnteredFormat: { textFormat: { bold: true } } } } },
            ],
          },
        },
      ],
    },
    {
      toolId: 'google_calendar_create_v2',
      credential: calendarCredentialId,
      args: {
        summary: 'Original title',
        startDateTime: '2027-01-05T10:00:00-08:00',
        endDateTime: '2027-01-05T10:30:00-08:00',
        attendees: ['guest@example.test'],
        sendUpdates: 'all',
      },
      edits: { summary: 'Reviewed title' },
      payload: event,
      writes: [
        {
          method: 'POST',
          path: '/calendar/v3/calendars/primary/events',
          query: { sendUpdates: 'all' },
          body: { summary: 'Reviewed title' },
        },
      ],
    },
    {
      toolId: 'google_calendar_quick_add_v2',
      credential: calendarCredentialId,
      args: { text: 'Original text', sendUpdates: 'all' },
      edits: { text: 'Design review tomorrow at 3pm' },
      payload: event,
      writes: [
        {
          method: 'POST',
          path: '/calendar/v3/calendars/primary/events/quickAdd',
          query: { text: 'Design review tomorrow at 3pm', sendUpdates: 'all' },
        },
      ],
    },
    {
      toolId: 'google_calendar_update_v2',
      credential: calendarCredentialId,
      args: { eventId: 'fixture-event', summary: 'Original title', sendUpdates: 'all' },
      edits: { summary: 'Moved title' },
      payload: event,
      writes: [
        {
          method: 'PATCH',
          path: '/calendar/v3/calendars/primary/events/fixture-event',
          query: { sendUpdates: 'all' },
          body: { summary: 'Moved title' },
        },
      ],
    },
    {
      toolId: 'google_calendar_respond_v2',
      credential: calendarCredentialId,
      args: { eventId: 'fixture-event', responseStatus: 'accepted', comment: 'Original note' },
      edits: { comment: 'On my way' },
      payload: event,
      writes: [
        {
          method: 'PATCH',
          path: '/calendar/v3/calendars/primary/events/fixture-event',
          body: {
            attendees: [
              { email: 'owner@example.test', responseStatus: 'accepted', comment: 'On my way' },
            ],
          },
        },
      ],
    },
    {
      toolId: 'google_drive_create_folder',
      credential: driveCredentialId,
      args: { fileName: 'Original name', folderSelector: 'fixture-parent' },
      edits: { fileName: 'Reviewed name' },
      payload: file,
      writes: [
        {
          method: 'POST',
          path: '/drive/v3/files',
          body: {
            name: 'Reviewed name',
            mimeType: 'application/vnd.google-apps.folder',
            parents: ['fixture-parent'],
          },
        },
      ],
    },
    {
      toolId: 'google_drive_upload',
      credential: driveCredentialId,
      args: {
        fileName: 'Original name',
        content: 'Name,Score\nAda,3',
        folderSelector: 'fixture-parent',
      },
      edits: { fileName: 'Reviewed name' },
      payload: file,
      writes: [
        {
          method: 'POST',
          path: '/drive/v3/files',
          body: { name: 'Reviewed name', parents: ['fixture-parent'] },
        },
        {
          method: 'PATCH',
          path: '/upload/drive/v3/files/fixture-file',
          query: { uploadType: 'media' },
          contains: ['Name,Score\nAda,3'],
        },
      ],
    },
  ])('$toolId sends the reviewed writes with the owner account token', async (row) => {
    const { requests, restore } = interceptGoogle(row.payload)
    try {
      const call = await prepare(row.toolId, { credential: row.credential, ...row.args })
      const proposal = (await review()).actions.find(
        (action) => action.toolCallId === call.toolCallId
      )
      if (!proposal) throw new Error('Expected a pending action review')
      await decide(call.toolCallId, proposal.proposalVersion, 'allow', row.edits)
      const result = await deliver(call)
      expect(result.status, JSON.stringify(result)).toBe('success')
      for (const request of requests)
        expect(request.headers.get('authorization')).toBe('Bearer assistant-fixture-token')
      const writes = requests.filter((request) => request.method !== 'GET')
      expect(writes.map((write) => [write.method, new URL(write.url).pathname])).toEqual(
        row.writes.map((write) => [write.method, write.path])
      )
      for (const [index, expected] of row.writes.entries()) {
        const write = writes[index]
        const url = new URL(write.url)
        for (const [name, value] of Object.entries(expected.query ?? {}))
          expect(url.searchParams.get(name)).toBe(value)
        const body = await write.text()
        if (expected.body) expect(JSON.parse(body)).toMatchObject(expected.body)
        for (const fragment of expected.contains ?? []) expect(body).toContain(fragment)
      }
    } finally {
      restore()
    }
  })
})

describe('Assistant writes cannot escape their admitted invocation', () => {
  it.each(['missing', 'workspace', 'unscoped', 'changed', 'consumed'] as const)(
    'refuses %s execution authority before reaching the provider',
    async (attempt) => {
      const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        throw new Error('The provider must not be contacted')
      })
      const args = {
        credential: jiraCredentialId,
        domain: 'fixture.atlassian.net',
        projectId: 'SIM',
        issueType: 'Task',
        summary: 'Admitted summary',
      }
      const toolCallId = generateId()
      const context = {
        userId: ownerId,
        workflowId: '',
        ...(attempt === 'workspace'
          ? { workspaceId: generateId() }
          : attempt === 'unscoped'
            ? {}
            : { organizationId }),
        chatId,
        toolCallId,
        requestMode: 'assistant' as const,
        copilotToolExecution: true,
      }
      const execute = () =>
        executeTool(
          'jira_write',
          attempt === 'changed' ? { ...args, summary: 'Unreviewed summary' } : args,
          { operationContext: context }
        )
      try {
        if (attempt === 'missing' || attempt === 'workspace' || attempt === 'unscoped') {
          expect(await execute()).toMatchObject({
            success: false,
            error: expect.stringContaining('approved, durable'),
          })
        } else {
          await withAssistantActionExecution(
            {
              userId: ownerId,
              organizationId,
              toolCallId,
              toolId: 'jira_write',
              args,
              binding: { credentialId: jiraCredentialId, effect: 'write', operationVersion: 1 },
              approved: true,
            },
            async () => {
              if (attempt === 'consumed') {
                // Consume only authority, then test the provider boundary's refusal to consume it twice.
                await requireAssistantActionExecution(context, 'jira_write', args)
              }
              expect(await execute()).toMatchObject({
                success: false,
                error: expect.stringContaining('does not match'),
              })
            }
          )
        }
        expect(provider).not.toHaveBeenCalled()
      } finally {
        provider.mockRestore()
      }
    }
  )
})

describe('Source restrictions follow native Google Docs accounts', () => {
  it.each(['disabled', 'restricted'] as const)(
    'refuses a reviewed write after Google Drive becomes %s',
    async (policy) => {
      const call = await prepare('google_docs_create', {
        credential: docsCredentialId,
        title: 'Scoped document',
        content: 'Private content',
      })
      const proposal = (await review()).actions.find(
        (action) => action.toolCallId === call.toolCallId
      )
      if (!proposal) throw new Error('Expected a pending document review')
      await decide(call.toolCallId, proposal.proposalVersion, 'allow')
      if (policy === 'disabled') {
        await db
          .update(organizationSearchIntegration)
          .set({ approved: false })
          .where(eq(organizationSearchIntegration.organizationId, organizationId))
      } else {
        await db
          .update(organization)
          .set({
            metadata: {
              liveSearchPolicies: {
                google_drive: {
                  ...defaultLiveSearchPolicy('google_drive'),
                  accessMode: 'service_account',
                  mode: 'selected',
                  included: ['allowed-folder'],
                },
              },
            },
          })
          .where(eq(organization.id, organizationId))
      }
      const provider = vi
        .spyOn(providerTransport, 'secureFetchWithPinnedIP')
        .mockImplementation(async () => {
          throw new Error('The provider must not be contacted')
        })
      try {
        const result = await deliver(call)
        expect(result.status).toBe('error')
        expect(result.message).toMatch(
          policy === 'disabled' ? /approve|disabled/i : /restricts content/i
        )
        expect(provider).not.toHaveBeenCalled()
      } finally {
        provider.mockRestore()
      }
    }
  )
})

describe('Assistant Jira sprint delivery', () => {
  it.each(['current', 'legacy', 'malformed_response', 'incomplete_response'] as const)(
    'creates a sprint only with its grant (%s)',
    async (grant) => {
      const requests: Array<{ url: string; body: unknown }> = []
      const originalFetch = globalThis.fetch
      const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const request = new Request(input, init)
        if (new URL(request.url).hostname !== 'api.atlassian.com') return originalFetch(input, init)
        if (request.url.endsWith('/oauth/token/accessible-resources'))
          return Response.json([
            { id: '11111111-1111-4111-8111-111111111111', url: 'https://fixture.atlassian.net' },
          ])
        requests.push({ url: request.url, body: await request.json() })
        if (grant === 'malformed_response') return new Response('Created', { status: 201 })
        if (grant === 'incomplete_response') return Response.json({ id: 37 }, { status: 201 })
        return Response.json(
          {
            id: 37,
            self: `${request.url}/37`,
            state: 'future',
            name: 'Launch sprint',
            originBoardId: 5,
            goal: 'Reviewed goal',
          },
          { status: 201 }
        )
      })
      try {
        const call = await prepare('jira_create_sprint', {
          credential: jiraCredentialId,
          domain: 'fixture.atlassian.net',
          originBoardId: 5,
          name: 'Launch sprint',
          goal: 'Original goal',
        })
        const proposal = (await review()).actions.find(
          (action) => action.toolCallId === call.toolCallId
        )
        if (!proposal) throw new Error('Expected a pending sprint review')
        await decide(call.toolCallId, proposal.proposalVersion, 'allow', { goal: 'Reviewed goal' })
        if (grant === 'legacy') {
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
          const result = await deliver(call)
          expect(result.status).toBe('error')
          expect(JSON.stringify(result)).toContain('required scopes')
          expect(requests).toHaveLength(0)
          const [account] = await db
            .select({ status: credential.managedOauthStatus })
            .from(credential)
            .where(eq(credential.id, jiraCredentialId))
          expect(account?.status).toBe('active')
          return
        }
        const result = await deliver(call)
        expect(result).toMatchObject({ status: 'success' })
        if (grant.endsWith('_response'))
          expect(JSON.stringify(result)).toContain('Do not recreate the sprint.')
        expect(requests).toEqual([
          {
            url: 'https://api.atlassian.com/ex/jira/11111111-1111-4111-8111-111111111111/rest/agile/1.0/sprint',
            body: { name: 'Launch sprint', originBoardId: 5, goal: 'Reviewed goal' },
          },
        ])
        await deliver(call)
        expect(requests).toHaveLength(1)
      } finally {
        provider.mockRestore()
      }
    }
  )
})

describe('Assistant Salesforce reviewed updates', () => {
  it('preserves a refreshed grant during rejection without resolving its API destination', async () => {
    const [saved] = await db
      .select({
        encryptedOauthTokenSet: credential.encryptedOauthTokenSet,
        accessTokenExpiresAt: credential.accessTokenExpiresAt,
        refreshTokenExpiresAt: credential.refreshTokenExpiresAt,
        lastRefreshedAt: credential.lastRefreshedAt,
        managedOauthStatus: credential.managedOauthStatus,
        updatedAt: credential.updatedAt,
      })
      .from(credential)
      .where(eq(credential.id, salesforceCredentialId))
    if (!saved?.encryptedOauthTokenSet) throw new Error('Expected a saved Salesforce grant')
    const policy = await getCredentialGroupProviderAdapter('salesforce').getPolicy(undefined, {})
    const requests: string[] = []
    const originalFetch = globalThis.fetch
    const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = new Request(input, init)
      const url = new URL(request.url)
      if (url.hostname !== 'login.salesforce.com') return originalFetch(input, init)
      requests.push(url.pathname)
      if (url.pathname === '/services/oauth2/token') {
        expect(request.method).toBe('POST')
        expect(new URLSearchParams(await request.text()).get('refresh_token')).toBe(
          'assistant-salesforce-refresh'
        )
        return Response.json({
          access_token: 'refreshed-salesforce-token',
          refresh_token: 'rotated-salesforce-refresh',
          expires_in: 3600,
          token_type: 'Bearer',
        })
      }
      return new Response(null, { status: 503 })
    })
    try {
      await expect(
        rejectManagedOAuthToken({
          organizationId,
          credentialId: salesforceCredentialId,
          expectedProviderId: 'salesforce',
          requiredScopes: policy.requiredScopes,
          rejectedAccessToken: 'assistant-salesforce-token',
        })
      ).resolves.toBe(false)
      expect(requests).toEqual(['/services/oauth2/token'])
      const [current] = await db
        .select()
        .from(credential)
        .where(eq(credential.id, salesforceCredentialId))
      if (!current?.encryptedOauthTokenSet) throw new Error('Expected the refreshed grant')
      expect(current.managedOauthStatus).toBe('active')
      expect(current.lastRefreshedAt).toBeInstanceOf(Date)
      expect(current.accessTokenExpiresAt?.getTime()).toBeGreaterThan(Date.now())
      expect(await decryptManagedOAuthTokenSet(current.encryptedOauthTokenSet)).toMatchObject({
        accessToken: 'refreshed-salesforce-token',
        refreshToken: 'rotated-salesforce-refresh',
      })
    } finally {
      provider.mockRestore()
      await db.update(credential).set(saved).where(eq(credential.id, salesforceCredentialId))
    }
  })

  it.each(['clear', 'blank_status', 'blank_priority'] as const)(
    'honors reviewed edits with a real-shaped managed grant: %s',
    async (scenario) => {
      const instanceUrl = 'https://assistant-fixture.my.salesforce.com'
      const taskId = '00T000000000001AAA'
      const requests: Array<{ url: string; body: unknown; authorization: string | null }> = []
      const identity = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const request = new Request(input, init)
        expect(request.url).toBe('https://login.salesforce.com/services/oauth2/userinfo')
        expect(request.headers.get('authorization')).toBe('Bearer assistant-salesforce-token')
        return Response.json({ urls: { rest: `${instanceUrl}/services/data/v{version}/` } })
      })
      const dns = vi
        .spyOn(providerTransport, 'validateUrlWithDNS')
        .mockImplementation(async (url) => {
          if (url !== `${instanceUrl}/services/data/v59.0/sobjects/Task/${taskId}`)
            throw new Error('Unexpected fixture destination')
          return {
            isValid: true,
            resolvedIP: '203.0.113.1',
            originalHostname: new URL(instanceUrl).hostname,
          }
        })
      const transport = vi
        .spyOn(providerTransport, 'secureFetchWithPinnedIP')
        .mockImplementation(async (url, _ip, options) => {
          const request = new Request(url, {
            method: options.method,
            headers: options.headers,
            body: typeof options.body === 'string' ? options.body : undefined,
          })
          requests.push({
            url: request.url,
            body: await request.json(),
            authorization: request.headers.get('authorization'),
          })
          const response = new Response(null, { status: 204 })
          return {
            ok: true,
            status: 204,
            statusText: 'No Content',
            headers: new providerTransport.SecureFetchHeaders({}),
            body: response.body,
            text: () => response.text(),
            json: () => response.json(),
            arrayBuffer: () => response.arrayBuffer(),
          }
        })
      try {
        const call = await prepare('salesforce_update_task', {
          credential: salesforceCredentialId,
          taskId,
          subject: 'Original subject',
          description: 'Original description',
          activityDate: '2026-10-30',
        })
        const proposal = (await review()).actions.find(
          (action) => action.toolCallId === call.toolCallId
        )
        if (!proposal) throw new Error('Expected task update review')
        await decide(
          call.toolCallId,
          proposal.proposalVersion,
          'allow',
          scenario === 'clear'
            ? { subject: '', description: '', activityDate: '' }
            : { [scenario === 'blank_status' ? 'status' : 'priority']: '' }
        )
        const result = await deliver(call)
        expect(result.status).toBe(scenario === 'clear' ? 'success' : 'error')
        if (scenario === 'clear')
          expect(requests).toEqual([
            {
              url: `${instanceUrl}/services/data/v59.0/sobjects/Task/${taskId}`,
              body: { Subject: null, Description: null, ActivityDate: null },
              authorization: 'Bearer assistant-salesforce-token',
            },
          ])
        else {
          expect(result.message).toContain('cannot be empty')
          expect(requests).toEqual([])
        }
        await deliver(call)
        expect(requests).toHaveLength(scenario === 'clear' ? 1 : 0)
      } finally {
        identity.mockRestore()
        dns.mockRestore()
        transport.mockRestore()
      }
    }
  )
})
