/**
 * Go links from Glean to Sim: the real session over HTTP, the real job and writer, and real
 * PostgreSQL and Redis. Only Glean's server and the Sim Links switch are made up.
 */
import { db } from '@sim/db'
import { auditLog, member, simLink, sourceImport, sourceImportItem } from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { and, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const storage = vi.hoisted(() => ({ root: '' }))
const links = vi.hoisted(() => ({ on: true }))
const wiring = vi.hoisted(() => ({ source: undefined as unknown, kinds: [] as unknown[] }))
vi.mock('@/lib/uploads/core/setup.server', () => ({
  get UPLOAD_DIR_SERVER() {
    return storage.root
  },
}))
vi.mock('@/lib/core/config/feature-flags', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/core/config/feature-flags')>()
  return {
    ...actual,
    isFeatureEnabled: async (...args: Parameters<typeof actual.isFeatureEnabled>) =>
      args[0] === 'sim-links' ? links.on : actual.isFeatureEnabled(...args),
  }
})
vi.mock('@/lib/glean/import/wiring', () => ({ gleanImportWiring: wiring }))
vi.mock('@/lib/glean/import/dispatch', () => ({ dispatchRun: async () => {} }))

import { removeUserFromOrganization } from '@/lib/billing/organizations/membership'
import {
  FakeGlean,
  FOR_EVERYONE,
  shortcut,
  toolText,
} from '@/lib/glean/__integration__/fake-glean.test-helpers'
import { getGleanImport } from '@/lib/glean/import/application/person'
import {
  addPerson,
  importOf,
  itemsOf,
  runRow,
  withGleanFixtures,
} from '@/lib/glean/import/fixtures.test-helpers'
import { type GleanKindImport, importWith } from '@/lib/glean/import/kinds'
import type { GleanImportRunTrigger } from '@/lib/glean/import/ledger'
import { revisionOf } from '@/lib/glean/import/links/fields'
import { goLinkWriter } from '@/lib/glean/import/links/writer'
import { listItems } from '@/lib/glean/import/listing'
import { readReport } from '@/lib/glean/import/report'
import { workOnRun } from '@/lib/glean/import/run'
import { startRun } from '@/lib/glean/import/runs'
import { changeSelection } from '@/lib/glean/import/selection'
import type { GleanImportSource } from '@/lib/glean/import/source'
import type { GleanImportPerson } from '@/lib/glean/import/writer'
import { createGleanSession } from '@/lib/glean/session'
import type { GleanGoLinkItem } from '@/lib/glean/types'
import { addMember } from '@/lib/meetings/fixtures.test-helpers'
import {
  createSimLink,
  deleteSimLink,
  resolveSimLink,
  updateSimLink,
} from '@/lib/sim-links/application/use-cases'
import { isSimLinksEnabled } from '@/lib/sim-links/feature-flag'
import type { SimLinkFields } from '@/lib/sim-links/validation'

withGleanFixtures(storage)

const OTHER = 'someone.else@acme.example'

/** The company's Glean: each person has a server of their own, all with the same links. */
let servers: Map<string, FakeGlean>
let shortcuts: Record<string, unknown>[]
let person: GleanImportPerson

const emailOf = ({ userId }: GleanImportPerson) => `${userId}@example.test`

async function gleanOf({ userId }: Pick<GleanImportPerson, 'userId'>): Promise<FakeGlean> {
  const known = servers.get(userId)
  if (known) return known
  const server = new FakeGlean()
  server.overrides.set('memory_schema', () =>
    toolText(`authenticated_user: "(Name: A Person) (Email: ${userId}@example.test)"`)
  )
  await server.start()
  servers.set(userId, server)
  return server
}

