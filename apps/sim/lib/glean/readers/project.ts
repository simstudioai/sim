import { sha256Hex } from '@sim/security/hash'
import { normalizeEmail } from '@sim/utils/string'
import { z } from 'zod'
import { createGleanTransientError, GleanGoneError, GleanUnreadableError } from '@/lib/glean/errors'
import type { OwnGleanId } from '@/lib/glean/own-id'
import type { GleanReader } from '@/lib/glean/readers/reader'
import type { GleanRest } from '@/lib/glean/rest'
import type { GleanOtherRef, GleanPerson, GleanProjectEntry } from '@/lib/glean/types'

const text = z
  .string()
  .nullish()
  .transform((value) => value?.trim() || undefined)

/** A date Glean wrote some other way is done without. */
const instant = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value))
  .nullish()
  .catch(undefined)

const personSchema = z
  .object({
    obfuscatedId: text,
    metadata: z.object({ email: text }).nullish(),
  })
  .transform(({ obfuscatedId: id, metadata }) => ({
    id,
    email: metadata?.email && normalizeEmail(metadata.email),
  }))
type Person = z.output<typeof personSchema>

/** Glean's collections are what its pages now call projects, so each is one here. */
const projectSchema = z.object({
  id: z.number(),
  name: text,
  description: text,
  createTime: instant,
  updateTime: instant,
  creator: personSchema.nullish(),
  roles: z.array(z.object({ role: text, person: personSchema.nullish() })).nullish(),
  /** Left out where there are none. It counts everything but notes of text. */
  itemCount: z.number().nullish(),
})
type Project = z.output<typeof projectSchema>

const listSchema = z.object({ collections: z.array(z.unknown()) })
const errorSchema = z.object({ errorCode: z.string() }).nullish()

const itemSchema = z
  .object({
    itemType: text,
    name: text,
    description: text,
    url: text,
    document: z.object({ title: text, url: text }).nullish(),
    collection: z.object({ name: text }).nullish(),
  })
  .transform(({ itemType, name, description, document, collection, ...item }) => ({
    isNote: itemType === 'TEXT',
    entry: {
      title: name ?? document?.title ?? collection?.name,
      url: item.url ?? document?.url,
      description,
    } satisfies GleanProjectEntry,
  }))

const readSchema = z.object({
  collection: projectSchema.extend({ items: z.array(z.unknown()).nullish() }).nullish(),
  error: errorSchema,
})

const versionOf = ({ name, description, updateTime, itemCount }: Project) =>
  sha256Hex(JSON.stringify([name ?? null, description ?? null, updateTime ?? null, itemCount ?? 0]))

/**
 * Reads the projects the person owns: those they made, and those they were made an owner of. Glean
 * lists every project the person can see, all at once, and the others are dropped as they arrive.
 */
export function createProjectReader(
  rest: GleanRest,
  caller: () => Promise<GleanPerson>,
  ownId: () => Promise<OwnGleanId>
): GleanReader<'project'> {
  /** Whether one of these is the person; undefined when that cannot be told. */
  const isAmong = async (people: readonly Person[], callerEmail: string) => {
    if (people.some(({ email }) => email === callerEmail)) return true
    const nameless = people.filter(({ email }) => !email)
    if (nameless.length === 0) return people.length > 0 ? false : undefined
    /** Finding the person's ID takes requests of its own, so it is asked for only here. */
    const { personId } = await ownId()
    if (personId !== null && nameless.some(({ id }) => id === personId)) return true
    return personId !== null && nameless.every(({ id }) => id) ? false : undefined
  }

  return {
    requiredTools: [],

    async discover() {
      const [host, { email }, { collections }] = await Promise.all([
        rest.host(),
        caller(),
        rest.post('listcollections', { includeRoles: true }, listSchema),
      ])
      const callerEmail = normalizeEmail(email)
      const refs: GleanOtherRef[] = []
      let isWhole = true
      let ownersUnknown = false
      for (const answer of collections) {
        const { data: project } = projectSchema.safeParse(answer)
        if (!project) {
          isWhole = false
          continue
        }
        const owners = [
          project.creator,
          ...(project.roles ?? []).map(({ role, person }) => (role === 'OWNER' ? person : null)),
        ].filter((person) => !!person)
        const isTheirs = await isAmong(owners, callerEmail)
        if (isTheirs === undefined) ownersUnknown = true
        if (!isTheirs) continue
        refs.push({
          kind: 'project',
          /** A project's ID is a small number, the same in every company's Glean. */
          externalId: `${host}/${project.id}`,
          versionKey: versionOf(project),
          title: project.name ?? 'Untitled project',
          updatedAt: project.updateTime ?? undefined,
          ownedByCaller: true,
        })
      }
      /** One that cannot be told for theirs may have come over before, and is not gone. */
      const coverage = isWhole && !ownersUnknown ? 'full' : 'since'
      return { refs, hasMore: false, coverage, ownersUnknown }
    },

    async read(ref) {
      const id = Number(ref.externalId.split('/').at(-1))
      const { collection: project, error } = await rest.post(
        'getcollection',
        { id, withItems: true },
        readSchema,
        { looksUpItem: true }
      )
      if (error?.errorCode === 'NOT_FOUND') throw new GleanGoneError()
      if (error || project?.id !== id) {
        throw new GleanUnreadableError('unexpected_shape', 'getcollection: collection')
      }
      const items = (project.items ?? []).flatMap((item) => itemSchema.safeParse(item).data ?? [])
      const known = items.filter(({ entry }) => entry.title || entry.url || entry.description)
      const counted = project.itemCount ?? 0
      const given = known.filter(({ isNote }) => !isNote).length
      /** Glean has some and gave none, which says more of the answer than of the project. */
      if (counted > 0 && items.length === 0) throw createGleanTransientError('provider_unavailable')
      return {
        ...ref,
        name: project.name ?? ref.title,
        description: project.description,
        createdAt: project.createTime ?? undefined,
        items: known.map(({ entry }) => entry),
        missing: Math.max(0, counted - given, (project.items ?? []).length - known.length),
      }
    },
  }
}
