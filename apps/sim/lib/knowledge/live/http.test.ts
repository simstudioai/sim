import {
  inputValidationMock,
  inputValidationMockFns,
} from '@sim/testing/mocks/input-validation.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)

import { readAtlassian } from '@/lib/knowledge/live/atlassian'
import { readDrive } from '@/lib/knowledge/live/google'
import { createNativeClient, NativeSearchError } from '@/lib/knowledge/live/http'

describe('native search network boundary', () => {
  beforeEach(() => {
    inputValidationMockFns.mockSecureFetchWithValidation.mockResolvedValue(
      new Response('{}', { status: 200 })
    )
  })
  it('encodes query text and forbids credential-bearing redirects', async () => {
    const client = createNativeClient({
      origin: 'https://www.googleapis.com',
      accessToken: 'private',
      signal: new AbortController().signal,
    })
    await client.json('/drive/v3/files', { query: { q: "name contains 'a&b'" } })
    expect(inputValidationMockFns.mockSecureFetchWithValidation).toHaveBeenCalledWith(
      'https://www.googleapis.com/drive/v3/files?q=name+contains+%27a%26b%27',
      expect.objectContaining({
        maxRedirects: 0,
        maxResponseBytes: 4194304,
        timeout: 10000,
        headers: expect.objectContaining({ Authorization: 'Bearer private' }),
      })
    )
  })
  it('stops at its request budget, which defaults to one search', async () => {
    inputValidationMockFns.mockSecureFetchWithValidation.mockImplementation(
      async () => new Response('{}', { status: 200 })
    )
    const clientWith = (requestBudget?: number) =>
      createNativeClient({
        origin: 'https://api.github.com',
        accessToken: 'private',
        signal: new AbortController().signal,
        requestBudget,
      })
    const exhaust = async (client: ReturnType<typeof clientWith>, requests: number) => {
      for (let request = 0; request < requests; request++) await client.json('/user')
    }
    await exhaust(clientWith(), 30)
    const single = clientWith()
    await exhaust(single, 30)
    await expect(single.json('/user')).rejects.toThrow('Request budget reached')
    const shared = clientWith(60)
    await exhaust(shared, 60)
    await expect(shared.json('/user')).rejects.toThrow('Request budget reached')
  })
  it('does not send a token to an absolute or protocol-relative model URL', async () => {
    const client = createNativeClient({
      origin: 'https://api.github.com',
      accessToken: 'private',
      signal: new AbortController().signal,
    })
    await expect(client.json('//evil.test')).rejects.toThrow('Invalid provider path')
    await expect(client.json('https://evil.test')).rejects.toThrow('Invalid provider path')
    expect(inputValidationMockFns.mockSecureFetchWithValidation).not.toHaveBeenCalled()
  })
  it('only moves a token to the sibling host of its own provider', async () => {
    const clientFor = (origin: string) =>
      createNativeClient({ origin, accessToken: 'private', signal: new AbortController().signal })
    await expect(
      clientFor('https://api.github.com').json('/v4/spreadsheets/id', { service: 'sheets' })
    ).rejects.toThrow('Invalid provider service')
    await expect(
      clientFor('https://www.googleapis.com').text('/files-pri/T1-F1/plan', undefined, {
        service: 'slackFiles',
      })
    ).rejects.toThrow('Invalid provider service')
    expect(inputValidationMockFns.mockSecureFetchWithValidation).not.toHaveBeenCalled()
    await clientFor('https://www.googleapis.com').json('/v4/spreadsheets/id', { service: 'sheets' })
    const [url, options] = inputValidationMockFns.mockSecureFetchWithValidation.mock.lastCall ?? []
    expect(url).toBe('https://sheets.googleapis.com/v4/spreadsheets/id')
    expect(options).toMatchObject({ maxRedirects: 0 })
    expect(options).not.toHaveProperty('assertRedirectTarget')
  })
  it('follows Slack file redirects only within its file host', async () => {
    const client = createNativeClient({
      origin: 'https://slack.com',
      accessToken: 'private',
      signal: new AbortController().signal,
    })
    await client.text('/files-pri/T1-F1/plan', undefined, { service: 'slackFiles' })
    const [url, options] = inputValidationMockFns.mockSecureFetchWithValidation.mock.lastCall ?? []
    expect(url).toBe('https://files.slack.com/files-pri/T1-F1/plan')
    expect(options?.maxRedirects).toBeGreaterThan(0)
    const assertTarget = options?.assertRedirectTarget
    expect(() =>
      assertTarget('https://files.slack.com/files-pri/T1-F1/download/plan')
    ).not.toThrow()
    for (const target of [
      'https://team.slack.com/?redir=%2Ffiles-pri%2FT1-F1',
      'https://files.slack.com.example.com/plan',
      'http://files.slack.com/files-pri/T1-F1/plan',
    ])
      expect(() => assertTarget(target)).toThrow(NativeSearchError)
  })
  it('keeps the HTTP status of a provider failure so callers can tell a missing item apart', async () => {
    const client = createNativeClient({
      origin: 'https://api.atlassian.com',
      accessToken: 'private',
      signal: new AbortController().signal,
    })
    for (const status of [404, 500]) {
      inputValidationMockFns.mockSecureFetchWithValidation.mockResolvedValueOnce(
        new Response('missing', { status })
      )
      await expect(client.json('/ex/confluence/cloud/wiki/api/v2/pages/1')).rejects.toMatchObject({
        status: 'unavailable',
        httpStatus: status,
      })
    }
  })
  it('reports Retry-After without exposing the provider response body', async () => {
    inputValidationMockFns.mockSecureFetchWithValidation.mockResolvedValue(
      new Response('sensitive diagnostic', { status: 429, headers: { 'Retry-After': '45' } })
    )
    const client = createNativeClient({
      origin: 'https://slack.com',
      accessToken: 'private',
      signal: new AbortController().signal,
    })
    await expect(
      client.json('/api/assistant.search.context', { body: { query: 'launch' } })
    ).rejects.toMatchObject({ status: 'rate_limited', retryAfterSeconds: 45 })
  })
  it('keeps self-hosted GitLab calls on the verified instance including its port', async () => {
    const client = createNativeClient({
      origin: 'https://gitlab.example.com:8443',
      accessToken: 'private',
      signal: new AbortController().signal,
    })
    await client.json('/api/v4/projects/team%2Frepo/search', {
      query: { scope: 'blobs', search: 'launch' },
    })
    expect(inputValidationMockFns.mockSecureFetchWithValidation).toHaveBeenCalledWith(
      'https://gitlab.example.com:8443/api/v4/projects/team%2Frepo/search?scope=blobs&search=launch',
      expect.objectContaining({
        maxRedirects: 0,
        headers: expect.objectContaining({ Authorization: 'Bearer private' }),
      })
    )
  })
  it('reports a Google quota 403 as a rate limit rather than a reconnect', async () => {
    inputValidationMockFns.mockSecureFetchWithValidation.mockResolvedValue(
      new Response(
        JSON.stringify({
          error: { code: 403, errors: [{ reason: 'userRateLimitExceeded' }], message: 'private' },
        }),
        { status: 403 }
      )
    )
    const client = createNativeClient({
      origin: 'https://www.googleapis.com',
      accessToken: 'private',
      signal: new AbortController().signal,
    })
    await expect(client.json('/drive/v3/files')).rejects.toMatchObject({
      status: 'rate_limited',
      message: 'Provider rate limit reached. Try again later.',
    })
  })
  it('still asks for a reconnect when Google denies access', async () => {
    inputValidationMockFns.mockSecureFetchWithValidation.mockResolvedValue(
      new Response(JSON.stringify({ error: { errors: [{ reason: 'insufficientPermissions' }] } }), {
        status: 403,
      })
    )
    const client = createNativeClient({
      origin: 'https://www.googleapis.com',
      accessToken: 'private',
      signal: new AbortController().signal,
    })
    await expect(client.json('/drive/v3/files')).rejects.toMatchObject({ status: 'reconnect' })
  })
  it('reports a file whose owner disabled downloading as unavailable rather than a reconnect', async () => {
    inputValidationMockFns.mockSecureFetchWithValidation.mockResolvedValue(
      new Response(JSON.stringify({ error: { errors: [{ reason: 'cannotExportFile' }] } }), {
        status: 403,
      })
    )
    const client = createNativeClient({
      origin: 'https://www.googleapis.com',
      accessToken: 'private',
      signal: new AbortController().signal,
    })
    await expect(client.bytes('/drive/v3/files/a/export')).rejects.toMatchObject({
      status: 'unavailable',
      diagnosticCode: 'provider_policy',
    })
  })
  it('does not issue any request after cancellation', async () => {
    const controller = new AbortController()
    controller.abort()
    const client = createNativeClient({
      origin: 'https://slack.com',
      accessToken: 'private',
      signal: controller.signal,
    })
    await expect(client.json('/api/assistant.search.context')).rejects.toThrow()
    expect(inputValidationMockFns.mockSecureFetchWithValidation).not.toHaveBeenCalled()
  })
  it('memoizes a repeated GET by path and query, never a request with a body', async () => {
    inputValidationMockFns.mockSecureFetchWithValidation.mockImplementation(
      async () => new Response('{"ok":true}', { status: 200 })
    )
    const client = createNativeClient({
      origin: 'https://slack.com',
      accessToken: 'private',
      signal: new AbortController().signal,
    })
    await client.json('/api/team.info', { query: { team: 'a' }, memo: true })
    await client.json('/api/team.info', { query: { team: 'a' }, memo: true })
    expect(inputValidationMockFns.mockSecureFetchWithValidation).toHaveBeenCalledTimes(1)
    await client.json('/api/team.info', { query: { team: 'b' }, memo: true })
    expect(inputValidationMockFns.mockSecureFetchWithValidation).toHaveBeenCalledTimes(2)
    await client.json('/api/search', { body: { query: 'launch' }, memo: true })
    await client.json('/api/search', { body: { query: 'launch' }, memo: true })
    expect(inputValidationMockFns.mockSecureFetchWithValidation).toHaveBeenCalledTimes(4)
  })
  it("keeps Atlassian's reasons for refusing a query, and no other provider's response body", async () => {
    const refusal = {
      errorMessages: ["Field 'sprintt' does not exist."],
      errors: { jql: 'The quoted string has not been completed.' },
    }
    for (const [origin, kept] of [
      [
        'https://api.atlassian.com',
        ["Field 'sprintt' does not exist.", 'jql: The quoted string has not been completed.'],
      ],
      ['https://slack.com', []],
    ] as const) {
      inputValidationMockFns.mockSecureFetchWithValidation.mockResolvedValueOnce(
        new Response(JSON.stringify(refusal), { status: 400 })
      )
      const client = createNativeClient({
        origin,
        accessToken: 'private',
        signal: new AbortController().signal,
      })
      await expect(client.json('/search', { body: { query: 'x' } })).rejects.toMatchObject({
        status: 'unavailable',
        httpStatus: 400,
        providerMessages: kept,
      })
    }
  })
  it("quotes the provider only for the caller's exact query, and never for Sim's own requests", () => {
    const refusal = new NativeSearchError(
      'unavailable',
      'Rejected (400).',
      undefined,
      400,
      'provider_http_error',
      [
        "Field 'sprintt' does not exist.",
        "The value '10042' does not exist for the field 'project'.",
      ]
    )
    const query = 'sprintt = 5'
    expect(refusal.refusing(query).messageFor(query)).toBe(
      "Rejected (400). The provider said: Field 'sprintt' does not exist. The value '10042' does not exist for the field 'project'."
    )
    expect(refusal.refusing(`(${query}) AND (project = "10042")`).messageFor(query)).toBe(
      'Rejected (400). Likely cause: A field does not exist or this account cannot see it. A value does not exist for its field.'
    )
    expect(refusal.messageFor(query)).toBe('Rejected (400).')
    expect(refusal.refusing(query).messageFor(undefined)).toBe('Rejected (400).')
  })
  it('reads a quota-shaped 403 body only from Google origins', async () => {
    inputValidationMockFns.mockSecureFetchWithValidation.mockResolvedValue(
      new Response(JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED' } }), { status: 403 })
    )
    const client = createNativeClient({
      origin: 'https://slack.com',
      accessToken: 'private',
      signal: new AbortController().signal,
    })
    await expect(client.json('/api/search.messages')).rejects.toMatchObject({ status: 'reconnect' })
  })
})

/** Requests the client sent, as url → the response timeout it gave the transport. */
function timeoutsByUrl() {
  return new Map(
    inputValidationMockFns.mockSecureFetchWithValidation.mock.calls.map(([url, options]) => [
      url,
      options.timeout,
    ])
  )
}

describe('document body response timeout', () => {
  beforeEach(() => {
    inputValidationMockFns.mockSecureFetchWithValidation.mockReset()
  })

  it('waits past ten seconds only for the Docs export a Drive read renders', async () => {
    inputValidationMockFns.mockSecureFetchWithValidation.mockImplementation(async (url: string) => {
      if (url.includes('/export')) return new Response('Document text', { status: 200 })
      if (url.includes('/comments')) return Response.json({ comments: [] })
      return Response.json({
        id: 'doc',
        name: 'Plan',
        mimeType: 'application/vnd.google-apps.document',
      })
    })
    const client = createNativeClient({
      origin: 'https://www.googleapis.com',
      accessToken: 'private',
      signal: new AbortController().signal,
    })
    await expect(readDrive(client, 'doc')).resolves.toMatchObject({
      content: expect.stringContaining('Document text'),
    })
    const timeouts = timeoutsByUrl()
    expect([...timeouts].filter(([, timeout]) => timeout !== 10_000)).toEqual([
      ['https://www.googleapis.com/drive/v3/files/doc/export?mimeType=text%2Fplain', 15_000],
    ])
  })

  it('waits past ten seconds only for the rendered Confluence page body', async () => {
    inputValidationMockFns.mockSecureFetchWithValidation.mockImplementation(async (url: string) =>
      url.endsWith('/accessible-resources')
        ? Response.json([{ id: 'cloud', url: 'https://acme.atlassian.net' }])
        : Response.json({ id: '7', title: 'Runbook', body: { view: { value: '<p>Steps</p>' } } })
    )
    const client = createNativeClient({
      origin: 'https://api.atlassian.com',
      accessToken: 'private',
      signal: new AbortController().signal,
    })
    await readAtlassian(client, 'confluence', '7', 'cloud', 'page')
    expect([...timeoutsByUrl()]).toEqual([
      ['https://api.atlassian.com/oauth/token/accessible-resources', 10_000],
      [
        'https://api.atlassian.com/ex/confluence/cloud/wiki/api/v2/pages/7?body-format=view',
        15_000,
      ],
    ])
  })
})
