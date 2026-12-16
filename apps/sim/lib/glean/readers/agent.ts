import { sha256Hex } from '@sim/security/hash'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { isPlainRecord } from '@sim/utils/object'
import { z } from 'zod'
import {
  createGleanTransientError,
  GleanGoneError,
  GleanUnreadableError,
  unlessRefused,
} from '@/lib/glean/errors'
import type { OwnGleanId } from '@/lib/glean/own-id'
import {
  type GleanAgentAnswer,
  readAgentAnswer,
  readAgentSchemas,
} from '@/lib/glean/readers/agent-definition'
import type { GleanReader } from '@/lib/glean/readers/reader'
import type { GleanRest } from '@/lib/glean/rest'
import type { GleanAgentItem, GleanOtherRef } from '@/lib/glean/types'

const PAGE_SIZE = 100
/** Agents of the person's own whose details are read at the same time. */
const DETAIL_CONCURRENCY = 3

const agentSchema = z.record(z.string(), z.unknown())
const pageSchema = z.object({
  results: z.array(z.unknown()).nullish(),
  /** What `results` was called before. Glean still gives both. */
  agents: z.array(z.unknown()).nullish(),
  has_more: z.boolean(),
  next_cursor: z.string().nullish(),
})
const readSchema = z.object({ agent: agentSchema })

type AgentContent = Pick<
  GleanAgentItem,
  'current' | 'neverPublished' | 'draft' | 'schemas' | 'leftOut'
>

type KnownAgent = GleanAgentAnswer & { agentId: string }

/** An address cannot hold these two, which lead elsewhere however they are written. */
const isKnown = (answer: GleanAgentAnswer): answer is KnownAgent =>
  answer.agentId !== undefined && answer.agentId !== '.' && answer.agentId !== '..'

/** What only the agent itself is asked for, or undefined when Glean refuses it. */
async function detail<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return (await unlessRefused(read)).value
  } catch (error) {
    if (error instanceof GleanGoneError) return undefined
    throw error
  }
}

/**
 * Changes with whatever the import keeps of an agent. Glean's update time is part of it, since a
 * listing does not show everything, but is never relied on: some agents have none.
 */
const versionOf = (answer: GleanAgentAnswer, content?: AgentContent) =>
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
  /** The agent in full, and whether Glean refused any of it. */
  const complete = async (
    answer: KnownAgent
  ): Promise<{ content: AgentContent; refused: boolean }> => {
    const { agentId, neverPublished, version: current } = answer
    const [draft, schemas] = await Promise.all([
      /** Glean does not say that there is a newer draft, only what it holds. */
      neverPublished ? answer : detail(() => readAgent(agentId, '?state=DRAFT')),
      detail(() => rest.getAgent(agentId, '/schemas?include_tools=true', agentSchema)),
    ])
    const isNewer = draft && JSON.stringify(draft.version) !== JSON.stringify(current)
    return {
      refused: !draft || !schemas,
      content: {
        current,
        neverPublished,
        draft: isNewer ? draft.version : undefined,
        schemas: schemas && readAgentSchemas(schemas),
        leftOut: [...new Set([...answer.leftOut, ...(draft?.leftOut ?? [])])].sort(),
      },
    }
  }

  const readAgent = async (agentId: string, part: '' | '?state=DRAFT'): Promise<GleanAgentAnswer> =>
    readAgentAnswer((await rest.getAgent(agentId, part, readSchema)).agent)

  return {
    requiredTools: [],

    async discover({ cursor }) {
      const { personId, origin } = await ownId()
      const page = await rest.post('agents/search', { page_size: PAGE_SIZE, cursor }, pageSchema)
      if (page.has_more && !page.next_cursor) {
        throw new GleanUnreadableError('unexpected_shape', 'agents/search: next_cursor')
      }
      const entries = page.results ?? page.agents ?? []
      const agents = entries
        .filter(isPlainRecord)
        .map((entry) => readAgentAnswer(entry))
        .filter(isKnown)
      const refs = await mapWithConcurrency(
        agents,
        DETAIL_CONCURRENCY,
        async (answer): Promise<GleanOtherRef> => {
          const { agentId, creator, version, updatedAt } = answer
          const ownedByCaller = personId !== null && creator.id === personId
          return {
            kind: 'agent',
            externalId: agentId,
            versionKey: ownedByCaller
              ? versionOf(answer, (await complete(answer)).content)
              : versionOf(answer),
            title: version.name ?? 'Untitled agent',
            sourceUrl: origin && `${origin}/chat/agents/${encodeURIComponent(agentId)}`,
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
        ownersUnknown: personId === null,
      }
    },

    async read(ref) {
      const answer = await readAgent(ref.externalId, '')
      if (!isKnown(answer) || answer.agentId !== ref.externalId) {
        throw new GleanUnreadableError('unexpected_shape', 'agents: agent_id')
      }
      const { content, refused } = await complete(answer)
      /**
       * The import records the listed version. If that had what is refused now, the agent would
       * stay without it for good, so it is tried again instead.
       */
      if (refused && ref.ownedByCaller && versionOf(answer, content) !== ref.versionKey) {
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
