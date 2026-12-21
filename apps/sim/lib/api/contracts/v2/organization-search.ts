import { z } from 'zod'
import { liveSearchMcpSchema } from '@/lib/api/contracts/knowledge/mcp'
import {
  nativeSearchQuerySchema,
  refineNativeSearchQueries,
} from '@/lib/api/contracts/mothership-assistant-tools'
import { noInputSchema, organizationIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { v2DataResponse } from '@/lib/api/contracts/v2/shared'

const { shape: nativeQueryShape } = nativeSearchQuerySchema

/** One provider query as the Search MCP tool takes it, with the field descriptions the API reference needs. */
const nativeQuerySchema = nativeSearchQuerySchema.safeExtend({
  provider: nativeQueryShape.provider.describe('Source to query.'),
  query: nativeQueryShape.query.describe(
    'Query in the source’s own language, such as JQL for Jira. Empty only with a date bound, a date sort, or `browse`.'
  ),
  accountId: nativeQueryShape.accountId.describe(
    'Connected account to query, from `live.accounts`. Omitted, every account of the source.'
  ),
  kind: nativeQueryShape.kind.describe(
    'Collection to search, for a source that has several, such as `issues` or `code`.'
  ),
  project: nativeQueryShape.project.describe('Project, page, or folder to search within.'),
  cursor: nativeQueryShape.cursor.describe(
    'The account’s `nextCursor` from an earlier response, sent with the same query.'
  ),
  termClauses: nativeQueryShape.termClauses.describe(
    'Slack only: groups of terms a message must match, beside the query.'
  ),
  modifiers: nativeQueryShape.modifiers.describe('Slack only: search modifiers, such as `in:`.'),
  keywordOnly: nativeQueryShape.keywordOnly.describe(
    'Slack only: match keywords without semantic search.'
  ),
})

const nativeQueriesSchema = z
  .array(nativeQuerySchema)
  .min(1)
  .max(9)
  .superRefine(refineNativeSearchQueries)

const searchResultSchema = z.object({
  documentId: z.string().describe('Identifies the document in later searches, as `documentIds`.'),
  title: z.string().nullable().describe('Document title, or null when the source gives none.'),
  citationUrl: z.string().nullable().describe('Link to the document in its source.'),
  content: z
    .string()
    .optional()
    .describe('A passage around the match. Absent when the source provides no text.'),
  author: z.string().optional().describe('Person behind the document, when the source names one.'),
  connectorType: z.string().nullable().describe('Source the result came from, such as `slack`.'),
  sourceDate: z
    .string()
    .nullable()
    .describe('When the message was sent, the event starts, or the document last changed.'),
  sourceModifiedAt: z
    .string()
    .nullable()
    .optional()
    .describe('Last modification time, present only when it differs from `sourceDate`.'),
  sourceContainerName: z
    .string()
    .optional()
    .describe('Channel, project, or folder holding the document.'),
  sourceContainerUrl: z.string().optional().describe('Link to that channel, project, or folder.'),
  queryIndexes: z
    .array(z.number().int().nonnegative())
    .optional()
    .describe('Zero-based `nativeQueries` entries that returned this result.'),
})

/** Says the sentence under the same key of `live.notes` applies to the account. */
const noteFlag = z
  .literal(true)
  .optional()
  .describe('The sentence under this key of `live.notes` applies to this account.')

const searchAccountSchema = z.object({
  accountId: z.string().optional().describe('Connected account, for a `nativeQueries` entry.'),
  displayName: z.string().optional().describe('Account name in its source.'),
  provider: z.string().describe('Source searched.'),
  status: z
    .string()
    .describe(
      'How the source answered: ok, partial, reconnect, rate_limited, unavailable, or timeout. Handle unknown values.'
    ),
  message: z.string().optional().describe('What limited this search, and what to do about it.'),
  queryIndex: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Zero-based `nativeQueries` entry this status and its cursor belong to.'),
  nextCursor: z
    .string()
    .optional()
    .describe('Continues this account. Send it as the cursor of a `nativeQueries` entry.'),
  retryAfterSeconds: z.number().optional().describe('Seconds to wait before retrying this source.'),
  folders: z
    .array(
      z.object({
        id: z.string().describe('Folder identifier, for browsing it next.'),
        name: z.string().describe('Folder name.'),
      })
    )
    .optional()
    .describe('Child folders found when browsing.'),
  connect: z
    .object({
      providerId: z.string().describe('Source to connect.'),
      url: z.string().describe('Page where the caller connects it.'),
    })
    .optional()
    .describe('Where the caller connects the source, when the status is reconnect.'),
  moreBelow: noteFlag,
  dateOrderPartial: noteFlag,
  notSearchedByDeadline: noteFlag,
  notSearchedOverLimit: noteFlag,
  notFilteredByPerson: noteFlag,
})

/**
 * The largest body a search or a question to the Assistant can need. A search is the longer: up to
 * 194,854 characters, of which nine native queries take 112,500 and twenty document IDs 80,000. Each
 * can take six bytes, as an encoder that keeps to ASCII writes it. The rest is field names.
 */
export const ORGANIZATION_SEARCH_MAX_BODY_BYTES = 1280 * 1024

export const v2SearchOrganizationContract = defineRouteContract({
  method: 'POST',
  path: '/api/v2/organizations/[organizationId]/search',
  params: z.strictObject({
    organizationId: organizationIdSchema.describe('Organization whose sources to search.'),
  }),
  query: noInputSchema,
  /** The Search MCP `search` tool's input, so the two accept the same search. */
  body: liveSearchMcpSchema.safeExtend({
    nativeQueries: nativeQueriesSchema
      .optional()
      .describe(
        'Queries in a source’s own language, run instead of `query`. Up to four per connected account. `live.guidance` in a response describes each source’s syntax.'
      ),
  }),
  response: {
    mode: 'json',
    schema: v2DataResponse(
      z.object({
        results: z.array(searchResultSchema).describe('Matching documents, best first.'),
        retrieval: z
          .object({
            status: z
              .enum(['complete', 'partial'])
              .describe('partial when any source did not answer in full; see `live.accounts`.'),
            timedOutLegs: z
              .array(z.string())
              .optional()
              .describe('Parts of the search that ran out of time.'),
            reason: z
              .literal('no_connected_sources')
              .optional()
              .describe(
                'Why no connected source was searched: the caller has none here that the organization approved for Search. Connect one at `connectUrl`, then search again.'
              ),
            connectUrl: z
              .string()
              .optional()
              .describe('With `reason`, the page where the caller connects their sources.'),
          })
          .describe('Whether every source answered.'),
        live: z
          .object({
            notes: z
              .record(z.string(), z.string())
              .optional()
              .describe('Sentences that apply to the accounts flagged with the same key.'),
            accounts: z.array(searchAccountSchema).describe('How each connected account answered.'),
            guidance: z.string().describe('Query syntax for the sources searched.'),
          })
          .optional()
          .describe('Coverage of the connected sources.'),
      })
    ),
  },
})
