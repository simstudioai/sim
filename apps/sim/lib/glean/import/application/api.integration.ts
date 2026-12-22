/**
 * The import's routes over real PostgreSQL, Redis and storage, with nothing made up but Glean and
 * who is signed in: a person gets from preview to report through them alone, and nobody reaches
 * anything of anyone else's.
 */
import { db } from '@sim/db'
import {
  auditLog,
  folder,
  organization,
  permissions,
  simLink,
  sourceImportItem,
  workspaceFiles,
} from '@sim/db/schema'
import { uploadsSetupMock } from '@sim/testing/mocks/uploads-setup.mock'
import { generateId } from '@sim/utils/id'
import { and, eq } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => vi.stubEnv('USAGE_MONITORING_ENABLED', 'true'))
const wiring = vi.hoisted(() => ({ source: undefined as unknown, kinds: [] as unknown[] }))
const signedIn = vi.hoisted(() => ({ userId: '' }))
const search = vi.hoisted(() => ({ on: true }))
vi.mock('@/lib/uploads/core/setup.server', () => uploadsSetupMock)
vi.mock('@/lib/glean/import/wiring', () => ({ gleanImportWiring: wiring }))
vi.mock('@/lib/knowledge/access/availability', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/knowledge/access/availability')>()
  return {
    ...actual,
    isKnowledgeMemberAccessAvailable: async (
      ...args: Parameters<typeof actual.isKnowledgeMemberAccessAvailable>
    ) => search.on && actual.isKnowledgeMemberAccessAvailable(...args),
  }
})
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  getSession: async () => ({ user: { id: signedIn.userId }, session: { id: 'session' } }),
}))

import type { GleanImport, GleanImportItem, GleanImportRun } from '@/lib/api/contracts/glean-import'
import { agentFileWriter } from '@/lib/glean/import/files/agent-writer'
import { artifactFileWriter } from '@/lib/glean/import/files/artifact-writer'
import {
  addPerson,
  DAY_MS,
  document,
  editFile,
  FakeGlean,
  filesIn,
  importOf,
  itemsOf,
  withGleanFixtures,
} from '@/lib/glean/import/fixtures.test-helpers'
import { importWith } from '@/lib/glean/import/kinds'
import { GLEAN_IMPORT_SECTIONS } from '@/lib/glean/import/ledger'
import type { GleanReport } from '@/lib/glean/import/report'
import type { GleanMeetingItem } from '@/lib/glean/types'
import { addMeeting, addMember, backdate } from '@/lib/meetings/fixtures.test-helpers'
import * as membersRoute from '@/app/api/organizations/[id]/glean-import/adoption/members/route'
import * as remindersRoute from '@/app/api/organizations/[id]/glean-import/adoption/reminders/route'
import * as adoptionRoute from '@/app/api/organizations/[id]/glean-import/adoption/route'
import * as itemRoute from '@/app/api/organizations/[id]/glean-import/items/[itemId]/route'
import * as itemsRoute from '@/app/api/organizations/[id]/glean-import/items/route'
import * as reportRoute from '@/app/api/organizations/[id]/glean-import/report/route'
import * as importRoute from '@/app/api/organizations/[id]/glean-import/route'
import * as runsRoute from '@/app/api/organizations/[id]/glean-import/runs/route'
import * as selectionRoute from '@/app/api/organizations/[id]/glean-import/selection/route'
import * as settingsRoute from '@/app/api/organizations/[id]/glean-import/settings/route'
import { GET as exportAdoption } from '@/app/api/organizations/[id]/usage/adoption/export/route'

withGleanFixtures()

let glean: FakeGlean
let person: Awaited<ReturnType<typeof addPerson>>
let admin: string

beforeEach(async () => {
  search.on = true
  glean = new FakeGlean()
  wiring.source = glean
  wiring.kinds = [importWith(artifactFileWriter)]
  person = await addPerson()
  admin = await addMember(person.organizationId, 'owner')
})

type Handler = (
  request: NextRequest,
  context: { params: Promise<never> }
) => Promise<Response> | Response