const source: GleanImportSource = {
  isRegistered: async () => true,
  connection: async () => 'connected',
  async open({ userId }, signal) {
    const server = await gleanOf({ userId })
    server.shortcuts = shortcuts
    const token = async () => ({
      accessToken: server.token,
      grantedScopes: ['mcp', 'shortcuts'],
      backendOrigin: server.origin,
      mcpServerUrl: `${server.origin}/mcp/default`,
    })
    const session = createGleanSession({
      tokens: { getToken: token, refreshToken: token },
      userId,
      signal,
      scope: 'person',
    })
    return { session, host: new URL(server.origin).host, close: session.close }
  },
}

const linksKind = importWith(goLinkWriter, { isAvailable: isSimLinksEnabled })

beforeEach(async () => {
  servers = new Map()
  shortcuts = []
  links.on = true
  wiring.source = source
  wiring.kinds = [linksKind]
  person = await addPerson({ withWorkspace: false })
})
afterEach(async () => {
  await Promise.all([...servers.values()].map((server) => server.stop()))
})

async function runFor(
  who: GleanImportPerson,
  trigger: GleanImportRunTrigger = 'manual',
  itemIds?: string[]
) {
  const { run } = await startRun(who, trigger, { itemIds })
  await workOnRun(run.id)
  return runRow(run.id)
}

/** An unlisted link the person made in Glean. */
const own = (
  id: number,
  alias: string,
  values: Record<string, unknown> = {},
  creator: GleanImportPerson = person
) => shortcut(id, alias, emailOf(creator), { unlisted: true, ...FOR_EVERYONE, ...values })

const simLinks = async ({ organizationId } = person) => {
  const rows = await db.select().from(simLink).where(eq(simLink.organizationId, organizationId))
  return Object.fromEntries(rows.map((row) => [row.name, row]))
}

/** The person's items by the link's ID in Glean. */
const items = async (who = person) =>
  Object.fromEntries(
    Object.entries(await itemsOf(who)).map(([id, item]) => [Number(id.split('/')[1]), item])
  )

const fields = (name: string, values: Partial<SimLinkFields> = {}): SimLinkFields => ({
  name,
  url: `https://made.by.hand.example/${name}`,
  defaultUrl: null,
  description: null,
  unlisted: false,
  restrictEdit: false,
  ...values,
})

const as = (userId: string) => createSessionPrincipal({ userId })

const makeLink = (userId: string, values: SimLinkFields) =>
  createSimLink.execute({
    principal: as(userId),
    input: { organizationId: person.organizationId, ...values },
  })

const editLink = (userId: string, linkId: string, values: SimLinkFields) =>
  updateSimLink.execute({
    principal: as(userId),
    input: { organizationId: person.organizationId, linkId, ...values },
  })

const dropLink = (userId: string, linkId: string) =>
  deleteSimLink.execute({
    principal: as(userId),
    input: { organizationId: person.organizationId, linkId },
  })

const opens = async (name: string, values: string[] = []) => {
  const target = await resolveSimLink.execute({
    principal: as(person.userId),
    input: { organizationId: person.organizationId, name, values, query: '' },
  })
  return target.kind === 'redirect' ? target.url : target.kind
}

/** Deletes the person's import records, as happens some time after they leave. */
const forgetImport = () => db.delete(sourceImport).where(eq(sourceImport.userId, person.userId))

