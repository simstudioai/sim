/**
 * Tests for the Mailkube mail provider
 */

import { jsonResponse } from '@sim/testing/helpers/http'
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMailkubeProvider } from '@/lib/messaging/email/providers/mailkube'
import type { MailProvider, ProcessedEmailData } from '@/lib/messaging/email/types'

afterAll(resetEnvMock)

const BASE_DATA: ProcessedEmailData = {
  to: 'user@example.com',
  subject: 'Welcome to Sim',
  html: '<p>Hello</p>',
  senderEmail: 'Sim <noreply@sim.example>',
  headers: {},
}

const mockFetch = vi.fn<typeof fetch>()

function requireProvider(): MailProvider {
  const provider = createMailkubeProvider()
  if (!provider) throw new Error('expected the Mailkube provider to be configured')
  return provider
}

function sentRequest() {
  const call = mockFetch.mock.calls[0]
  if (!call) throw new Error('expected a request to the Mailkube API')
  const [input, init] = call
  return {
    url: String(input),
    method: init?.method,
    headers: new Headers(init?.headers),
    body: JSON.parse(String(init?.body)) as Record<string, unknown>,
  }
}

describe('Mailkube mail provider', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch)
    setEnv({ MAILKUBE_API_KEY: 'mk_test' })
  })

  it('returns null when MAILKUBE_API_KEY is unset', () => {
    setEnv({ MAILKUBE_API_KEY: undefined })

    expect(createMailkubeProvider()).toBeNull()
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it.each([
    ['a plain key', 'mk_test'],
    ['a key ending in the newline of a mounted secret', 'mk_test\n'],
  ])('posts the platform email to the Mailkube send endpoint with %s', async (_, apiKey) => {
    setEnv({ MAILKUBE_API_KEY: apiKey })
    mockFetch.mockResolvedValueOnce(jsonResponse({ id: 'mk-1' }))

    const result = await requireProvider().send({
      ...BASE_DATA,
      headers: { 'List-Unsubscribe': '<https://sim.example/unsub>' },
      replyTo: 'help@sim.example',
    })

    expect(result).toEqual({
      success: true,
      message: 'Email sent successfully via Mailkube',
      data: { id: 'mk-1' },
    })
    const request = sentRequest()
    expect(request.url).toBe('https://api.mailkube.com/mta/v1/emails')
    expect(request.method).toBe('POST')
    expect(request.headers.get('Authorization')).toBe('Bearer mk_test')
    expect(request.headers.get('User-Agent')).toMatch(/^mailkube-node\/\S+ sim$/)
    expect(request.body).toEqual({
      from: 'Sim <noreply@sim.example>',
      to: 'user@example.com',
      subject: 'Welcome to Sim',
      html: '<p>Hello</p>',
      reply_to: 'help@sim.example',
      headers: { 'List-Unsubscribe': '<https://sim.example/unsub>' },
    })
  })

  it('base64-encodes Buffer attachments and passes base64 strings through', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ id: 'mk-2' }))
    const encoded = Buffer.from('screenshot').toString('base64')

    await requireProvider().send({
      ...BASE_DATA,
      attachments: [
        { filename: 'a.png', content: Buffer.from('screenshot'), contentType: 'image/png' },
        { filename: 'b.png', content: encoded, contentType: 'image/png' },
      ],
    })

    const { body } = sentRequest()
    expect(body.attachments).toEqual([
      { filename: 'a.png', content: encoded, content_type: 'image/png' },
      { filename: 'b.png', content: encoded, content_type: 'image/png' },
    ])
    expect(body).not.toHaveProperty('headers')
  })

  it('rejects when the Mailkube API refuses the send', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(
        {
          name: 'body_content_rejected',
          message: 'The message links to too many domains',
          statusCode: 422,
        },
        422
      )
    )

    await expect(requireProvider().send(BASE_DATA)).rejects.toThrow(
      'The message links to too many domains'
    )
  })
})
