import type { SourceImportScope } from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { compareStrings, normalizeEmail } from '@sim/utils/string'
import { z } from 'zod'
import { createGleanTransientError, GleanGoneError, GleanUnreadableError } from '@/lib/glean/errors'
import type { GleanReader } from '@/lib/glean/readers/reader'
import type { GleanRest } from '@/lib/glean/rest'
import type { GleanOtherRef, GleanPerson } from '@/lib/glean/types'
import { ConnectorSourceError } from '@/connectors/source-error'

const PAGE_SIZE = 100
/** Far past any company's links; only a listing that never ends reaches it. */
const MAX_PAGES = 1_000

/** A date Glean wrote some other way is done without. */
const instant = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value))
  .nullish()
  .catch(undefined)

/** Keeps of a link only what Sim has a use for, since a whole company's are held at once. */
const shortcutSchema = z
  .object({
    id: z.union([z.number(), z.string()]).nullish(),
    inputAlias: z.string().nullish(),
    destinationUrl: z.string().nullish(),
    urlTemplate: z.string().nullish(),
    description: z.string().nullish(),
    /** Left out for a listed link. */
    unlisted: z.boolean().nullish(),
    createTime: instant,
    updateTime: instant,
    createdBy: z
      .object({ metadata: z.object({ email: z.string().nullish() }).nullish() })
      .nullish(),
    roles: z
      .array(
        z.object({
          role: z.string().nullish(),
          group: z.object({ type: z.string().nullish() }).nullish(),
        })
      )
      .nullish(),
  })
  .transform(({ createdBy, roles, ...link }) => ({
    linkId: String(link.id ?? ''),
    alias: link.inputAlias ?? '',
    destinationUrl: link.destinationUrl || undefined,
    urlTemplate: link.urlTemplate || undefined,
    description: link.description || undefined,
    unlisted: link.unlisted ?? false,
    createdAt: link.createTime ?? undefined,
    updatedAt: link.updateTime ?? undefined,
    creatorEmail: normalizeEmail(createdBy?.metadata?.email ?? ''),
    editableByEveryone: (roles ?? []).some(
      ({ role, group }) => role === 'EDITOR' && group?.type === 'ALL'
    ),
  }))
type Shortcut = z.output<typeof shortcutSchema>

const pageSchema = z.object({
  shortcuts: z.array(z.unknown()).nullish(),
  meta: z.object({ cursor: z.string().nullish(), hasNextPage: z.boolean().nullish() }),
})

interface Listing {
  /** What this import may bring, by external ID. */
  links: ReadonlyMap<string, Shortcut>
  /** The same, in the order they are given out. */
  ids: readonly string[]
  /** Whose sign-in read them. */
  callerEmail: string
  /** False when Glean gave a link that could not be made out, which may be any that is missing. */
  isWhole: boolean
}

/** Changes with whatever Sim keeps of a link and nothing else, unlike Glean's update time. */
const versionOf = (link: Shortcut) =>
  sha256Hex(
    JSON.stringify([
      link.alias,
      link.destinationUrl ?? null,
      link.urlTemplate ?? null,
      link.description ?? null,
      link.unlisted,
      link.editableByEveryone,
      link.createdAt ?? null,
    ])
  )

/**
 * Reads go links through the one endpoint that gives them whole, which returns the company's listed
 * links and the caller's own unlisted ones together. A person's import has only the unlisted links
 * they made, and the organization's only the listed ones. A link of the other sort is dropped as it
 * arrives, so nothing after this can keep, count, log or show it.
 */
