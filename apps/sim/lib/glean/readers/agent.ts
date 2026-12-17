import { sha256Hex } from '@sim/security/hash'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { isPlainRecord } from '@sim/utils/object'
import { z } from 'zod'
import { createGleanTransientError, GleanUnreadableError, unlessDenied } from '@/lib/glean/errors'
import type { OwnGleanId } from '@/lib/glean/own-id'
import {
  type GleanAgentAnswer,
  readAgentAnswer,
  readAgentSchemas,
} from '@/lib/glean/readers/agent-definition'
import type { GleanReader } from '@/lib/glean/readers/reader'
import type { GleanRest } from '@/lib/glean/rest'
import type { GleanAgentItem, GleanOtherRef } from '@/lib/glean/types'
import { ConnectorSourceError } from '@/connectors/source-error'

const PAGE_SIZE = 100
/** Agents of the person's own whose details are read at the same time. */
const DETAIL_CONCURRENCY = 3
/** Agents on a page that may fail before the listing does. */
const MAX_FAILED_AGENTS = 2

const agentSchema = z.record(z.string(), z.unknown())
const pageSchema = z
  .object({
    results: z.array(z.unknown()).nullish(),
    /** What `results` was called before. Glean still gives both. */
    agents: z.array(z.unknown()).nullish(),
    has_more: z.boolean(),
    next_cursor: z.string().nullish(),
  })
  /** Without a list at all, nothing can be said to be missing from it. */
  .refine(({ results, agents }) => results ?? agents)
const readSchema = z.object({ agent: agentSchema })

type AgentContent = Pick<
  GleanAgentItem,
  'current' | 'neverPublished' | 'draft' | 'draftRefused' | 'schemas' | 'leftOut'
>

type KnownAgent = GleanAgentAnswer & { agentId: string }

/** An address cannot hold these two, which lead elsewhere however they are written. */
const isKnown = (answer: GleanAgentAnswer): answer is KnownAgent =>
  answer.agentId !== undefined && answer.agentId !== '.' && answer.agentId !== '..'

/** Marks the version of an agent of which only the listing was read. */
const LISTED_ONLY = 'listed:'

/**
 * Changes with whatever the import keeps of an agent. Glean's update time is part of it, since a
 * listing does not show everything, but is never relied on: some agents have none.
 */
const versionOf = (answer: GleanAgentAnswer, content?: AgentContent) =>
  (content ? '' : LISTED_ONLY) +
  sha256Hex(
    JSON.stringify([
      answer.updatedAt ?? null,
      content ?? [answer.version, answer.neverPublished, answer.leftOut],
      answer.createdAt ?? null,
    ])
  )

/**
 * Reads agents through Glean's agents API, which lists every agent the person can use. The ones
 * they made are their own, going by the ID of whoever made each and never by a name, and all others
 * are someone else's. While the person's own ID is unknown, so is which are theirs.
 *
 * For most agents Glean gives a summary without instructions, to their maker too.
 */
