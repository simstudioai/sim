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
  listcollections: '/rest/api/v1/listcollections',
  getcollection: '/rest/api/v1/getcollection',
} as const

const NOT_FOUND = /"errorCode"\s*:\s*"NOT_FOUND"/

type GleanRestEndpoint = keyof typeof ENDPOINTS

/** Every REST address a session may get one item from, by the item's ID. */
const LOOKUPS = {
  agent: (id: string) => `/api/agents/${id}`,
  'agent draft': (id: string) => `/api/agents/${id}?state=DRAFT`,
  'agent schemas': (id: string) => `/api/agents/${id}/schemas?include_tools=true`,
} as const

export interface GleanRest {
  /** The tenant's host, within which its IDs are unique. */
  host(): Promise<string>
  /** With `looksUpItem`, @throws {GleanGoneError} if Glean says that it does not have the item. */
  post<T>(
    endpoint: GleanRestEndpoint,
    body: object,
    schema: z.ZodType<T>,
    options?: { looksUpItem?: boolean }
  ): Promise<T>
  /**
   * Looks one item up.
   *
   * @throws {GleanGoneError} If Glean does not have it, or not for this person.
   */
  get<T>(lookup: keyof typeof LOOKUPS, id: string, schema: z.ZodType<T>): Promise<T>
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
    async post(endpoint, body, schema, { looksUpItem = false } = {}) {
      const response = await request(ENDPOINTS[endpoint], {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!response.ok) {
        /** An endpoint Glean does not have gives the same status, without a code of Glean's. */
        const isGone = looksUpItem && NOT_FOUND.test(await response.text())
        if (isGone) throw new GleanGoneError()
        if (!looksUpItem) await response.body?.cancel().catch(() => {})
        throw new GleanUnreadableError('toolset_disabled', `Glean does not offer ${endpoint}`)
      }
      return answerOf(endpoint, response, schema)
    },
    async get(lookup, id, schema) {
      const response = await request(LOOKUPS[lookup](encodeURIComponent(id)), { method: 'GET' })
      if (!response.ok) {
        await response.body?.cancel().catch(() => {})
        if (response.status === 404) throw new GleanGoneError()
        throw new GleanUnreadableError('toolset_disabled', `Glean does not offer ${lookup}`)
      }
      return answerOf(lookup, response, schema)
    },
    close: transport.close,
  }
}