describe('the first time', () => {
  it('brings each sort of link, and each opens where it did in Glean', async () => {
    shortcuts = [
      own(1, 'Hand-Book', { destinationUrl: 'https://wiki.example/book?a=1#top' }),
      own(2, 'ticket', {
        urlTemplate: 'https://jira.example/browse/{*}',
        destinationUrl: 'https://jira.example/all',
      }),
      own(3, 'search', { urlTemplate: 'https://find.example/{*}/x', destinationUrl: '' }),
      own(4, 'closed', { roles: undefined, description: 'For a few' }),
    ]
    const run = await runFor(person)

    expect(run).toMatchObject({ status: 'completed', error: null })
    expect(run.counts).toMatchObject({ go_link: { found: 4, imported: 4, failed: 0, skipped: 0 } })
    expect(await opens('handbook')).toBe('https://wiki.example/book?a=1#top')
    expect(await opens('ticket')).toBe('https://jira.example/all')
    expect(await opens('ticket', ['AB-1'])).toBe('https://jira.example/browse/AB-1')
    expect(await opens('search')).toBe('missing_values')
    expect(await opens('search', ['q'])).toBe('https://find.example/q/x')
    expect(await opens('closed')).toBe('https://wiki.acme.example/4')

    const made = await simLinks()
    expect(made['Hand-Book']).toMatchObject({
      createdBy: person.userId,
      unlisted: true,
      restrictEdit: false,
      createdAt: new Date('2025-04-01T08:00:00Z'),
    })
    expect(made.closed).toMatchObject({ restrictEdit: true, description: 'For a few' })
    const audits = await db.select().from(auditLog).where(eq(auditLog.actorId, person.userId))
    expect(
      audits.filter(({ action }) => action === 'sim_link.created').map((row) => row.resourceName)
    ).toEqual(expect.arrayContaining(['sim/Hand-Book', 'sim/ticket', 'sim/search', 'sim/closed']))
  })

  it('refuses what Sim does not allow with its reason, and leaves out only what it can do without', async () => {
    shortcuts = [
      own(1, 'x'.repeat(65)),
      own(2, 'files', { destinationUrl: 'ftp://files.example/a' }),
      own(3, 'domain', { urlTemplate: 'https://{*}.example/' }),
      own(4, 'astray', {
        urlTemplate: 'https://a.example/{*}',
        destinationUrl: 'https://b.example/',
      }),
      own(5, 'wordy', { description: 'w'.repeat(501) }),
      own(6, 'in-glean', { destinationUrl: 'https://app.glean.com/library/1' }),
    ]
    await runFor(person)

    const found = await items()
    expect(found[1]).toMatchObject({ status: 'failed', reason: 'rejected' })
    expect(found[1].detail).toBe('Name: Use at most 64 characters')
    expect(found[2]).toMatchObject({
      status: 'failed',
      detail: expect.stringMatching(/^Destination/),
    })
    expect(found[3]).toMatchObject({ status: 'failed', reason: 'rejected' })
    expect([4, 5, 6].map((id) => [found[id].status, found[id].notes])).toEqual([
      ['imported', ['default_left_out']],
      ['imported', ['description_cut']],
      ['imported', ['glean_links']],
    ])
    const made = await simLinks()
    expect(made.astray.defaultUrl).toBeNull()
    expect(made.wordy.description).toHaveLength(500)
  })

  it('never lists, counts or writes a listed link, even one the person made', async () => {
    shortcuts = [
      own(1, 'listed', { unlisted: undefined }),
      shortcut(2, 'theirs', OTHER, { unlisted: true }),
      own(3, 'ours'),
    ]
    const run = await runFor(person)
    expect(Object.keys(await items())).toEqual(['3'])
    expect(run.counts).toMatchObject({ go_link: { found: 1, imported: 1, notImportable: 0 } })
    expect(Object.keys(await simLinks())).toEqual(['ours'])
  })

  it('refuses a listed link, or another’s, should one ever reach the writer', async () => {
    const item: GleanGoLinkItem = {
      kind: 'go_link',
      externalId: 'host/1',
      versionKey: '1',
      title: 'go/plan',
      alias: 'plan',
      destinationUrl: 'https://wiki.example/',
      ownedByCaller: true,
      unlisted: true,
      editableByEveryone: true,
    }
    const write = (values: Partial<GleanGoLinkItem>) =>
      db.transaction((tx) =>
        goLinkWriter.write(tx, {
          person,
          ledgerItemId: 'item',
          item: { ...item, ...values },
          prior: null,
          destinations: {},
          staged: undefined,
        })
      )
    const refused = { outcome: 'skipped', reason: 'not_owned' }
    expect(await write({ unlisted: false })).toEqual(refused)
    expect(await write({ ownedByCaller: false })).toEqual(refused)
    expect(await simLinks()).toEqual({})
  })

  it('writes nothing in a preview', async () => {
    shortcuts = [own(1, 'plan')]
    await runFor(person, 'preview')
    expect(await simLinks()).toEqual({})
  })
})

