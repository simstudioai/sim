import type { z } from 'zod'
import { GleanGoneError, GleanTokenFailure, GleanUnreadableError } from '@/lib/glean/errors'
import { checkGleanAnswer } from '@/lib/glean/mcp'
import { type GleanTokens, gleanTokenFrom } from '@/lib/glean/token'
import { createGleanTransport } from '@/lib/glean/transport'

/** Every REST endpoint a session may post to. None of them writes. */
const ENDPOINTS = {
  listshortcuts: '/rest/api/v1/listshortcuts',
  getdocuments: '/rest/api/v1/getdocuments',
  'agents/search': '/api/agents/search',
} as const

type GleanRestEndpoint = keyof typeof ENDPOINTS

export interface GleanRest {
  /** The tenant's host, within which its IDs are unique. */
  host(): Promise<string>
  post<T>(endpoint: GleanRestEndpoint, body: object, schema: z.ZodType<T>): Promise<T>
  /**
   * Reads one agent, or its schemas.
   *
   * @throws {GleanGoneError} If Glean does not have it, or not for this person.
   */
  getAgent<T>(
    agentId: string,
    part: '' | '?state=DRAFT' | '/schemas?include_tools=true',
    schema: z.ZodType<T>
  ): Promise<T>
  close(): Promise<void>
}

/**
 * Glean's REST API as one person, for what its MCP server does not give in full. It throws as the
 * transport does, and the token source's own errors unchanged.
 */
export function createGleanRest(options: {
  tokens: GleanTokens
  userId: string
  signal: AbortSignal
}): GleanRest {
  const { tokens, signal } = options
  const transport = createGleanTransport({ ...options, audience: 'rest' })

  const asItself = async <T>(work: Promise<T>): Promise<T> => {
    try {
      return await work
    } catch (error) {
      throw error instanceof GleanTokenFailure ? error.failure : error
    }
  }
  let pinned: Promise<string> | undefined
  /**
   * The tenant the session began with. Its IDs mean something only there, so one the sign-in moves
   * to later is refused by the transport instead of answering in its place.
   */
  const origin = (): Promise<string> => {
    pinned ??= asItself(gleanTokenFrom(tokens.getToken('rest', signal)))
      .then(({ backendOrigin }) => backendOrigin)
      .catch((error: unknown) => {
        pinned = undefined
        throw error
      })
    return pinned
  }
  const request = async (path: string, init: RequestInit): Promise<Response> =>
    asItself(
      transport.fetch(`${await origin()}${path}`, {
        ...init,
        redirect: 'manual',
        headers: { ...init.headers, accept: 'application/json' },
      })
    )
  const answerOf = async <T>(name: string, response: Response, schema: z.ZodType<T>) =>
    checkGleanAnswer(name, schema, await response.json().catch(() => undefined))

  return {
    host: async () => new URL(await origin()).host,
    async post(endpoint, body, schema) {
      const response = await request(ENDPOINTS[endpoint], {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!response.ok) {
        throw new GleanUnreadableError('toolset_disabled', `Glean does not offer ${endpoint}`)
      }
      return answerOf(endpoint, response, schema)
    },
    async getAgent(agentId, part, schema) {
      const path = `/api/agents/${encodeURIComponent(agentId)}${part}`
      const response = await request(path, { method: 'GET' })
      if (response.status === 404) throw new GleanGoneError()
      if (!response.ok) throw new GleanUnreadableError('toolset_disabled', 'Glean moved its agents')
      return answerOf('agents', response, schema)
    },
    close: transport.close,
  }
}
