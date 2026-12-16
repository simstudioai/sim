import { normalizeEmail } from '@sim/utils/string'
import { z } from 'zod'
import { gleanArtifactIdOf, readGleanArtifactHistory } from '@/lib/glean/artifacts'
import { GleanToolError, GleanUnreadableError, unlessDenied } from '@/lib/glean/errors'
import type { GleanMcp } from '@/lib/glean/mcp'
import type { GleanRest } from '@/lib/glean/rest'
import { searchGleanStep } from '@/lib/glean/search'
import type { GleanPerson } from '@/lib/glean/types'

/** Documents that have to agree, where the person has that many. */
const WITNESSES = 3
const MAX_DOCUMENTS_TRIED = 10
const LINKS_PAGE_SIZE = 100
/** A last resort is not worth more of everyone's allowance: past this the ID stays unknown. */
const MAX_LINK_PAGES = 100

const personSchema = z
  .object({
    obfuscatedId: z.string().nullish(),
    metadata: z.object({ email: z.string().nullish() }).nullish(),
  })
  .nullish()
  .catch(undefined)

const documentsSchema = z.object({
  documents: z.record(
    z.string(),
    z.object({
      metadata: z.object({ author: personSchema, owner: personSchema }).nullish().catch(undefined),
    })
  ),
})

const linksSchema = z.object({
  shortcuts: z.array(z.object({ createdBy: personSchema })).nullish(),
  meta: z.object({ cursor: z.string().nullish(), hasNextPage: z.boolean().nullish() }),
})

export interface OwnGleanId {
  /** The ID Glean's REST API knows the person by; null when it cannot be told for certain. */
  personId: string | null
  /** Where the tenant's own pages are, as far as the person's documents show. */
  origin?: string
}

const onlyOne = (ids: ReadonlySet<string>) => (ids.size === 1 ? [...ids][0] : null)

/**
 * Finds the person's own Glean ID. Glean gives it to nobody who asks without the `people` scope,
 * so it is read from something that is certainly theirs: documents whose first version they made,
 * going by email, or else go links. Whatever leaves a doubt leaves the ID unknown.
 *
 * @throws What may pass, so that an outage is never taken for an unknown ID.
 */
export async function findOwnGleanId({
  mcp,
  rest,
  caller,
}: {
  mcp: GleanMcp
  rest: GleanRest
  caller: () => Promise<GleanPerson>
}): Promise<OwnGleanId> {
  const email = normalizeEmail((await caller()).email)
  const { links, failure } = await ownDocuments(mcp, email)
  const origin = links.length > 0 ? new URL(links[0]).origin : undefined
  if (links.length > 0) {
    const ids = await unlessDenied(() => ownersOf(rest, links))
    if (ids && ids.size > 0) return { personId: onlyOne(ids), origin }
  }
  const ids = await unlessDenied(() => ownLinkCreators(rest, email))
  const personId = ids ? onlyOne(ids) : null
  /** The document that could not be looked at may be the one that tells. */
  if (personId === null && failure) throw failure
  return { personId, origin }
}

/**
 * Links to a few documents whose first version the person made. One whose history fails does not
 * keep the others from being looked at.
 */
async function ownDocuments(
  mcp: GleanMcp,
  email: string
): Promise<{ links: string[]; failure?: GleanToolError }> {
  const listed = await unlessDenied(() => searchGleanStep(mcp, { app: 'artifacts', owner: 'me' }))
  const links: string[] = []
  let failure: GleanToolError | undefined
  for (const result of (listed?.results ?? []).slice(0, MAX_DOCUMENTS_TRIED)) {
    if (links.length === WITNESSES) break
    try {
      const history = await unlessDenied(async () =>
        readGleanArtifactHistory(mcp, gleanArtifactIdOf(result))
      )
      const maker = history?.[0].createdBy?.email
      if (maker && normalizeEmail(maker) === email) links.push(result.link)
    } catch (error) {
      if (!(error instanceof GleanToolError) || error.category === 'rate_limit') throw error
      failure = error
    }
  }
  return { links, failure }
}

/** The IDs of those who both wrote and own a document. */
async function ownersOf(rest: GleanRest, links: string[]): Promise<ReadonlySet<string>> {
  const { documents } = await rest.post(
    'getdocuments',
    { documentSpecs: links.map((url) => ({ url })) },
    documentsSchema
  )
  return new Set(
    Object.values(documents).flatMap(({ metadata }) => {
      const author = metadata?.author?.obfuscatedId
      return author && author === metadata?.owner?.obfuscatedId ? [author] : []
    })
  )
}

/** The IDs the person has as the maker of go links, from the first page that has any of theirs. */
async function ownLinkCreators(rest: GleanRest, email: string): Promise<ReadonlySet<string>> {
  const cursors = new Set<string>()
  let cursor: string | undefined
  for (let page = 0; page < MAX_LINK_PAGES; page++) {
    const { shortcuts, meta } = await rest.post(
      'listshortcuts',
      { pageSize: LINKS_PAGE_SIZE, cursor },
      linksSchema
    )
    const ids = (shortcuts ?? []).flatMap(({ createdBy }) =>
      createdBy?.obfuscatedId && normalizeEmail(createdBy.metadata?.email ?? '') === email
        ? [createdBy.obfuscatedId]
        : []
    )
    if (ids.length > 0 || !meta.hasNextPage) return new Set(ids)
    if (!meta.cursor || cursors.has(meta.cursor)) {
      throw new GleanUnreadableError('unexpected_shape', 'listshortcuts: meta.cursor')
    }
    cursor = meta.cursor
    cursors.add(cursor)
  }
  return new Set()
}