describe('a name that is taken', () => {
  it('is the same link when it leads to the same place, whatever its case and punctuation', async () => {
    const colleague = await addMember(person.organizationId)
    await makeLink(colleague, fields('Q4.Goals', { url: 'https://wiki.acme.example/1' }))
    await makeLink(colleague, fields('roadmap'))
    shortcuts = [own(1, 'q4-goals'), own(2, 'road-map')]
    await runFor(person)

    const found = await items()
    expect(found[1]).toMatchObject({
      status: 'skipped',
      reason: 'already_in_sim',
      simObjectId: null,
    })
    expect(found[2]).toMatchObject({
      status: 'skipped',
      reason: 'name_conflict',
      simObjectId: null,
    })
    expect(Object.keys(await simLinks()).sort()).toEqual(['Q4.Goals', 'roadmap'])
  })

  it('is another link when only its default destination differs', async () => {
    const url = 'https://jira.example/{*}'
    await makeLink(person.userId, fields('jira', { url, defaultUrl: 'https://jira.example/a' }))
    shortcuts = [own(1, 'jira', { urlTemplate: url, destinationUrl: 'https://jira.example/b' })]
    await runFor(person)
    expect((await items())[1].reason).toBe('name_conflict')
  })

  it('tells nothing of the link that has it, which may be someone’s unlisted one', async () => {
    const colleague = await addMember(person.organizationId)
    const { id } = await makeLink(
      colleague,
      fields('Pay.Review', { url: 'https://secret.example/pay', unlisted: true })
    )
    shortcuts = [own(1, 'payreview')]
    const run = await runFor(person)

    const said = JSON.stringify([
      await items(),
      run,
      await importOf(person),
      await readReport(person),
      await listItems(person, { section: 'go_link' }),
    ])
    expect(said).toContain('name_conflict')
    for (const secret of [id, 'Pay.Review', 'secret.example', colleague]) {
      expect(said).not.toContain(secret)
    }
  })

  it('never has anything to do with another organization', async () => {
    const elsewhere = await addPerson({ withWorkspace: false })
    shortcuts = [own(1, 'same', {}, elsewhere), own(2, 'same')]
    await runFor(elsewhere)
    await runFor(person)
    expect((await items())[2]).toMatchObject({ status: 'imported' })
    expect((await simLinks(elsewhere)).same.createdBy).toBe(elsewhere.userId)
  })

  it('goes to one of two people who bring it at the same moment', async () => {
    const colleague = { ...person, userId: await addMember(person.organizationId) }
    shortcuts = [own(1, 'race'), own(2, 'race', {}, colleague)]
    await Promise.all([runFor(person), runFor(colleague)])

    const outcomes = [(await items())[1], (await items(colleague))[2]]
    expect(outcomes.map(({ status }) => status).sort()).toEqual(['imported', 'skipped'])
    expect(outcomes.find(({ status }) => status === 'skipped')?.reason).toBe('name_conflict')
    expect(Object.keys(await simLinks())).toEqual(['race'])
  })

  it('waits for someone who is just making it by hand, and then leaves it to them', async () => {
    const inserted = createDeferred<void>()
    const commit = createDeferred<void>()
    const byHand = db.transaction(async (tx) => {
      await tx.insert(simLink).values({
        id: `by-hand-${person.userId}`,
        organizationId: person.organizationId,
        normalizedName: 'plan',
        createdBy: person.userId,
        ...fields('plan'),
      })
      inserted.resolve()
      await commit.promise
    })
    await inserted.promise
    shortcuts = [own(1, 'plan')]
    const running = runFor(person)
    await vi.waitFor(async () => {
      const [{ count }] = await db.execute<{ count: number }>(
        `SELECT count(*)::int AS count FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE 'insert into "sim_link"%' AND datname = current_database()`
      )
      expect(count).toBe(1)
    })
    commit.resolve()
    await byHand
    await running
    expect((await items())[1].reason).toBe('name_conflict')
  })

  it('can be tried again once it is free, and no other link that was left out can', async () => {
    const colleague = await addMember(person.organizationId)
    const taken = await makeLink(colleague, fields('plan'))
    await makeLink(colleague, fields('same', { url: 'https://wiki.acme.example/2' }))
    shortcuts = [own(1, 'plan'), own(2, 'same'), own(3, 'fine')]
    await runFor(person)
    const listed = await items()

    const section = (await readReport(person)).sections.find((row) => row.section === 'go_link')
    expect(section).toMatchObject({ skipped: 2, failed: 0, retryable: 1 })

    const shown = await listItems(person, { section: 'go_link' })
    expect(shown.data.filter(({ retryable }) => retryable).map(({ title }) => title)).toEqual([
      'go/plan',
    ])

    await dropLink(colleague, taken.id)
    await runFor(
      person,
      'retry',
      [1, 2, 3].map((id) => listed[id].id)
    )
    const after = await items()
    expect(after[1]).toMatchObject({ status: 'imported', reason: null })
    expect(after[2]).toMatchObject({ status: 'skipped', reason: 'already_in_sim' })
    expect(after[2].settledRunId).not.toBe(after[1].settledRunId)
    expect(after[3].settledRunId).toBe(listed[3].settledRunId)
  })
})