export function createAgentReader(
  rest: GleanRest,
  ownId: () => Promise<OwnGleanId>
): GleanReader<'agent'> {
  const readAnswer = async (lookup: 'agent' | 'agent draft', id: string) =>
    readAgentAnswer((await rest.get(lookup, id, readSchema)).agent)

  /** An agent with all Glean gives of it, and whether Glean refused any of that. */
  const readAgent = async (agentId: string) => {
    const answer = await readAnswer('agent', agentId)
    if (answer.agentId !== agentId) {
      throw new GleanUnreadableError('unexpected_shape', 'agent: agent_id')
    }
    const { neverPublished, version: current } = answer
    const [draft, schemas] = await Promise.all([
      /** Glean does not say that there is a newer draft, only what it holds. */
      neverPublished ? answer : unlessDenied(() => readAnswer('agent draft', agentId)),
      unlessDenied(() => rest.get('agent schemas', agentId, agentSchema)),
    ])
    const isNewer = draft && JSON.stringify(draft.version) !== JSON.stringify(current)
    const content: AgentContent = {
      current,
      neverPublished,
      draft: isNewer ? draft.version : undefined,
      draftRefused: !draft,
      schemas: schemas && readAgentSchemas(schemas),
      leftOut: [...new Set([...answer.leftOut, ...(draft?.leftOut ?? [])])].sort(),
    }
    return {
      answer,
      content,
      versionKey: versionOf(answer, content),
      isWhole: draft !== undefined && schemas !== undefined,
    }
  }

  return {
    requiredTools: [],

    async discover({ cursor, ticked }) {
      const page = await rest.post('agents/search', { page_size: PAGE_SIZE, cursor }, pageSchema)
      if (page.has_more && !page.next_cursor) {
        throw new GleanUnreadableError('unexpected_shape', 'agents/search: next_cursor')
      }
      const entries = page.results ?? page.agents ?? []
      const agents = entries
        .filter(isPlainRecord)
        .map((entry) => readAgentAnswer(entry))
        .filter(isKnown)
      /** Nobody's ID is needed to list nothing. */
      const own = agents.length > 0 ? await ownId() : undefined
      let failures = 0
      /**
       * The version an agent would be read with, so that a change in anything of it is noticed. It
       * takes requests of its own, so only the person's agents and those they ticked get it. One
       * that fails is listed all the same, and waits by itself when it is read. With more than a
       * few, it is Glean that fails.
       */
      const fullVersionOf = async (listed: KnownAgent): Promise<string> => {
        try {
          const read = await unlessDenied(() => readAgent(listed.agentId))
          return read?.versionKey ?? versionOf(listed)
        } catch (error) {
          const isOfThisAgent =
            error instanceof GleanUnreadableError ||
            (error instanceof ConnectorSourceError && error.category === 'provider_unavailable')
          if (!isOfThisAgent || ++failures > MAX_FAILED_AGENTS) throw error
          return versionOf(listed)
        }
      }
      const tickedIds = agents.length > 0 ? await ticked?.() : undefined
      const refs = await mapWithConcurrency(
        agents,
        DETAIL_CONCURRENCY,
        async (answer): Promise<GleanOtherRef> => {
          const { agentId, creator, version, updatedAt } = answer
          const ownedByCaller = creator.id !== undefined && creator.id === own?.personId
          return {
            kind: 'agent',
            externalId: agentId,
            versionKey:
              ownedByCaller || tickedIds?.has(agentId)
                ? await fullVersionOf(answer)
                : versionOf(answer),
            title: version.name ?? 'Untitled agent',
            sourceUrl: own?.origin && `${own.origin}/chat/agents/${encodeURIComponent(agentId)}`,
            updatedAt,
            ownedByCaller,
            previewNotes: [
              ...(!ownedByCaller && creator.name ? [`Created by ${creator.name}`] : []),
              ...(version.instructions ? [] : ['No instructions from Glean']),
            ],
          }
        }
      )
      return {
        refs,
        nextCursor: page.has_more ? (page.next_cursor ?? undefined) : undefined,
        hasMore: page.has_more,
        coverage: agents.length === entries.length ? 'full' : 'since',
        ownersUnknown: own?.personId === null,
      }
    },

    async read(ref) {
      const { answer, content, versionKey, isWhole } = await readAgent(ref.externalId)
      /**
       * The import records the listed version. If that had what is refused now, the agent would
       * stay without it for good, so it is tried again instead.
       */
      const wasReadWhole = !ref.versionKey.startsWith(LISTED_ONLY)
      if (!isWhole && wasReadWhole && versionKey !== ref.versionKey) {
        throw createGleanTransientError('provider_unavailable')
      }
      return {
        ...ref,
        ...content,
        createdAt: answer.createdAt,
        owner: answer.creator.id
          ? { gleanPersonId: answer.creator.id, name: answer.creator.name }
          : undefined,
      }
    },
  }
}
