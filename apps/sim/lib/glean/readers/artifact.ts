import { z } from 'zod'
import { gleanArtifactIdOf, readGleanArtifact, unlessWithheld } from '@/lib/glean/artifacts'
import { type GleanMcp, parseGleanAnswer } from '@/lib/glean/mcp'
import type { GleanReader } from '@/lib/glean/readers/reader'
import {
  GLEAN_MAX_SEARCH_PAGES,
  type GleanListing,
  searchAllOfGlean,
  searchGleanPage,
} from '@/lib/glean/search'
import type { GleanSearchResult } from '@/lib/glean/search-results'
import type { GleanArtifactComment, GleanOtherRef } from '@/lib/glean/types'

/** Artifacts that other kinds import: a meeting's parts, and skills. */
const OTHER_KINDS: ReadonlySet<string | undefined> = new Set(['scribe', 'skill'])

const DAY_MS = 24 * 60 * 60 * 1000
/** Room for the clocks of Sim and Glean to differ. */
const CLOCK_SLACK_MS = 5 * 60 * 1000

/**
 * A listing runs over the person's own artifacts, then over everything they can open. The cursor
 * holds the filter too, so a listing resumed later, or by another worker, keeps it.
 */
const cursorSchema = z.object({
  pass: z.enum(['own', 'all']),
  page: z.number().int().positive().max(GLEAN_MAX_SEARCH_PAGES),
  after: z.string().optional(),
  cursor: z.string().optional(),
})

type ArtifactCursor = z.infer<typeof cursorSchema>

const nameSchema = z.union([
  z.string(),
  z.object({ name: z.string() }).transform(({ name }) => name),
  z.object({ email: z.string() }).transform(({ email }) => email),
])

/** No comment has been seen yet, so the field names other Glean tools use are all accepted. */
const commentSchema = z
  .object({
    author: nameSchema.optional(),
    createdBy: nameSchema.optional(),
    text: z.string().optional(),
    content: z.string().optional(),
    body: z.string().optional(),
    createdAt: z.iso.datetime({ offset: true }).optional(),
  })
  .transform((comment, context) => {
    const author = comment.author ?? comment.createdBy
    const text = comment.text ?? comment.content ?? comment.body
    if (author === undefined || text === undefined) {
      context.addIssue({ code: 'custom', path: [author === undefined ? 'author' : 'text'] })
      return z.NEVER
    }
    const { createdAt } = comment
    return { author, text, createdAt: createdAt ? new Date(createdAt) : undefined }
  })

const threadSchema = z
  .object({
    id: z.string().optional(),
    threadId: z.string().optional(),
    comments: z.array(commentSchema),
  })
  .transform(({ id, threadId, comments }, context) => {
    const thread = threadId ?? id
    if (thread === undefined) {
      context.addIssue({ code: 'custom', path: ['threadId'] })
      return z.NEVER
    }
    return comments.map(
      (comment, index): GleanArtifactComment => ({
        ...comment,
        threadId: thread,
        replyTo: index === 0 ? undefined : thread,
      })
    )
  })

const threadsSchema = z.object({ threads: z.array(threadSchema) })

function listingOf({ pass, after }: Pick<ArtifactCursor, 'pass' | 'after'>): GleanListing {
  return { app: 'artifacts', owner: pass === 'own' ? 'me' : undefined, after }
}

/** Glean's filter takes a day and leaves that day out; one more covers the difference in zones. */
function dayBefore(since: Date): string {
  return new Date(since.getTime() - 2 * DAY_MS).toISOString().slice(0, 10)
}

function refOf(result: GleanSearchResult, ownedByCaller: boolean): GleanOtherRef {
  return {
    kind: 'artifact',
    externalId: gleanArtifactIdOf(result),
    versionKey: result.updatedAt.toISOString(),
    title: result.title,
    sourceUrl: result.link,
    updatedAt: result.updatedAt,
    ownedByCaller,
    previewNotes: !ownedByCaller && result.owner ? [`Owned by ${result.owner}`] : undefined,
  }
}

export function createArtifactReader(mcp: GleanMcp): GleanReader<'artifact'> {
  let own: { after?: string; takenAt: number; ids: ReadonlySet<string> } | undefined

  /**
   * The person's own artifacts under one filter, to tell them from everyone else's. Glean shows
   * owners by display name only, which two people can share.
   */
  const ownIds = async (after: string | undefined, changedAt: number) => {
    const current = own && own.after === after && own.takenAt - CLOCK_SLACK_MS > changedAt
    if (!own || !current) {
      const takenAt = Date.now()
      const results = await searchAllOfGlean(mcp, listingOf({ pass: 'own', after }))
      own = { after, takenAt, ids: new Set(results.map(gleanArtifactIdOf)) }
    }
    return own.ids
  }

  const readComments = async (artifactId: string): Promise<GleanArtifactComment[]> =>
    parseGleanAnswer(
      'read_artifact_comments',
      threadsSchema,
      await mcp.call('read_artifact_comments', { artifact_id: artifactId })
    ).threads.flat()

  return {
    requiredTools: ['search', 'read_document'],

    async discover({ cursor, since }) {
      const at: ArtifactCursor = cursor
        ? cursorSchema.parse(JSON.parse(cursor))
        : { pass: 'own', page: 1, after: since && dayBefore(since) }
      const page = await searchGleanPage(mcp, listingOf(at), at.cursor)
      const results = page.results.filter(({ type }) => !OTHER_KINDS.has(type))

      let refs: GleanOtherRef[]
      if (at.pass === 'own') {
        refs = results.map((result) => refOf(result, true))
      } else if (results.length === 0) {
        refs = []
      } else {
        // Anything that changed after the person's own list was taken may be theirs and not on it.
        const newest = Math.max(...results.map(({ updatedAt }) => updatedAt.getTime()))
        const ids = await ownIds(at.after, newest)
        refs = results
          .filter((result) => !ids.has(gleanArtifactIdOf(result)))
          .map((result) => refOf(result, false))
      }

      const next: ArtifactCursor | undefined = page.hasMore
        ? { ...at, page: at.page + 1, cursor: page.cursor }
        : at.pass === 'own'
          ? { pass: 'all', page: 1, after: at.after }
          : undefined
      return {
        refs,
        nextCursor: next && JSON.stringify(next),
        hasMore: next !== undefined,
        coverage: at.after ? 'since' : 'full',
      }
    },

    async read(ref) {
      const { type, createdAt, owner, ...content } = await readGleanArtifact(mcp, {
        artifactId: ref.externalId,
        sourceUrl: ref.sourceUrl,
      })
      const comments = await unlessWithheld(() => readComments(ref.externalId))
      return {
        ...ref,
        ...content,
        kind: 'artifact',
        artifactType: type ?? 'unknown',
        createdAt,
        owner,
        comments: comments.value,
      }
    },
  }
}