describe('a later run', () => {
  const bringOne = async (values: Record<string, unknown> = {}) => {
    shortcuts = [own(1, 'plan', values)]
    await runFor(person)
    return (await simLinks()).plan
  }

  it('updates a link changed in Glean, rename included, and records what it left', async () => {
    const before = await bringOne()
    shortcuts = [own(1, 'the-plan', { destinationUrl: 'https://new.example/' })]
    await runFor(person)

    const after = (await simLinks())['the-plan']
    expect(after).toMatchObject({ id: before.id, url: 'https://new.example/' })
    expect((await items())[1]).toMatchObject({
      status: 'imported',
      reason: null,
      simRevision: revisionOf(after),
    })
    shortcuts = [own(1, 'the-plan', { destinationUrl: 'https://newer.example/' })]
    await runFor(person)
    expect((await simLinks())['the-plan'].url).toBe('https://newer.example/')
  })

  it('writes nothing for a change Sim has no place for', async () => {
    const before = await bringOne({ description: 'd'.repeat(600) })
    shortcuts = [own(1, 'plan', { description: 'd'.repeat(700) })]
    await runFor(person)
    expect((await simLinks()).plan).toEqual(before)
    expect((await items())[1]).toMatchObject({ status: 'imported', reason: null })
  })

  it('leaves a link anyone edited in Sim as they made it', async () => {
    const { id } = await bringOne()
    const colleague = await addMember(person.organizationId)
    await editLink(colleague, id, fields('plan', { description: 'Mine now', unlisted: true }))
    shortcuts = [own(1, 'plan', { destinationUrl: 'https://new.example/' })]
    await runFor(person)
    expect((await simLinks()).plan).toMatchObject({ description: 'Mine now' })
    expect((await items())[1]).toMatchObject({ status: 'imported', reason: 'edited_in_sim' })
  })

  it('does not take a visit for an edit', async () => {
    await bringOne()
    await opens('plan')
    shortcuts = [own(1, 'plan', { destinationUrl: 'https://new.example/' })]
    await runFor(person)
    expect((await simLinks()).plan.url).toBe('https://new.example/')
  })

  it('never brings back a link deleted in Sim', async () => {
    const { id } = await bringOne()
    await dropLink(person.userId, id)
    shortcuts = [own(1, 'plan', { destinationUrl: 'https://new.example/' })]
    await runFor(person)
    expect(await simLinks()).toEqual({})
    expect((await items())[1].status).toBe('deleted_in_sim')
  })

  it('keeps the old link when its new name is taken, and renames it once the name is free', async () => {
    const before = await bringOne()
    const taken = await makeLink(person.userId, fields('goals'))
    shortcuts = [own(1, 'go-als', { destinationUrl: 'https://new.example/' })]
    const run = await runFor(person)
    expect(run.status).toBe('completed')
    expect((await simLinks()).plan).toEqual(before)
    expect((await items())[1]).toMatchObject({ status: 'imported', reason: 'name_conflict' })

    await dropLink(person.userId, taken.id)
    await runFor(person, 'retry')
    expect((await simLinks())['go-als']).toMatchObject({
      id: before.id,
      url: 'https://new.example/',
    })
    expect((await items())[1]).toMatchObject({ status: 'imported', reason: null })
  })

  it('keeps the link when Glean’s new version is one Sim refuses', async () => {
    const before = await bringOne()
    shortcuts = [own(1, 'not allowed')]
    await runFor(person)
    expect((await simLinks()).plan).toEqual(before)
    expect((await items())[1]).toMatchObject({ status: 'imported', reason: 'rejected' })
  })

  it('keeps a link that was deleted in Glean', async () => {
    const before = await bringOne()
    shortcuts = [own(2, 'another')]
    await runFor(person)
    expect((await simLinks()).plan).toEqual(before)
    expect((await items())[1].goneAt).not.toBeNull()
  })

  it('stops following a link that everyone can now find in Glean', async () => {
    const before = await bringOne()
    shortcuts = [
      own(1, 'renamed', { unlisted: undefined, destinationUrl: 'https://new.example/' }),
      own(2, 'another'),
    ]
    await runFor(person)
    expect((await simLinks()).plan).toEqual(before)
    expect((await items())[1].goneAt).not.toBeNull()
  })

  it('marks nothing gone, and loses nothing, when a listing fails halfway', async () => {
    shortcuts = Array.from({ length: 150 }, (_, index) => own(index + 1, `n${index + 1}`))
    await runFor(person)
    const server = await gleanOf(person)
    server.shortcutsPage = (cursor) =>
      cursor ? { shortcuts: [], meta: { hasNextPage: true } } : undefined
    const run = await runFor(person)
    expect(run).toMatchObject({ status: 'failed', error: 'glean_unavailable' })
    const found = Object.values(await items())
    expect(found).toHaveLength(150)
    expect(found.every(({ goneAt, status }) => goneAt === null && status === 'imported')).toBe(true)
  })
})

