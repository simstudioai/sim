/**
 * The import's routes over real PostgreSQL, Redis and storage, with nothing made up but Glean and
 * who is signed in: a person gets from preview to report through them alone, and nobody reaches
 * anything of anyone else's.
 */
import { db } from '@sim/db'
import { auditLog, gleanImportItem } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => vi.stubEnv('USAGE_MONITORING_ENABLED', 'true'))
const storage = vi.hoisted(() => ({ root: '' }))
const wiring = vi.hoisted(() => ({ source: undefined as unknown, kinds: [] as unknown[] }))
const signedIn = vi.hoisted(() => ({ userId: '' }))
vi.mock('@/lib/uploads/core/setup.server', () => ({
  get UPLOAD_DIR_SERVER() {
    return storage.root
  },
}))
vi.mock('@/lib/glean/import/wiring', () => ({ gleanImportWiring: wiring }))
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  getSession: async () => ({ user: { id: signedIn.userId }, session: { id: 'session' } }),
}))

import type { GleanImport, GleanImportItem, GleanImportRun } from '@/lib/api/contracts/glean-import'
import { gleanFileWriter } from '@/lib/glean/import/files/writer'
import {
  addPerson,
  DAY_MS,
  document,
  FakeGlean,
  withGleanFixtures,
} from '@/lib/glean/import/fixtures.test-helpers'
import { importWith } from '@/lib/glean/import/kinds'
import { addMember } from '@/lib/meetings/fixtures.test-helpers'
import * as membersRoute from '@/app/api/organizations/[id]/glean-import/adoption/members/route'
import * as remindersRoute from '@/app/api/organizations/[id]/glean-import/adoption/reminders/route'
import * as adoptionRoute from '@/app/api/organizations/[id]/glean-import/adoption/route'
import * as itemsRoute from '@/app/api/organizations/[id]/glean-import/items/route'
import * as previewRoute from '@/app/api/organizations/[id]/glean-import/preview/route'
import * as reportRoute from '@/app/api/organizations/[id]/glean-import/report/route'
import * as importRoute from '@/app/api/organizations/[id]/glean-import/route'
import * as runRoute from '@/app/api/organizations/[id]/glean-import/runs/[runId]/route'
import * as runsRoute from '@/app/api/organizations/[id]/glean-import/runs/route'
import * as selectionRoute from '@/app/api/organizations/[id]/glean-import/selection/route'
import * as settingsRoute from '@/app/api/organizations/[id]/glean-import/settings/route'
import { GET as exportAdoption } from '@/app/api/organizations/[id]/usage/adoption/export/route'

withGleanFixtures(storage)

let glean: FakeGlean
let person: Awaited<ReturnType<typeof addPerson>>
let admin: string

