import { sha256Hex } from '@sim/security/hash'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { normalizeEmail } from '@sim/utils/string'
import { z } from 'zod'
import {
  createGleanTransientError,
  GleanGoneError,
  GleanUnreadableError,
  unlessWithheld,
} from '@/lib/glean/errors'
import type { OwnGleanId } from '@/lib/glean/own-id'
import { createDetailReads, refusalOf } from '@/lib/glean/readers/details'
import type { GleanReader } from '@/lib/glean/readers/reader'
import type { GleanRest } from '@/lib/glean/rest'
import type { GleanOtherRef, GleanPerson, GleanProjectEntry } from '@/lib/glean/types'

const DETAIL_CONCURRENCY = 3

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

type ProjectAnswer = NonNullable<z.output<typeof readSchema>['collection']>

/** What is in a project, as far as it can be made out. */
function contentsOf({ items, itemCount }: ProjectAnswer) {
  const given = items ?? []
  const known = given
    .flatMap((item) => itemSchema.safeParse(item).data ?? [])
    .filter(({ isNote, entry }) => isNote || entry.title || entry.url || entry.description)
  const pages = known.filter(({ isNote }) => !isNote).length
  return {
    items: known
      .map(({ entry }) => entry)
      .filter(({ title, url, description }) => title || url || description),
    missing: Math.max(0, (itemCount ?? 0) - pages, given.length - known.length),
  }
}

const digest = (...values: unknown[]) =>
  sha256Hex(JSON.stringify(values.map((value) => value ?? null)))

/** Changes when something in the project does, which Glean's date need not show. */
const contentsVersionOf = (answer: ProjectAnswer) => digest(contentsOf(answer))

/** The listed facts, then what is in it, where that could be read. */
const versionOf = (
  { name, description, updateTime, itemCount }: Project,
  answer: ProjectAnswer | undefined
) =>
  [digest(name, description, updateTime, itemCount), answer && contentsVersionOf(answer)]
    .filter(Boolean)
    .join(' ')

/**
 * Reads the projects the person owns. Glean lists every project the person can see, all at once,
 * and the others are dropped as they arrive.
 */
export function createProjectReader(
  rest: GleanRest,
  caller: () => Promise<GleanPerson>,
  ownId: () => Promise<OwnGleanId>
): GleanReader<'project'> {
  /** Whether one of these is the person; undefined when that cannot be told. */
  const isAmong = async (
    people: readonly Person[],
    callerEmail: string,
    findId: () => Promise<string | null | undefined>
  ) => {
    if (people.some(({ email }) => email === callerEmail)) return true
    const nameless = people.filter(({ email }) => !email)
    if (nameless.length === 0) return people.length > 0 ? false : undefined
    const personId = await findId()
    if (!personId) return undefined
    if (nameless.some(({ id }) => id === personId)) return true
    return nameless.every(({ id }) => id) ? false : undefined
  }

  const readProject = async (id: number): Promise<ProjectAnswer> => {
    const { collection, error } = await rest.post(
      'getcollection',
      { id, withItems: true },
      readSchema,
      { looksUpItem: true }
    )
    if (error?.errorCode === 'NOT_FOUND') throw new GleanGoneError()
    if (error || collection?.id !== id) {
      throw new GleanUnreadableError('unexpected_shape', 'getcollection: collection')
    }
    return collection
  }

  return {
    requiredTools: [],

    refusal: () => refusalOf(() => rest.post('listcollections', {}, z.unknown())),

    async discover() {
      const [host, { email }, { collections }] = await Promise.all([
        rest.host(),
        caller(),
        rest.post('listcollections', { includeRoles: true }, listSchema),
      ])
      const callerEmail = normalizeEmail(email)
      /** It takes requests of its own, so it is looked for once, and only if someone has no email. */
      let personId: Promise<string | null | undefined> | undefined
      const findId = () => {
        personId ??= unlessWithheld(ownId).then(({ value }) => value?.personId)
        return personId
      }
      const readDetail = createDetailReads()
      const theirs: Project[] = []
      let unopened = 0
      for (const answer of collections) {
        const { data: project } = projectSchema.safeParse(answer)
        if (!project) {
          unopened++
          continue
        }
        const owners = (project.roles ?? []).filter(({ role }) => role === 'OWNER')
        /** Whoever made it may have handed it on. */
        const people = owners.length > 0 ? owners.map(({ person }) => person) : [project.creator]
        const named = people.filter((person) => !!person)
        const isNamed = await isAmong(named, callerEmail, findId)
        /** A group that owns it may have the person in it. */
        const isTheirs = isNamed || (named.length === people.length ? isNamed : undefined)
        if (isTheirs) theirs.push(project)
        if (isTheirs === undefined) unopened++
      }
      const refs = await mapWithConcurrency(
        theirs,
        DETAIL_CONCURRENCY,
        async (project): Promise<GleanOtherRef> => ({
          kind: 'project',
          /** A project's ID is a small number, the same in every company's Glean. */
          externalId: `${host}/${project.id}`,
          versionKey: versionOf(project, await readDetail(() => readProject(project.id))),
          title: project.name ?? 'Untitled project',
          updatedAt: project.updateTime ?? undefined,
          ownedByCaller: true,
        })
      )
      /** One that may be theirs may have come over before, and is not gone. */
      return { refs, hasMore: false, coverage: unopened > 0 ? 'since' : 'full', unopened }
    },

    async read(ref) {
      const project = await readProject(Number(ref.externalId.split('/').at(-1)))
      const contents = contentsOf(project)
      /** The listed version is what gets recorded, so less than that had would stay for good. */
      const listed = ref.versionKey.split(' ')[1]
      if (contents.missing > 0 && listed && listed !== contentsVersionOf(project)) {
        throw createGleanTransientError('provider_unavailable')
      }
      /** Glean has some and gave none, which would be an empty index in place of a full one. */
      if (project.itemCount && !project.items?.length) {
        throw new GleanUnreadableError('unexpected_shape', 'getcollection: items')
      }
      return {
        ...ref,
        ...contents,
        name: project.name ?? ref.title,
        description: project.description,
        createdAt: project.createTime ?? undefined,
      }
    },
  }
}