it('finishes without links where Glean does not let them be read', async () => {
  shortcuts = [own(1, 'plan')]
  ;(await gleanOf(person)).shortcutsStatus = 403
  expect(await runFor(person)).toMatchObject({ status: 'completed', error: null })
  expect(await items()).toEqual({})
})

describe('someone who leaves', () => {
  async function leave(who = person) {
    const [row] = await db
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.organizationId, who.organizationId), eq(member.userId, who.userId)))
    const result = await removeUserFromOrganization({
      ...who,
      memberId: row.id,
      skipBillingLogic: true,
      onError: 'throw',
    })
    expect(result.success).toBe(true)
  }
  const rejoin = () =>
    db.insert(member).values({ id: `again-${person.userId}`, ...person, role: 'member' })

  it('gets nothing written after they left, and what came over goes to an owner', async () => {
    const owner = await addMember(person.organizationId, 'owner')
    shortcuts = Array.from({ length: 30 }, (_, index) => own(index + 1, `n${index + 1}`))
    let written = 0
    const leaving: GleanKindImport = {
      ...linksKind,
      async prepare(input) {
        if (++written === 20) await leave()
        return linksKind.prepare(input)
      },
    }
    wiring.kinds = [leaving]
    const run = await runFor(person)

    expect(run.status).toBe('canceled')
    const made = Object.values(await simLinks())
    expect(made.length).toBeGreaterThan(0)
    expect(made.length).toBeLessThan(30)
    expect(new Set(made.map(({ createdBy }) => createdBy))).toEqual(new Set([owner]))
  })

  it('finds their links left alone when they come back, with or without their records', async () => {
    const owner = await addMember(person.organizationId, 'owner')
    shortcuts = [own(1, 'plan')]
    await runFor(person)
    await leave()
    await rejoin()
    shortcuts = [own(1, 'plan', { destinationUrl: 'https://new.example/' })]
    await runFor(person)
    expect((await items())[1]).toMatchObject({ status: 'imported', reason: 'edited_in_sim' })

    await forgetImport()
    await runFor(person)
    expect((await items())[1]).toMatchObject({ status: 'skipped', reason: 'name_conflict' })
    expect((await simLinks()).plan).toMatchObject({
      createdBy: owner,
      url: 'https://wiki.acme.example/1',
    })
  })
})