beforeEach(async () => {
  glean = new FakeGlean()
  wiring.source = glean
  wiring.kinds = [importWith(gleanFileWriter)]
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

async function ok<T>(response: Promise<Response>): Promise<T> {
  const settled = await response
  const text = await settled.text()
  expect(settled.status, text).toBe(200)
  return JSON.parse(text) as T
}

/** Starts a run through its route and watches it through its own until it is over. */
async function follow(started: Promise<Response>, userId = person.userId): Promise<GleanImportRun> {
  const { run } = await ok<{ run: GleanImportRun }>(started)
  return vi.waitFor(
    async () => {
      const current = await ok<{ run: GleanImportRun }>(
        call(userId, runRoute.GET, { params: { runId: run.id } })
      )
      expect(['completed', 'failed']).toContain(current.run.status)
      return current.run
    },
    { timeout: 10_000, interval: 50 }
  )
}

const preview = () => follow(call(person.userId, previewRoute.POST, { method: 'POST' }))
const importAll = () =>
  follow(call(person.userId, runsRoute.POST, { method: 'POST', body: { action: 'import' } }))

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
      available: true,
      connection: 'connected',
      hasPersonalWorkspace: true,
      latestRun: null,
    })
    expect(before.import.kinds.find(({ kind }) => kind === 'memory')?.readable).toBe(false)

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
    const selection = await ok<{ sections: unknown[] }>(
      call(person.userId, selectionRoute.PATCH, {
        method: 'PATCH',
        body: { items: [{ id: items[0].id, selected: false }] },
      })
    )
    expect(selection.sections).toContainEqual({
      section: 'artifact',
      mode: 'all_except_excluded',
      found: 2,
      selected: 1,
    })

    const imported = await importAll()
    expect(imported).toMatchObject({ status: 'completed', trigger: 'manual', error: null })
    const { report } = await ok<{ report: { sections: unknown[]; whatsLeft: unknown[] } }>(
      call(person.userId, reportRoute.GET)
    )
    expect(report.sections).toContainEqual(
      expect.objectContaining({
        section: 'artifact',
        imported: 1,
        destination: { type: 'workspace_folder', id: expect.any(String) },
      })
    )
    expect(report.whatsLeft).toEqual([{ action: 'share_again', count: 1 }])
    const { items: done } = await list('section=artifact&filter=imported')
    expect(done).toMatchObject([{ title: 'Alpha', simObject: { type: 'workspace_file' } }])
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

  it('cannot start until Glean is connected and the import is set up', async () => {
    const start = () => call(person.userId, previewRoute.POST, { method: 'POST' })
    glean.status = 'not_signed_in'
    expect((await start()).status).toBe(409)

    glean.status = 'connected'
    const elsewhere = await addPerson({ settings: false })
    const refused = await call(elsewhere.userId, previewRoute.POST, {
      method: 'POST',
      organizationId: elsewhere.organizationId,
    })
    expect(refused.status).toBe(409)
  })

  it('can still be read once Glean has shut off and its registration is gone', async () => {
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

describe('what is another person’s', () => {
  it('is not found, listed, ticked or retried by a colleague', async () => {
    glean.items = [document('a', { title: 'Private' })]
    const run = await preview()
    const [item] = (await list('section=artifact')).items
    const colleague = await addMember(person.organizationId)
    await follow(call(person.userId, previewRoute.POST, { method: 'POST' }))
    await follow(call(colleague, previewRoute.POST, { method: 'POST' }), colleague)

    const read = await call(colleague, runRoute.GET, { params: { runId: run.id } })
    expect(read.status).toBe(404)
    await ok(
      call(colleague, selectionRoute.PATCH, {
        method: 'PATCH',
        body: { items: [{ id: item.id, selected: false }] },
      })
    )
    const [row] = await db.select().from(gleanImportItem).where(eq(gleanImportItem.id, item.id))
    expect(row.selected).toBe(true)
    const theirs = await list('section=artifact', colleague)
    expect(theirs.items.map(({ id }) => id)).not.toContain(item.id)

    await db
      .update(gleanImportItem)
      .set({ status: 'failed', attempts: 3, handledVersionKey: item.id })
      .where(eq(gleanImportItem.id, item.id))
    await follow(
      call(colleague, runsRoute.POST, {
        method: 'POST',
        body: { action: 'retry', ids: [item.id] },
      }),
      colleague
    )
    const [untouched] = await db
      .select()
      .from(gleanImportItem)
      .where(eq(gleanImportItem.id, item.id))
    expect(untouched).toMatchObject({ status: 'failed', attempts: 3, handledVersionKey: item.id })
  })

  it('is out of reach for someone outside the organization', async () => {
    const stranger = await addPerson()
    for (const handler of [importRoute.GET, reportRoute.GET]) {
      expect((await call(stranger.userId, handler)).status).toBe(404)
    }
  })
})

describe('an admin', () => {
  const settings = (userId: string, body: unknown) =>
    call(userId, settingsRoute.PATCH, { method: 'PATCH', body })

  it('alone sets the date, pauses, and sees who has imported', async () => {
    const requests = [
      () => call(person.userId, settingsRoute.GET),
      () => settings(person.userId, { paused: true }),
      () => call(person.userId, adoptionRoute.GET),
      () => call(person.userId, membersRoute.GET),
      () =>
        call(person.userId, remindersRoute.POST, { method: 'POST', body: { userIds: [admin] } }),
    ]
    for (const request of requests) expect((await request()).status).toBe(403)

    const shutoffAt = new Date(Date.now() + 5 * DAY_MS).toISOString()
    const saved = await ok(settings(admin, { shutoffAt, paused: true }))
    expect(saved).toMatchObject({ settings: { registered: true, shutoffAt, paused: true } })
    expect((await settings(admin, { shutoffAt: new Date(0).toISOString() })).status).toBe(400)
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
})
