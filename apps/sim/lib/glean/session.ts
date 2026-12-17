import { createLogger } from '@sim/logger'
import { z } from 'zod'
import { gleanPersonIdOf } from '@/lib/glean/artifacts'
import { GleanGoneError, GleanUnreadableError } from '@/lib/glean/errors'
import { createGleanMcp, parseGleanAnswer } from '@/lib/glean/mcp'
import { createArtifactReader } from '@/lib/glean/readers/artifact'
import { createMeetingReader } from '@/lib/glean/readers/meeting'
import type { GleanReader } from '@/lib/glean/readers/reader'
import type { GleanTokens } from '@/lib/glean/token'
import {
  GLEAN_ITEM_KINDS,
  type GleanItemKind,
  type GleanKindReadability,
  type GleanPerson,
  type GleanSession,
} from '@/lib/glean/types'

const logger = createLogger('GleanSession')

const callerSchema = z.object({
  /** `(Name: Robin Vale) (Email: robin@example.com) (Country: ...)` */
  authenticated_user: z.string().transform((value, context): GleanPerson => {
    const match = /^\(Name: (.*?)\) \(Email: ([^()\s]+)\)/.exec(value)
    if (!match) {
      context.addIssue({ code: 'custom' })
      return z.NEVER
    }
    const [, name, email] = match
    return { gleanPersonId: gleanPersonIdOf(email), email, name }
  }),
})

/** What the kinds read outside Glean's MCP server need besides `mcp`, which the others need alone. */
const EXTRA_SCOPES: { [K in GleanItemKind]?: string } = {
  go_link: 'shortcuts',
  project: 'collections',
  agent: 'agents',
  skill: 'skills',
}

/** Glean's metadata and its docs write the same scope in different case. */
function lacksScope(granted: string[] | null, scope: string): boolean {
  return granted !== null && !granted.some((name) => name.toLowerCase() === scope)
}

export interface GleanSessionOptions {
  /** The person's own sign-in. A session reads as that person and no one else. */
  tokens: GleanTokens
  /** The Sim user, whose runs share one allowance of requests. */
  userId: string
  signal: AbortSignal
}

/**
 * Opens a read-only session on one person's Glean. Nothing is sent until the first call. Run it
 * inside the organization's outbound scope, and close it when done.
 *
 * Every method throws what is worth trying again: the token source's own errors, unchanged, and
 * `ConnectorSourceError` for the rest. `probe` and `discover` also throw
 * {@link GleanUnreadableError} for what stays so until something changes, such as a missing scope;
 * `discover` never returns a listing with parts missing.
 */
export function createGleanSession({
  tokens,
  userId,
  signal,
}: GleanSessionOptions): GleanSession & { close(): Promise<void> } {
  const mcp = createGleanMcp({ tokens, userId, signal })
  /** Chats, go links, skills, agents, projects and memory each add a reader here. */
  const readers: { [K in GleanItemKind]?: GleanReader<K> } = {
    meeting: createMeetingReader(mcp),
    artifact: createArtifactReader(mcp),
  }

  const readabilityOf = (
    kind: GleanItemKind,
    tools: ReadonlySet<string>,
    grantedScopes: string[] | null
  ): GleanKindReadability => {
    const scope = EXTRA_SCOPES[kind]
    if (scope && lacksScope(grantedScopes, scope)) {
      return { ok: false, why: `The Glean sign-in lacks the ${scope} permission` }
    }
    const reader = readers[kind]
    if (!reader) return { ok: false, why: 'Sim does not import these yet' }
    const missing = reader.requiredTools.filter((tool) => !tools.has(tool))
    return missing.length === 0
      ? { ok: true }
      : { ok: false, why: `Glean's MCP server does not offer ${missing.join(' or ')}` }
  }

  const readerOf = <K extends GleanItemKind>(kind: K): GleanReader<K> => {
    const reader: GleanReader<K> | undefined = readers[kind]
    if (!reader) throw new Error(`Sim cannot import this kind from Glean yet: ${kind}`)
    return reader
  }

  return {
    async probe() {
      const { grantedScopes } = await tokens.getToken('mcp', signal)
      if (lacksScope(grantedScopes, 'mcp')) {
        throw new GleanUnreadableError(
          'missing_scope',
          'The Glean sign-in lacks the mcp permission'
        )
      }
      const tools = await mcp.toolNames()
      const { authenticated_user: person } = parseGleanAnswer(
        'memory_schema',
        callerSchema,
        await mcp.call('memory_schema', {})
      )
      const readable = Object.fromEntries(
        GLEAN_ITEM_KINDS.map((kind) => [kind, readabilityOf(kind, tools, grantedScopes)])
      ) as Record<GleanItemKind, GleanKindReadability>
      return { person, grantedScopes: grantedScopes ?? [], mcpTools: [...tools], readable }
    },

    async discover(kind, page) {
      const result = await readerOf(kind).discover(page)
      logger.info('Listed Glean items', {
        kind,
        count: result.refs.length,
        hasMore: result.hasMore,
        coverage: result.coverage,
      })
      return result
    },

    async read(ref) {
      try {
        return { status: 'ok', item: await readerOf(ref.kind).read(ref) }
      } catch (error) {
        if (error instanceof GleanGoneError) return { status: 'gone' }
        if (!(error instanceof GleanUnreadableError)) throw error
        const { reason, detail } = error
        logger.warn('A Glean item could not be read', { kind: ref.kind, reason, detail })
        return { status: 'unreadable', reason, detail }
      }
    },

    close: () => mcp.close(),
  }
}