it('never takes over a link the person made by hand, even one that is the same', async () => {
  await makeLink(
    person.userId,
    fields('plan', { url: 'https://wiki.acme.example/1', unlisted: true })
  )
  shortcuts = [own(1, 'plan')]
  await runFor(person)
  expect((await items())[1]).toMatchObject({ reason: 'already_in_sim', simObjectId: null })
})

describe('Sim Links turned off', () => {
  it('lists and writes nothing', async () => {
    links.on = false
    shortcuts = [own(1, 'plan')]
    await runFor(person)
    expect(await items()).toEqual({})
    expect(await simLinks()).toEqual({})
  })

  it('leaves links out of what the person is told they can import', async () => {
    const kinds = async () => {
      const { organizationId, userId } = person
      const found = await getGleanImport.execute({
        principal: as(userId),
        input: { organizationId },
      })
      return found.kinds.filter(({ kind }) => kind === 'go_link')
    }
    expect(await kinds()).toEqual([{ kind: 'go_link', readable: true, reason: null }])
    links.on = false
    expect(await kinds()).toEqual([])
  })

  it('in the middle leaves the rest due, and they come once it is on again', async () => {
    shortcuts = Array.from({ length: 30 }, (_, index) => own(index + 1, `n${index + 1}`))
    let prepared = 0
    wiring.kinds = [
      {
        ...linksKind,
        async prepare(input) {
          if (++prepared === 2) links.on = false
          return linksKind.prepare(input)
        },
      } satisfies GleanKindImport,
    ]
    await runFor(person)
    const made = Object.keys(await simLinks()).length
    expect(made).toBeGreaterThan(0)
    expect(made).toBeLessThan(30)
    links.on = true
    await runFor(person)
    expect(Object.keys(await simLinks())).toHaveLength(30)
  })
})

it('keeps the links of two Glean tenants apart, though their IDs are the same', async () => {
  shortcuts = [own(1, 'first')]
  await runFor(person, 'preview')
  await changeSelection(person, { sections: [{ section: 'go_link', mode: 'only_selected' }] })
  const listed = await items()
  await changeSelection(person, { items: [{ id: listed[1].id, selected: true }] })
  /** The same person, signed in to another tenant: a server at another address. */
  await (await gleanOf(person)).stop()
  servers.delete(person.userId)
  shortcuts = [own(1, 'second')]
  await runFor(person)
  expect(await simLinks()).toEqual({})
})

it('reads the links again each time another worker takes the run up', async () => {
  shortcuts = Array.from({ length: 60 }, (_, index) => own(index + 1, `n${index + 1}`))
  const { run } = await startRun(person, 'manual')
  for (let slice = 0; slice < 200; slice++) {
    if ((await workOnRun(run.id, { budgetMs: 1 })).next === 'nothing') break
  }
  expect((await runRow(run.id)).status).toBe('completed')
  expect(Object.keys(await simLinks())).toHaveLength(60)
  const found = await db
    .select({ goneAt: sourceImportItem.goneAt })
    .from(sourceImportItem)
    .innerJoin(sourceImport, eq(sourceImport.id, sourceImportItem.importId))
    .where(eq(sourceImport.userId, person.userId))
  expect(found.every(({ goneAt }) => goneAt === null)).toBe(true)
})