async function call(
  userId: string,
  handler: unknown,
  {
    method = 'GET',
    body,
    query = '',
    params = {},
    organizationId = person.organizationId,
  }: {
    method?: string
    body?: unknown
    query?: string
    params?: Record<string, string>
    organizationId?: string
  } = {}
) {
  signedIn.userId = userId
  const request = new NextRequest(`http://localhost:3000/api/test${query}`, {
    method,
    ...(body !== undefined && {
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    }),
  })
  const params_ = Promise.resolve({ id: organizationId, ...params }) as Promise<never>
  return (handler as Handler)(request, { params: params_ })
}

async function ok<T>(response: Promise<Response>, status = 200): Promise<T> {
  const settled = await response
  const text = await settled.text()
  expect(settled.status, text).toBe(status)
  return JSON.parse(text) as T
}

/** Starts a run through its route and watches it as the page does until it is over. */
async function follow(started: Promise<Response>, userId = person.userId): Promise<GleanImportRun> {
  const { run } = await ok<{ run: GleanImportRun }>(started, 202)
  return vi.waitFor(
    async () => {
      const { latestRun } = (await ok<{ import: GleanImport }>(call(userId, importRoute.GET)))
        .import
      if (latestRun?.id !== run.id) throw new Error('Another run has taken its place')
      expect(['completed', 'failed']).toContain(latestRun.status)
      return latestRun
    },
    { timeout: 10_000, interval: 50 }
  )
}

const start = (userId: string, body: unknown, organizationId = person.organizationId) =>
  call(userId, runsRoute.POST, { method: 'POST', body, organizationId })
const preview = (userId = person.userId) => follow(start(userId, { action: 'preview' }), userId)
const importAll = () => follow(start(person.userId, { action: 'import' }))

const list = (query: string, userId = person.userId) =>
  ok<{ items: GleanImportItem[]; nextCursor: string | null }>(
    call(userId, itemsRoute.GET, { query: `?${query}` })
  )

