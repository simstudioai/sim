import type { z } from 'zod'
import { GleanTokenFailure, GleanUnreadableError } from '@/lib/glean/errors'
import { checkGleanAnswer } from '@/lib/glean/mcp'
import { type GleanTokens, gleanTokenFrom } from '@/lib/glean/token'
import { createGleanTransport } from '@/lib/glean/transport'

/** Every REST endpoint a session may call. None of them writes. */
type GleanRestEndpoint = 'listshortcuts'

export interface GleanRest {
  /** The tenant's host, within which its IDs are unique. */
  host(): Promise<string>
  post<T>(endpoint: GleanRestEndpoint, body: object, schema: z.ZodType<T>): Promise<T>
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

  return {
    host: async () => new URL(await origin()).host,
    async post(endpoint, body, schema) {
      const response = await asItself(
        transport.fetch(`${await origin()}/rest/api/v1/${endpoint}`, {
          method: 'POST',
          redirect: 'manual',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(body),
        })
      )
      if (!response.ok) {
        await response.body?.cancel().catch(() => {})
        throw new GleanUnreadableError('toolset_disabled', `Glean does not offer ${endpoint}`)
      }
      return checkGleanAnswer(endpoint, schema, await response.json().catch(() => undefined))
    },
    close: transport.close,
  }
}
