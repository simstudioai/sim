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

/** Each takes a request, so a worker that stops early has little to do again. */
const PAGE_SIZE = 20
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
    document: z.object({ title: text, url: text, datasource: text }).nullish(),
    collection: z.object({ name: text }).nullish(),
  })
  .transform(
    ({ itemType, name, description, document, collection, ...item }): GleanProjectEntry => ({
      isNote: itemType === 'TEXT',
      title: name ?? document?.title ?? collection?.name,
      url: item.url ?? document?.url,
      source: document?.datasource ?? (itemType === 'COLLECTION' ? 'COLLECTIONS' : undefined),
      description,
    })
  )
const saysNothing = ({ title, url, description }: GleanProjectEntry) =>
  !title && !url && !description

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
    .filter((entry) => entry.isNote || !saysNothing(entry))
  const pages = known.filter(({ isNote }) => !isNote).length
  return {
    items: known.filter((entry) => !saysNothing(entry)),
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

  /** The projects that are theirs, by ID, and how many more may be. */
  const listTheirs = async () => {
    const [{ email }, { collections }] = await Promise.all([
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
    return { theirs: theirs.sort((a, b) => a.id - b.id), unopened }
  }
  let listing: ReturnType<typeof listTheirs> | undefined

  return {
    requiredTools: [],

    refusal: () => refusalOf(() => rest.post('listcollections', {}, z.unknown())),

    /**
     * Glean lists them all at once, but each is read too, so they are given a page at a time. The
     * cursor is the last one's ID, from which another worker can go on with a listing of its own.
     */
    async discover({ cursor }) {
      if (cursor === undefined) listing = undefined
      listing ??= listTheirs()
      const [host, { theirs, unopened }] = await Promise.all([
        rest.host(),
        listing.catch((error: unknown) => {
          listing = undefined
          throw error
        }),
      ])
      const left = cursor === undefined ? theirs : theirs.filter(({ id }) => id > Number(cursor))
      const page = left.slice(0, PAGE_SIZE)
      const hasMore = left.length > page.length
      /** There was more when the cursor was given, so an answer without any is not believed. */
      const isCutShort = cursor !== undefined && page.length === 0
      const readDetail = createDetailReads()
      const refs = await mapWithConcurrency(
        page,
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
      return {
        refs,
        hasMore,
        nextCursor: hasMore ? String(page[page.length - 1].id) : undefined,
        /** One that may be theirs may have come over before, and is not gone. */
        coverage: unopened > 0 || isCutShort ? 'since' : 'full',
        /** Counted over all pages, so it is said once. */
        unopened: hasMore ? 0 : unopened,
      }
    },

    async read(ref) {
      const [host, id] = ref.externalId.split('/')
      if (host !== (await rest.host())) {
        throw new GleanUnreadableError('unexpected_shape', 'getcollection: another tenant')
      }
      const project = await readProject(Number(id))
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