describe('a person’s import, from start to report', () => {
  it('previews without writing, brings what was picked, and reports it', async () => {
    glean.items = [
      document('a', { title: 'Alpha' }),
      document('b', { title: 'Beta' }),
      document('c', { title: 'Shared', ownedByCaller: false }),
    ]
    const before = await ok<{ import: GleanImport }>(call(person.userId, importRoute.GET))
    expect(before.import).toMatchObject({
      enabled: true,
      connection: 'connected',
      personalWorkspaceId: expect.any(String),
      latestRun: null,
    })
    expect(before.import.kinds).toEqual([{ kind: 'artifact', readable: true, reason: null }])

    const previewed = await preview()
    expect(previewed.sections).toContainEqual(
      expect.objectContaining({ section: 'artifact', found: 2, selected: 2, imported: 0 })
    )
    expect(previewed.sections).toContainEqual(
      expect.objectContaining({ section: 'shared_artifact', found: 1, selected: 0 })
    )
    expect(glean.reads).toEqual([])

    const { items } = await list('section=artifact&search=bet')
    expect(items.map(({ title }) => title)).toEqual(['Beta'])
    await ok(
      call(person.userId, selectionRoute.PATCH, {
        method: 'PATCH',
        body: { items: [{ id: items[0].id, selected: false }] },
      })
    )

    const imported = await importAll()
    expect(imported).toMatchObject({ status: 'completed', trigger: 'manual', error: null })
    const { report } = await ok<{ report: { sections: unknown[]; whatsLeft: unknown[] } }>(
      call(person.userId, reportRoute.GET)
    )
    expect(report.sections).toContainEqual(
      expect.objectContaining({
        section: 'artifact',
        found: 2,
        selected: 1,
        imported: 1,
        mode: 'all_except_excluded',
        destination: {
          type: 'workspace_folder',
          id: expect.any(String),
          workspaceId: person.workspaceId,
        },
      })
    )
    expect(report.whatsLeft).toEqual([{ action: 'share_again', count: 1 }])
    const { items: done } = await list('section=artifact&search=alpha')
    expect(done).toMatchObject([
      { title: 'Alpha', status: 'imported', simObject: { type: 'workspace_file' } },
    ])
    const audited = await db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(and(eq(auditLog.actorId, person.userId), eq(auditLog.action, 'glean_import.started')))
    expect(audited).toHaveLength(1)
  })

  it('pages through every item once, newest first, though many share a time', async () => {
    const [older, newer] = [new Date(Date.now() - DAY_MS), new Date()]
    glean.items = Array.from({ length: 120 }, (_, index) =>
      document(`item-${index}`, {
        updatedAt: index % 2 ? newer : older,
        title: index % 2 ? 'Newer' : 'Older',
      })
    )
    await preview()

    const seen: GleanImportItem[] = []
    let cursor: string | null = null
    do {
      const page: Awaited<ReturnType<typeof list>> = await list(
        `section=artifact${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
      )
      seen.push(...page.items)
      cursor = page.nextCursor
    } while (cursor)

    expect(new Set(seen.map(({ id }) => id)).size).toBe(120)
    expect(seen.map(({ title }) => title)).toEqual([
      ...Array<string>(60).fill('Newer'),
      ...Array<string>(60).fill('Older'),
    ])
  })

  it('shows and changes nothing of a kind the person no longer has', async () => {
    glean.items = [document('a')]
    await preview()
    const { items } = await list('section=artifact')
    expect(items).toHaveLength(1)
    wiring.kinds = [importWith(artifactFileWriter, { isAvailable: async () => false })]

    expect(await list('section=artifact')).toEqual({ items: [], nextCursor: null })
    const changes = [
      { sections: [{ section: 'artifact', mode: 'only_selected' }] },
      { items: [{ id: items[0].id, selected: false }] },
    ]
    for (const body of changes) {
      const refused = await call(person.userId, selectionRoute.PATCH, { method: 'PATCH', body })
      expect(refused.status).toBe(404)
    }
    expect(Object.values(await itemsOf(person))).toMatchObject([{ selected: true }])
  })

  it('cannot start until Glean is connected and the import is turned on', async () => {
    const asked = { action: 'preview' }
    glean.status = 'not_signed_in'
    expect((await start(person.userId, asked)).status).toBe(409)

    glean.status = 'connected'
    const elsewhere = await addPerson({ settings: false })
    const refused = await start(elsewhere.userId, asked, elsewhere.organizationId)
    expect(refused.status).toBe(409)
  })

  it('can still be read once the person’s Glean is gone', async () => {
    glean.items = [document('a')]
    await preview()
    await importAll()
    glean.status = 'not_registered'

    const { report } = await ok<{ report: { sections: unknown[] } }>(
      call(person.userId, reportRoute.GET)
    )

    expect(report.sections).toContainEqual(expect.objectContaining({ imported: 1 }))
  })
})

describe('the report', () => {
  const section = async (name: string) => {
    const { report } = await ok<{ report: { sections: GleanReport['sections'] } }>(
      call(person.userId, reportRoute.GET)
    )
    return report.sections.find(({ section }) => section === name)
  }

  it('counts and lists what Glean changed that an edit in Sim held back', async () => {
    const [kept, plain] = [document('kept'), document('plain')]
    glean.items = [kept, plain]
    await importAll()
    expect(await section('artifact')).toMatchObject({ keptSimEdit: 0 })
    const files = await filesIn(person.workspaceId)
    const edited = files.find(({ name }) => name === 'Document kept.md')
    if (!edited || !person.workspaceId) throw new Error('The document did not come over')
    await editFile(person, person.workspaceId, edited.id, 'my words')

    glean.items = [document('kept', { body: 'newer' }), document('plain', { body: 'newer' })]
    await importAll()

    expect(await section('artifact')).toMatchObject({
      imported: 2,
      keptSimEdit: 1,
    })
    const { items } = await list('section=artifact&filter=kept_sim_edit')
    expect(items).toMatchObject([
      { title: 'Document kept', reason: 'edited_in_sim', conflictObjectId: expect.any(String) },
    ])

    // A later attempt that has to wait replaces the reason, and the change is still not applied.
    await db
      .update(sourceImportItem)
      .set({ reason: 'rate_limited' })
      .where(eq(sourceImportItem.id, items[0].id))
    expect(await section('artifact')).toMatchObject({ keptSimEdit: 1 })
    await db
      .update(sourceImportItem)
      .set({ status: 'deleted_in_sim', reason: null })
      .where(eq(sourceImportItem.id, items[0].id))
    const setDeleted = (deletedAt: Date | null) =>
      db
        .update(workspaceFiles)
        .set({ deletedAt })
        .where(eq(workspaceFiles.id, items[0].simObject?.id ?? ''))
    await setDeleted(new Date())
    expect(await section('artifact')).toMatchObject({ keptSimEdit: 0 })
    await setDeleted(null)
    expect(await section('artifact'), 'restored').toMatchObject({ keptSimEdit: 1 })
  })

  it('takes an agent off a list for its own person and nobody else', async () => {
    wiring.kinds = [importWith(agentFileWriter)]
    glean.items = [
      {
        kind: 'agent',
        externalId: 'a',
        versionKey: '1',
        title: 'Helper',
        ownedByCaller: true,
        current: { skills: [], dependencies: [], toolsets: [], subagents: [] },
        neverPublished: false,
        draftRefused: false,
        leftOut: [],
      },
    ]
    await importAll()
    const left = async () =>
      (await ok<{ report: GleanReport }>(call(person.userId, reportRoute.GET))).report.whatsLeft
    const { items } = await list('section=agent&filter=export_agent')
    expect(items).toMatchObject([{ title: 'Helper', notes: ['instructions_missing'] }])
    const [{ id: itemId, version }] = items
    const done = (userId: string, completedStep: string, seen = version) =>
      call(userId, itemRoute.PATCH, {
        method: 'PATCH',
        params: { itemId },
        body: { completedStep, version: seen },
      })

    /** With an import of their own, which has an agent too. */
    const other = await addMember(person.organizationId)
    await preview(other)
    for (const userId of [other, admin]) {
      expect((await done(userId, 'export_agent')).status).toBe(404)
    }
    expect((await done(person.userId, 'share_again')).status).toBe(400)
    expect((await done(person.userId, 'export_agent', 'an older one')).status).toBe(409)
    expect(await left()).toEqual([{ action: 'export_agent', count: 1 }])

    await ok(done(person.userId, 'export_agent'))
    expect(await left()).toEqual([{ action: 'rebuild_agent', count: 1 }])
    const listed = await list('section=agent&filter=rebuild_agent')
    expect(listed.items, 'what is done is not one of its notes').toMatchObject([
      { notes: ['instructions_missing'] },
    ])
  })

  it('leaves out what Glean stopped listing before it came over, and keeps what did', async () => {
    glean.items = ['First', 'Second', 'Third'].map((title) => document(title, { title }))
    await preview()
    const { items } = await list('section=artifact&search=First')
    const tick = (selected: boolean) =>
      ok(
        call(person.userId, selectionRoute.PATCH, {
          method: 'PATCH',
          body: { items: items.map(({ id }) => ({ id, selected })) },
        })
      )
    glean.remove('Third')
    await preview()
    const two = { found: 2, selected: 2 }
    expect(await section('artifact')).toMatchObject({ ...two, tickable: 2, tickableSelected: 2 })
    expect((await list('section=artifact')).items).toHaveLength(2)
    await tick(false)
    expect(await section('artifact')).toMatchObject({ found: 2, selected: 1 })
    await tick(true)
    expect(await section('artifact')).toMatchObject(two)

    await importAll()
    glean.remove('Second')
    await preview()
    expect(await section('artifact')).toMatchObject({ ...two, imported: 2 })
    expect((await list('section=artifact')).items).toHaveLength(2)

    glean.items.push(document('Third', { title: 'Third' }))
    await preview()
    expect(await section('artifact'), 'listed again').toMatchObject({ found: 3, selected: 3 })
  })

  it('counts what was picked and has yet to come over, whatever else already has', async () => {
    const pick = async (title: string, selected: boolean) => {
      const { items } = await list(`section=artifact&search=${title}`)
      await ok(
        call(person.userId, selectionRoute.PATCH, {
          method: 'PATCH',
          body: { items: items.map(({ id }) => ({ id, selected })) },
        })
      )
    }
    glean.items = ['First', 'Second', 'Third'].map((title) => document(title, { title }))
    await preview()
    await pick('Second', false)
    await pick('Third', false)
    expect(await section('artifact')).toMatchObject({ notSynced: 1 })
    await importAll()
    expect(await section('artifact')).toMatchObject({ imported: 1, notSynced: 0 })

    await pick('First', false)
    await pick('Second', true)
    expect(await section('artifact')).toMatchObject({ selected: 1, imported: 1, notSynced: 1 })

    glean.remove('Second')
    await preview()
    expect(await section('artifact'), 'gone from Glean').toMatchObject({
      selected: 0,
      notSynced: 0,
    })
  })

  it('has every section, so one with nothing in it can be turned off beforehand', async () => {
    await preview()
    const { report } = await ok<{ report: { sections: GleanReport['sections'] } }>(
      call(person.userId, reportRoute.GET)
    )
    expect(report.sections.map(({ section }) => section)).toEqual([...GLEAN_IMPORT_SECTIONS])
    expect(await section('artifact')).toMatchObject({
      found: 0,
      tickable: 0,
      mode: 'all_except_excluded',
      destination: null,
    })

    await ok(
      call(person.userId, selectionRoute.PATCH, {
        method: 'PATCH',
        body: { sections: [{ section: 'artifact', mode: 'only_selected' }] },
      })
    )
    expect(await section('artifact')).toMatchObject({ found: 0, mode: 'only_selected' })
    glean.items = [document('later')]
    await preview()
    expect(await section('artifact')).toMatchObject({ found: 1, selected: 0 })
  })

  it('turns a section off with its last tick, and not before', async () => {
    const change = (body: unknown) =>
      ok(call(person.userId, selectionRoute.PATCH, { method: 'PATCH', body }))
    const untick = (ids: string[]) => change({ items: ids.map((id) => ({ id, selected: false })) })
    glean.items = [document('a'), document('b'), document('c')]
    await preview()
    const [a, b, c] = (await list('section=artifact')).items.map(({ id }) => id)

    await untick([a, b])
    expect(await section('artifact')).toMatchObject({ mode: 'all_except_excluded', selected: 1 })
    await untick([c])
    expect(await section('artifact')).toMatchObject({ mode: 'only_selected', selected: 0 })
    expect(await section('meeting')).toMatchObject({ mode: 'all_except_excluded' })

    glean.items = [...glean.items, document('new')]
    await preview()
    expect(await section('artifact'), 'what is new stays out').toMatchObject({ selected: 0 })

    await change({ sections: [{ section: 'artifact', mode: 'all_except_excluded' }] })
    await change({
      items: [
        ...(await list('section=artifact')).items.map(({ id }) => ({ id, selected: id === a })),
      ],
    })
    expect(await section('artifact'), 'one is still ticked').toMatchObject({
      mode: 'all_except_excluded',
      selected: 1,
    })

    await change({
      sections: [{ section: 'artifact', mode: 'all_except_excluded' }],
      items: (await list('section=artifact')).items.map(({ id }) => ({ id, selected: false })),
    })
    expect(await section('artifact'), 'the request says what it wants').toMatchObject({
      mode: 'all_except_excluded',
      selected: 0,
    })
  })

  it('counts what a section tick would pick, what is picked and here, and what a retry would try', async () => {
    const theirs: GleanMeetingItem = {
      kind: 'meeting',
      externalId: 'notes',
      versionKey: 'v1',
      title: 'Theirs',
      ownedByCaller: false,
      parts: { notes: { externalId: 'notes', versionKey: 'v1', markdown: 'Text' } },
      attendees: [],
    }
    wiring.kinds = [
      importWith({
        kind: 'meeting',
        write: async () => ({ outcome: 'skipped', reason: 'not_owned' }),
      }),
      importWith(artifactFileWriter),
    ]
    glean.items = [
      theirs,
      {
        ...theirs,
        externalId: 'own',
        title: 'Own',
        ownedByCaller: true,
        parts: { notes: { externalId: 'own', versionKey: 'v1', markdown: 'Text' } },
      },
      document('a'),
      document('b'),
    ]
    await preview()
    const tick = (id: string, selected: boolean) =>
      ok(
        call(person.userId, selectionRoute.PATCH, {
          method: 'PATCH',
          body: { items: [{ id, selected }] },
        })
      )
    expect(await section('meeting')).toMatchObject({
      found: 2,
      selected: 1,
      tickable: 1,
      tickableSelected: 1,
    })
    for (const { id, title } of (await list('section=meeting')).items) {
      await tick(id, title === 'Theirs')
    }
    expect(await section('meeting'), 'only someone else’s is picked').toMatchObject({
      selected: 1,
      tickable: 1,
      tickableSelected: 0,
    })

    const [a, b] = (await list('section=artifact')).items.map(({ id }) => id)
    await tick(b, false)
    await importAll()
    await tick(b, true)
    await tick(a, false)
    expect(await section('artifact')).toMatchObject({
      tickable: 2,
      selected: 1,
      imported: 1,
      importedSelected: 0,
    })

    const fail = (values: Partial<typeof sourceImportItem.$inferInsert>) =>
      db
        .update(sourceImportItem)
        .set({ status: 'failed', selected: true, goneAt: null, ...values })
        .where(eq(sourceImportItem.id, b))
    await fail({})
    expect(await section('artifact')).toMatchObject({
      failed: 1,
      retryable: 1,
      retryableLeftOut: 1,
      retryableInPart: 0,
    })
    await fail({ reason: 'too_large' })
    expect(await section('artifact')).toMatchObject({ failed: 1, retryable: 0 })
    await fail({ reason: null, selected: false })
    expect(await section('artifact')).toMatchObject({ failed: 1, retryable: 0 })
    await fail({ goneAt: new Date() })
    expect(await section('artifact')).toMatchObject({ failed: 0, retryable: 0 })
  })

  it('starts nothing new after the last untick, also of one Glean has dropped since', async () => {
    glean.items = [document('only')]
    await preview()
    const { items } = await list('section=artifact')
    await db
      .update(sourceImportItem)
      .set({ goneAt: new Date() })
      .where(eq(sourceImportItem.id, items[0].id))

    await ok(
      call(person.userId, selectionRoute.PATCH, {
        method: 'PATCH',
        body: { items: [{ id: items[0].id, selected: false }] },
      })
    )

    expect(await section('artifact')).toMatchObject({ mode: 'only_selected' })
  })

  it('says how new items start, as the person last chose', async () => {
    glean.items = [document('mine'), document('theirs', { ownedByCaller: false })]
    await preview()
    expect(await section('artifact')).toMatchObject({ mode: 'all_except_excluded' })
    expect(await section('shared_artifact')).toMatchObject({ mode: 'only_selected' })

    await ok(
      call(person.userId, selectionRoute.PATCH, {
        method: 'PATCH',
        body: { sections: [{ section: 'artifact', mode: 'only_selected' }] },
      })
    )

    expect(await section('artifact')).toMatchObject({ mode: 'only_selected' })
  })

  it('names the folder and its workspace only while the folder is there and the person can open it', async () => {
    glean.items = [document('a')]
    await importAll()
    const destination = (await section('artifact'))?.destination
    if (!destination?.id || !person.workspaceId) throw new Error('It landed nowhere')
    expect(destination.workspaceId).toBe(person.workspaceId)
    const noLink = { destination: { type: 'workspace_folder', id: null, workspaceId: null } }

    await db.update(folder).set({ deletedAt: new Date() }).where(eq(folder.id, destination.id))
    expect(await section('artifact'), 'deleted').toMatchObject(noLink)
    await db.update(folder).set({ deletedAt: null }).where(eq(folder.id, destination.id))

    const access = and(
      eq(permissions.entityId, person.workspaceId),
      eq(permissions.userId, person.userId)
    )
    const [grant] = await db.delete(permissions).where(access).returning()
    expect(await section('artifact'), 'access taken away').toMatchObject(noLink)
    await db.insert(permissions).values(grant)
    expect((await section('artifact'))?.destination).toEqual(destination)
  })
})

describe('what is another person’s', () => {
  it('is not listed, ticked or retried by a colleague', async () => {
    glean.items = [document('a', { title: 'Private' })]
    await preview()
    const [item] = (await list('section=artifact')).items
    const colleague = await addMember(person.organizationId)
    await preview(colleague)

    await ok(
      call(colleague, selectionRoute.PATCH, {
        method: 'PATCH',
        body: { items: [{ id: item.id, selected: false }] },
      })
    )
    const [row] = await db.select().from(sourceImportItem).where(eq(sourceImportItem.id, item.id))
    expect(row.selected).toBe(true)
    const theirs = await list('section=artifact', colleague)
    expect(theirs.items.map(({ id }) => id)).not.toContain(item.id)

    await db
      .update(sourceImportItem)
      .set({ status: 'failed', attempts: 3, handledVersionKey: item.id })
      .where(eq(sourceImportItem.id, item.id))
    await follow(start(colleague, { action: 'retry', itemIds: [item.id] }), colleague)
    const [untouched] = await db
      .select()
      .from(sourceImportItem)
      .where(eq(sourceImportItem.id, item.id))
    expect(untouched).toMatchObject({ status: 'failed', attempts: 3, handledVersionKey: item.id })
  })

  it('is out of reach for someone outside the organization', async () => {
    const stranger = await addPerson()
    for (const handler of [importRoute.GET, reportRoute.GET]) {
      expect((await call(stranger.userId, handler)).status).toBe(404)
    }
  })
})

describe('what the person deleted in Sim', () => {
  it('is not told as imported, before any import notices it, until they restore it', async () => {
    glean.items = ['a', 'b', 'c'].map((id) => document(id))
    await preview()
    await importAll()
    const { a } = await itemsOf(person)
    const artifacts = async () => {
      const { report } = await ok<{ report: { sections: GleanReport['sections'] } }>(
        call(person.userId, reportRoute.GET)
      )
      return report.sections.find(({ section }) => section === 'artifact')
    }
    const statuses = async () =>
      Object.fromEntries(
        (await list('section=artifact')).items.map(({ title, status }) => [title, status])
      )
    const others = { 'Document b': 'imported', 'Document c': 'imported' }
    const setDeleted = (deletedAt: Date | null) =>
      db
        .update(workspaceFiles)
        .set({ deletedAt })
        .where(eq(workspaceFiles.id, a.simObjectId ?? ''))
    expect(await artifacts()).toMatchObject({ imported: 3, importedSelected: 3, deletedInSim: 0 })

    await setDeleted(new Date())
    expect(await artifacts()).toMatchObject({
      selected: 3,
      imported: 2,
      importedSelected: 2,
      deletedInSim: 1,
    })
    expect(await statuses()).toEqual({ 'Document a': 'deleted_in_sim', ...others })

    await db
      .update(sourceImportItem)
      .set({ status: 'deleted_in_sim' })
      .where(eq(sourceImportItem.id, a.id))
    expect(await artifacts(), 'noticed by an import').toMatchObject({
      imported: 2,
      deletedInSim: 1,
    })
    await db.update(sourceImportItem).set({ selected: false }).where(eq(sourceImportItem.id, a.id))
    expect(await artifacts(), 'not picked any more').toMatchObject({ imported: 2, deletedInSim: 0 })

    await setDeleted(null)
    expect(await artifacts()).toMatchObject({ imported: 3, importedSelected: 2, deletedInSim: 0 })
    expect(await statuses()).toEqual({ 'Document a': 'imported', ...others })
  })

  it('is looked up among meetings and links too', async () => {
    await preview()
    const { id: importId } = await importOf(person)
    const { organizationId, userId } = person
    const meetingIds = [await addMeeting(person), await addMeeting(person)]
    await backdate(meetingIds[0], { deletedAt: new Date() })
    const linkId = generateId()
    const name = { name: linkId, normalizedName: linkId, url: 'https://example.test/' }
    await db.insert(simLink).values({ id: linkId, organizationId, createdBy: userId, ...name })
    const record = (
      kind: 'meeting' | 'go_link',
      simObjectType: 'meeting' | 'sim_link',
      simObjectId: string
    ): typeof sourceImportItem.$inferInsert => ({
      id: generateId(),
      importId,
      kind,
      section: kind,
      externalId: simObjectId,
      ...(kind === 'meeting' && { summaryExternalId: simObjectId }),
      versionKey: '1',
      handledVersionKey: '1',
      title: simObjectId,
      ownedByCaller: true,
      selected: true,
      status: 'imported',
      simObjectType,
      simObjectId,
      simRevision: '1',
      sortAt: new Date(),
    })
    await db
      .insert(sourceImportItem)
      .values([
        ...meetingIds.map((id) => record('meeting', 'meeting', id)),
        record('go_link', 'sim_link', linkId),
        record('go_link', 'sim_link', generateId()),
      ])

    const { report } = await ok<{ report: { sections: GleanReport['sections'] } }>(
      call(person.userId, reportRoute.GET)
    )
    for (const section of ['meeting', 'go_link']) {
      expect(report.sections).toContainEqual(
        expect.objectContaining({ section, imported: 1, deletedInSim: 1 })
      )
    }
  })
})

describe('an admin', () => {
  const settings = (userId: string, body: unknown) =>
    call(userId, settingsRoute.PATCH, { method: 'PATCH', body })

  it('alone turns it on and off, sets how often it runs, and sees who has imported', async () => {
    const requests = [
      () => call(person.userId, settingsRoute.GET),
      () => settings(person.userId, { enabled: false }),
      () => call(person.userId, adoptionRoute.GET),
      () => call(person.userId, membersRoute.GET),
      () => call(person.userId, remindersRoute.POST, { method: 'POST' }),
    ]
    for (const request of requests) expect((await request()).status).toBe(403)

    const weekly = { enabled: false, syncIntervalMinutes: 7 * 24 * 60 }
    expect(await ok(settings(admin, weekly))).toEqual({
      settings: { registered: true, personalWorkspacesEnabled: false, ...weekly },
    })
    expect(await ok(call(person.userId, importRoute.GET))).toMatchObject({ import: weekly })
    expect((await start(person.userId, { action: 'preview' })).status).toBe(409)
    expect((await settings(admin, { syncIntervalMinutes: 60 })).status, 'too often').toBe(400)
  })

  it('cannot remind anyone while Glean is not set up, and can see that it is not', async () => {
    const remind = () => call(admin, remindersRoute.POST, { method: 'POST' })

    glean.status = 'not_registered'
    expect(await ok(call(admin, adoptionRoute.GET))).toMatchObject({
      adoption: { enabled: true, registered: false },
    })
    expect((await remind()).status).toBe(409)

    glean.status = 'connected'
    expect(await ok(call(admin, adoptionRoute.GET))).toMatchObject({
      adoption: { registered: true },
    })
    expect(await ok(remind())).toMatchObject({ reminded: 2 })
  })

  it('can tell personal workspaces being turned off from one still being made, as a person can', async () => {
    const turn = (memberWorkspacesEnabled: boolean) =>
      db
        .update(organization)
        .set({ memberWorkspacesEnabled })
        .where(eq(organization.id, person.organizationId))
    for (const personalWorkspacesEnabled of [true, false]) {
      await turn(personalWorkspacesEnabled)
      const both = { settings: { personalWorkspacesEnabled } }
      expect(await ok(call(admin, settingsRoute.GET))).toMatchObject(both)
      expect(await ok(settings(admin, { enabled: true }))).toMatchObject(both)
      expect(await ok(call(person.userId, importRoute.GET))).toMatchObject({
        import: { personalWorkspaceId: expect.any(String), personalWorkspacesEnabled },
      })
    }
  })

  it('sees counts that match what came over, and never a title', async () => {
    glean.items = [document('a', { title: 'Very private' }), document('b')]
    await preview()
    await importAll()

    const adoption = await call(admin, adoptionRoute.GET).then((response) => response.text())
    const members = await call(admin, membersRoute.GET).then((response) => response.text())
    const csv = await call(admin, exportAdoption, { query: '?preset=30d' }).then((response) =>
      response.text()
    )

    expect(JSON.parse(adoption).adoption).toMatchObject({ members: 2, connected: 1, imported: 1 })
    const list = JSON.parse(members).members as { userId: string }[]
    expect(list.find(({ userId }) => userId === person.userId)).toMatchObject({
      state: 'imported',
      importedCount: 2,
      failedCount: 0,
      keepImporting: true,
    })
    expect(list.find(({ userId }) => userId === admin)).toMatchObject({ state: 'not_started' })
    expect(csv.split('\n').find((line) => line.includes(person.userId))).toMatch(/Imported,.*,2,0$/)
    for (const text of [adoption, members, csv]) expect(text).not.toContain('Very private')
  })

  it('finds nothing of it in the export where the page shows nothing either', async () => {
    const header = async () => {
      const csv = await (await call(admin, exportAdoption, { query: '?preset=30d' })).text()
      return csv.split('\n')[0]
    }
    expect(await header()).toContain('Glean import')
    await ok(settings(admin, { enabled: false }))
    expect(await header(), 'off, and nobody has begun').not.toContain('Glean import')

    await ok(settings(admin, { enabled: true }))
    await importAll()
    await ok(settings(admin, { enabled: false }))
    expect(await header(), 'off, and someone has').toContain('Glean import')
    search.on = false
    expect(await header(), 'without Sim Search').not.toContain('Glean import')
  })
})