export function createGoLinkReader(
  rest: GleanRest,
  caller: () => Promise<GleanPerson>,
  scope: SourceImportScope
): GleanReader<'go_link'> {
  let listing: Promise<Listing> | undefined

  /** Every page or an error: a link missing from part of a listing would be taken for deleted. */
  const listAll = async (): Promise<Listing> => {
    const [host, { email }] = await Promise.all([rest.host(), caller()])
    const callerEmail = normalizeEmail(email)
    const links = new Map<string, Shortcut>()
    const cursors = new Set<string>()
    let isWhole = true
    let cursor: string | undefined
    for (let page = 0; page < MAX_PAGES; page++) {
      const { shortcuts, meta } = await rest.post(
        'listshortcuts',
        { pageSize: PAGE_SIZE, cursor },
        pageSchema
      )
      for (const shortcut of shortcuts ?? []) {
        const { data: link } = shortcutSchema.safeParse(shortcut)
        if (!link) {
          isWhole = false
          continue
        }
        const isTheirs = link.unlisted && link.creatorEmail === callerEmail
        const belongs = scope === 'organization' ? !link.unlisted : isTheirs
        if (!belongs) continue
        /** A link's ID is a small number, the same in every company's Glean. */
        if (link.linkId && link.alias) links.set(`${host}/${link.linkId}`, link)
        else isWhole = false
      }
      if (!meta.hasNextPage) {
        return { links, ids: [...links.keys()].sort(compareStrings), callerEmail, isWhole }
      }
      if (!meta.cursor || cursors.has(meta.cursor)) {
        throw new GleanUnreadableError('unexpected_shape', 'listshortcuts: meta.cursor')
      }
      cursor = meta.cursor
      cursors.add(cursor)
    }
    throw new GleanUnreadableError('unexpected_shape', 'listshortcuts: more pages than expected')
  }

  const startListing = (): Promise<Listing> => {
    const loading = listAll().catch((error: unknown) => {
      if (listing === loading) listing = undefined
      throw error
    })
    listing = loading
    return loading
  }

  return {
    requiredTools: [],

    async refusal() {
      try {
        await rest.post('listshortcuts', { pageSize: 1 }, z.unknown())
        return null
      } catch (error) {
        /** Anything else may pass, and is the listing's to deal with. */
        if (!(error instanceof GleanUnreadableError)) return null
        return ['missing_scope', 'toolset_disabled'].includes(error.reason) ? error.detail : null
      }
    },

    async discover({ cursor }) {
      if (cursor !== undefined && !listing) {
        /** Another session's listing may have had other links, so the job has to start over. */
        throw new ConnectorSourceError('The listing is no longer kept', 409, 'request_rejected')
      }
      const { links, ids, callerEmail, isWhole } = await (cursor !== undefined && listing
        ? listing
        : startListing())
      const left = cursor === undefined ? ids : ids.slice(ids.indexOf(cursor) + 1)
      const page = left.slice(0, PAGE_SIZE)
      const hasMore = left.length > page.length
      return {
        refs: page.flatMap((externalId): GleanOtherRef[] => {
          const link = links.get(externalId)
          if (!link) return []
          return [
            {
              kind: 'go_link',
              externalId,
              versionKey: versionOf(link),
              title: `go/${link.alias}`,
              updatedAt: link.updatedAt,
              ...(scope === 'organization' && {
                ownerEmail: link.creatorEmail || undefined,
                sourceUrl: link.urlTemplate ?? link.destinationUrl,
              }),
              ownedByCaller: link.creatorEmail === callerEmail,
            },
          ]
        }),
        nextCursor: hasMore ? page[page.length - 1] : undefined,
        hasMore,
        coverage: isWhole ? 'full' : 'since',
      }
    },

    async read(ref) {
      const { links, callerEmail, isWhole } = await (listing ?? startListing()).catch(
        (error: unknown) => {
          /** Glean's answer was wrong as a whole, which says nothing lasting about this link. */
          if (error instanceof GleanUnreadableError) {
            throw createGleanTransientError('provider_unavailable')
          }
          throw error
        }
      )
      const link = links.get(ref.externalId)
      if (!link) {
        if (isWhole) throw new GleanGoneError()
        throw new GleanUnreadableError(
          'unexpected_shape',
          'listshortcuts: a link without its fields'
        )
      }
      if (!link.destinationUrl && !link.urlTemplate) {
        throw new GleanUnreadableError('unexpected_shape', 'listshortcuts: destinationUrl')
      }
      return {
        ...ref,
        ownedByCaller: link.creatorEmail === callerEmail,
        ownerEmail: link.creatorEmail || undefined,
        alias: link.alias,
        destinationUrl: link.destinationUrl,
        urlTemplate: link.urlTemplate,
        description: link.description,
        unlisted: link.unlisted,
        editableByEveryone: link.editableByEveryone,
        createdAt: link.createdAt,
      }
    },
  }
}
