/**
 * The organization's listed go links, through the admin routes: the real session over HTTP, the real
 * engine and writer, and real PostgreSQL and Redis. Only Glean's server, the Sim Links switch and
 * who is signed in are made up.
 */
import { db } from '@sim/db'
import {
  auditLog,
  member,
  type SourceImportScope,
  simLink,
  sourceImport,
  sourceImportItem,
  sourceImportRun,
  user,
} from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const storage = vi.hoisted(() => ({ root: '' }))
const links = vi.hoisted(() => ({ on: true }))
const signedIn = vi.hoisted(() => ({ userId: '' }))
const wiring = vi.hoisted(() => ({
  source: undefined as unknown,
  kinds: [] as unknown[],
  organizationKinds: [] as unknown[],
}))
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
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  getSession: async () => ({ user: { id: signedIn.userId }, session: { id: 'session' } }),
}))

import type { z } from 'zod'
import type {
  GleanOrganizationRun,
  getGleanOrganizationImportContract,
  listGleanOrganizationItemsContract,
  listGleanOrganizationResultsContract,
} from '@/lib/api/contracts/glean-import'
import { removeUserFromOrganization } from '@/lib/billing/organizations/membership'
import {
  FakeGlean,
  FOR_EVERYONE,
  shortcut,
} from '@/lib/glean/__integration__/fake-glean.test-helpers'
import type { GleanImportActor } from '@/lib/glean/import/conditions'
import { addPerson, importOf, withGleanFixtures } from '@/lib/glean/import/fixtures.test-helpers'
import { type GleanKindImport, importWith } from '@/lib/glean/import/kinds'
import { organizationLinkKind } from '@/lib/glean/import/links/organization-writer'
import { goLinkWriter } from '@/lib/glean/import/links/writer'
import { readProgress } from '@/lib/glean/import/progress'
import { workOnRun } from '@/lib/glean/import/run'
import { startRun } from '@/lib/glean/import/runs'
import { saveSettings } from '@/lib/glean/import/settings'
import type { GleanConnection, GleanImportSource } from '@/lib/glean/import/source'
import { createGleanSession } from '@/lib/glean/session'
import { addMember } from '@/lib/meetings/fixtures.test-helpers'
import * as itemsRoute from '@/app/api/organizations/[id]/glean-import/organization/items/route'
import * as listingRoute from '@/app/api/organizations/[id]/glean-import/organization/listing/route'
import * as resultsRoute from '@/app/api/organizations/[id]/glean-import/organization/results/route'
import * as stateRoute from '@/app/api/organizations/[id]/glean-import/organization/route'
import * as runsRoute from '@/app/api/organizations/[id]/glean-import/organization/runs/route'

withGleanFixtures(storage)

type State = z.output<typeof getGleanOrganizationImportContract.response.schema>
type Items = z.output<typeof listGleanOrganizationItemsContract.response.schema>
type Results = z.output<typeof listGleanOrganizationResultsContract.response.schema>

const GONE_PERSON = 'left.long.ago@example.test'

let glean: FakeGlean
/** How the source hands on whose import it opens Glean for. */
let opensAs: (scope: GleanImportActor['scope']) => SourceImportScope
let connection: GleanConnection
let organizationId: string
let admin: string
let colleague: string

const source: GleanImportSource = {
  isRegistered: async () => true,
  connection: async () => connection,
  async open({ userId, scope }, signal) {
    const token = async () => ({
      accessToken: glean.token,
      grantedScopes: ['mcp', 'shortcuts'],
      backendOrigin: glean.origin,
      mcpServerUrl: `${glean.origin}/mcp/default`,
    })
    const session = createGleanSession({
      tokens: { getToken: token, refreshToken: token },
      userId,
      signal,
      scope: opensAs(scope),
    })
    return { session, host: new URL(glean.origin).host, close: session.close }
  },
}

const setRole = (userId: string, role: string) =>
  db
    .update(member)
    .set({ role })
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))

async function addAdmin(): Promise<string> {
  const userId = await addMember(organizationId)
  await setRole(userId, 'admin')
  return userId
}

beforeEach(async () => {
  await db.delete(sourceImport)
  glean = new FakeGlean()
  await glean.start()
  links.on = true
  opensAs = (scope) => scope ?? 'person'
  connection = 'connected'
  wiring.source = source
  wiring.kinds = [importWith(goLinkWriter)]
  wiring.organizationKinds = [organizationLinkKind]
  ;({ organizationId } = await addPerson({ withWorkspace: false }))
  await addMember(organizationId, 'owner')
  admin = await addAdmin()
  colleague = await addMember(organizationId)
})
afterEach(() => glean.stop())

const emailOf = (userId: string) => `${userId}@example.test`
const nameOf = (userId: string) => ({ userId, name: `Person ${userId}` })
const actor = (userId: string): GleanImportActor => ({
  organizationId,
  userId,
  scope: 'organization',
})

async function call(
  userId: string,
  handler: unknown,
  { body, query = '', method = 'GET' }: { body?: unknown; query?: string; method?: string } = {}
): Promise<Response> {
  signedIn.userId = userId
  const request = new NextRequest(`http://localhost:3000/api/test${query}`, {
    method,
    ...(body !== undefined && {
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    }),
  })
  return (handler as (request: NextRequest, context: unknown) => Promise<Response>)(request, {
    params: Promise.resolve({ id: organizationId }),
  })
}

async function ok<T>(response: Promise<Response>): Promise<T> {
  const settled = await response
  const text = await settled.text()
  expect(settled.status, text).toBe(200)
  return JSON.parse(text) as T
}

const state = (userId = admin) => ok<State>(call(userId, stateRoute.GET))
const toAdd = async (userId = admin) =>
  (await ok<Items>(call(userId, itemsRoute.GET, { query: '?section=go_link' }))).items
const results = async (userId = admin) =>
  (await ok<Results>(call(userId, resultsRoute.GET, { query: '?section=go_link' }))).items

async function look(userId = admin): Promise<string> {
  const { run } = await ok<{ run: GleanOrganizationRun }>(
    call(userId, listingRoute.POST, { method: 'POST' })
  )
  await workOnRun(run.id)
  return run.id
}

const confirm = (
  listing: string,
  items: { id: string; selected: boolean }[] = [],
  userId = admin
) => call(userId, runsRoute.POST, { method: 'POST', body: { listing, items } })

/** Looks, confirms everything but what is named, and works the import to its end. */
async function bring({
  without = [],
  userId = admin,
}: {
  without?: string[]
  userId?: string
} = {}) {
  const listing = await look(userId)
  const unticked = (await toAdd(userId))
    .filter(({ name }) => without.includes(name))
    .map(({ id }) => ({ id, selected: false }))
  const { run } = await ok<{ run: GleanOrganizationRun }>(confirm(listing, unticked, userId))
  await workOnRun(run.id)
  return run
}

const simLinks = async () => {
  const rows = await db.select().from(simLink).where(eq(simLink.organizationId, organizationId))
  return Object.fromEntries(rows.map((row) => [row.name, row]))
}

const addSimLink = (name: string, values: Partial<typeof simLink.$inferInsert> = {}) =>
  db.insert(simLink).values({
    id: `${name}-${organizationId}`,
    organizationId,
    name,
    normalizedName: name.replace(/[^a-z0-9]/g, ''),
    url: `https://by.hand.example/${name}`,
    createdBy: colleague,
    ...values,
  })

async function leave(userId: string) {
  const [{ id: memberId }] = await db
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.userId, userId), eq(member.organizationId, organizationId)))
  const result = await removeUserFromOrganization({
    organizationId,
    userId,
    memberId,
    skipBillingLogic: true,
    onError: 'throw',
  })
  expect(result.success).toBe(true)
}

const byName = <T extends { name: string }>(rows: T[]) =>
  Object.fromEntries(rows.map((row) => [row.name, row]))

describe('what an admin sees and confirms', () => {
  it('shows each link with its owner before anything is written, then brings what stayed ticked', async () => {
    const template = 'https://jira.example/browse/{*}'
    const long = `https://jira.example/${'ü'.repeat(900)}`
    glean.shortcuts = [
      shortcut(1, 'handbook', emailOf(colleague).toUpperCase(), FOR_EVERYONE),
      shortcut(2, 'old', GONE_PERSON),
      shortcut(3, 'nobodys', null),
      shortcut(4, 'ticket', emailOf(admin), { urlTemplate: template, destinationUrl: long }),
      shortcut(5, 'unwanted', null),
    ]
    expect(await state()).toEqual({
      blocked: null,
      run: null,
      last: null,
      listing: null,
      listingError: null,
    })
    const listing = await look()
    expect(await state()).toMatchObject({ run: null, last: null, listing })
    expect(await simLinks()).toEqual({})

    const offered = byName(await toAdd())
    expect(Object.keys(offered)).toHaveLength(5)
    expect(offered['go/handbook']).toMatchObject({
      url: 'https://wiki.acme.example/1',
      owner: nameOf(colleague),
      selected: true,
      isInSim: false,
      problem: null,
    })
    expect([offered['go/old'].owner, offered['go/nobodys'].owner]).toEqual([null, null])
    expect(offered['go/ticket']).toMatchObject({
      url: template,
      owner: nameOf(admin),
    })

    const unticked = [{ id: offered['go/unwanted'].id, selected: false }]
    const { run } = await ok<{ run: GleanOrganizationRun }>(confirm(listing, unticked))
    expect(run).toMatchObject({ action: 'import', status: 'queued', startedBy: nameOf(admin) })
    expect((await state()).run?.id).toBe(run.id)
    await workOnRun(run.id)

    const made = await simLinks()
    expect(Object.keys(made).sort()).toEqual(['handbook', 'nobodys', 'old', 'ticket'])
    expect(made.handbook).toMatchObject({
      createdBy: colleague,
      unlisted: false,
      restrictEdit: false,
    })
    expect(made.old).toMatchObject({ createdBy: admin, restrictEdit: true })
    expect(made.ticket).toMatchObject({ createdBy: admin, url: template, defaultUrl: long })

    const after = await state(await addAdmin())
    expect(after).toMatchObject({
      run: null,
      listing: run.id,
      last: {
        id: run.id,
        status: 'completed',
        error: null,
        startedBy: nameOf(admin),
        total: 4,
        done: 4,
        outcomes: [{ outcome: 'brought', count: 4 }],
      },
    })
    expect(byName(await results())['go/handbook']).toMatchObject({
      outcome: 'brought',
      owner: nameOf(colleague),
    })
    expect((await toAdd()).map(({ name, selected }) => [name, selected])).toEqual([
      ['go/unwanted', false],
    ])
  })

  it('names the admin in the audit log, and the owner beside them', async () => {
    glean.shortcuts = [shortcut(1, 'handbook', emailOf(colleague))]
    await bring()
    const [entry] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, 'sim_link.created'), eq(auditLog.actorId, admin)))
    expect(entry.metadata).toMatchObject({ ownerId: colleague, organizationId })
  })

  it('never has anything of an unlisted link, not even a count', async () => {
    glean.shortcuts = [
      shortcut(1, 'open', null),
      shortcut(2, 'hush', emailOf(admin), { unlisted: true, description: 'hush-words' }),
      shortcut(3, 'hush-too', GONE_PERSON, { unlisted: true, ...FOR_EVERYONE }),
    ]
    await bring()
    const said = JSON.stringify([
      await state(),
      await toAdd(),
      await results(),
      await db.select().from(sourceImport),
      await db.select().from(sourceImportItem),
      await db.select().from(sourceImportRun),
      await simLinks(),
    ])
    expect(said).not.toContain('hush')
    expect(said).not.toContain(GONE_PERSON)
    expect((await state()).last?.outcomes).toEqual([{ outcome: 'brought', count: 1 }])
  })

  it('stores nothing at all when Glean is opened as if for the admin’s own import', async () => {
    opensAs = () => 'person'
    glean.overrides.set('memory_schema', () => ({
      content: [
        { type: 'text', text: `authenticated_user: "(Name: A) (Email: ${emailOf(admin)})"` },
      ],
    }))
    glean.shortcuts = [shortcut(1, 'hush', emailOf(admin), { unlisted: true })]
    await look()
    expect(await db.select().from(sourceImportItem)).toEqual([])
    expect(await toAdd()).toEqual([])
    expect((await state()).listing).toBeNull()
  })

  it('does not write one that became unlisted after it was confirmed, and says only that it is gone', async () => {
    const hidden = {
      urlTemplate: 'https://hidden.example/{*}',
      destinationUrl: 'https://hidden.example/all',
    }
    glean.shortcuts = [shortcut(1, 'open', null), shortcut(2, 'soon-hidden', null, hidden)]
    const listing = await look()
    const { run } = await ok<{ run: GleanOrganizationRun }>(confirm(listing))
    glean.shortcuts = [
      shortcut(1, 'open', null),
      shortcut(2, 'soon-hidden', null, { ...hidden, unlisted: true }),
    ]
    await workOnRun(run.id)

    expect(Object.keys(await simLinks())).toEqual(['open'])
    expect(byName(await results())['go/soon-hidden']).toMatchObject({ outcome: 'gone', url: null })
    const kept = JSON.stringify(await db.select().from(sourceImportItem))
    expect(kept).not.toContain('hidden.example')
    expect((await state()).last?.outcomes).toEqual(
      expect.arrayContaining([
        { outcome: 'brought', count: 1 },
        { outcome: 'gone', count: 1 },
      ])
    )
  })

  it('says that the sign-in cannot read links, instead of that there are none', async () => {
    glean.shortcuts = [shortcut(1, 'open', null)]
    await look()
    glean.shortcutsStatus = 403
    await look(await addAdmin())
    expect(await state()).toMatchObject({
      run: null,
      listing: null,
      listingError: 'missing_permission',
    })
  })

  it.each([
    ['one link cannot be made out', [{ ...shortcut(3, 'odd', null), id: undefined }]],
    ['none is listed any more', []],
  ])('forgets where a link led once it is hidden, also when %s', async (_, others) => {
    const hidden = shortcut(1, 'secret', colleague, {
      destinationUrl: 'https://hidden.example/',
      createdBy: { metadata: { email: emailOf(colleague) } },
    })
    glean.shortcuts = [hidden]
    await look()
    glean.shortcuts = [{ ...hidden, unlisted: true }, ...others]
    await look()
    const kept = JSON.stringify(await db.select().from(sourceImportItem))
    expect(kept).not.toContain('hidden.example')
    expect(kept).not.toContain(emailOf(colleague))
    expect(await toAdd()).toEqual([])
  })

  it('shows a link without an address, so that it can be left out like any other', async () => {
    glean.shortcuts = [
      shortcut(1, 'empty', null, { destinationUrl: undefined }),
      shortcut(2, 'open', null),
    ]
    const listing = await look()
    const offered = byName(await toAdd())
    expect(offered['go/empty'].problem?.reason).toBe('rejected')
    const without = [{ id: offered['go/empty'].id, selected: false }]
    const { run } = await ok<{ run: GleanOrganizationRun }>(confirm(listing, without))
    await workOnRun(run.id)
    expect((await results()).map(({ name }) => name)).toEqual(['go/open'])
  })

  it('never takes a confirmation for a link that the listing did not have', async () => {
    const odd = { ...shortcut(3, 'odd', null), id: undefined }
    glean.shortcuts = [shortcut(1, 'secret', null), shortcut(2, 'open', null)]
    await look()
    glean.shortcuts = [shortcut(2, 'open', null), odd]
    const listing = await look()
    expect((await toAdd()).map(({ name }) => name)).toEqual(['go/open'])
    const { run } = await ok<{ run: GleanOrganizationRun }>(confirm(listing))
    glean.shortcuts = [shortcut(1, 'secret', null), shortcut(2, 'open', null)]
    await workOnRun(run.id)
    expect(Object.keys(await simLinks())).toEqual(['open'])
  })

  it('lists the rest beside a link whose address the database cannot hold', async () => {
    glean.shortcuts = [
      shortcut(1, 'odd', null, { destinationUrl: 'https://wiki.example/\u0000x' }),
      shortcut(2, 'open', null),
    ]
    await bring()
    expect(Object.keys(await simLinks())).toEqual(['open'])
    expect(byName(await results())['go/odd'].outcome).toBe('rejected')
  })

  it('never shows one it forgot as missing, though another worker finds it listed again', async () => {
    const listed = [shortcut(1, 'back', emailOf(colleague)), shortcut(2, 'open', null)]
    glean.shortcuts = listed
    await look()
    glean.shortcuts = listed.slice(1)
    const { run } = await startRun(actor(admin), 'preview')
    const isAsking = async () => {
      const [row] = await db.select().from(sourceImportRun).where(eq(sourceImportRun.id, run.id))
      return readProgress(row.progress).listing?.check !== undefined
    }
    for (let slice = 0; slice < 200 && !(await isAsking()); slice++) {
      await workOnRun(run.id, { budgetMs: 1 })
    }
    expect(await isAsking()).toBe(true)
    glean.shortcuts = listed
    await workOnRun(run.id)
    expect((await state()).listing).toBe(run.id)
    expect((await toAdd()).map(({ name }) => name)).toEqual(['go/open'])
    await look()
    expect(byName(await toAdd())['go/back']).toMatchObject({
      url: 'https://wiki.acme.example/1',
      owner: nameOf(colleague),
    })
  })

  it('refuses to confirm a listing once Glean was looked at again, even if that was cut short', async () => {
    glean.shortcuts = [shortcut(1, 'open', null)]
    const listing = await look()
    glean.shortcutsPage = () => ({ shortcuts: [], meta: { hasNextPage: true } })
    await look()
    expect(await state()).toMatchObject({ listing: null })
    const refused = await confirm(listing)
    expect(refused.status).toBe(409)
    expect(await simLinks()).toEqual({})
  })
})

describe('a name that is taken', () => {
  it('is shown before confirming, with nothing of the link that has it, and can be added once free', async () => {
    await addSimLink('pay-review', { url: 'https://secret.example/pay', unlisted: true })
    await addSimLink('same', { url: 'https://wiki.acme.example/2' })
    const template = 'https://jira.example/{*}'
    await addSimLink('ticket', { url: template, defaultUrl: 'https://jira.example/a' })
    glean.shortcuts = [
      shortcut(1, 'pay.review', null),
      shortcut(2, 'SAME', null),
      shortcut(3, 'x'.repeat(65), null),
      shortcut(4, 'ticket', null, {
        urlTemplate: template,
        destinationUrl: 'https://jira.example/b',
      }),
    ]
    await look()
    const offered = await toAdd()
    expect(byName(offered)['go/pay.review'].problem).toEqual({
      reason: 'name_conflict',
      detail: null,
    })
    expect(byName(offered)['go/SAME'].problem?.reason).toBe('already_in_sim')
    expect(byName(offered)['go/ticket'].problem?.reason).toBe('name_conflict')
    expect(offered.find(({ problem }) => problem?.reason === 'rejected')?.problem?.detail).toBe(
      'Name: Use at most 64 characters'
    )
    await bring()
    const said = JSON.stringify([offered, await toAdd(), await results(), await state()])
    expect(said).not.toContain('secret.example')
    expect(said).not.toContain('pay-review')
    expect(byName(await results())['go/pay.review'].outcome).toBe('name_conflict')

    await db.delete(simLink).where(eq(simLink.name, 'pay-review'))
    expect(byName(await toAdd())['go/pay.review'].problem).toBeNull()
    await bring()
    expect((await simLinks())['pay.review']).toMatchObject({ createdBy: admin })
  })
})

describe('running it again', () => {
  it('brings new links and Glean’s changes, and leaves what was edited or deleted in Sim', async () => {
    glean.shortcuts = [1, 2, 3, 4].map((id) => shortcut(id, `link-${id}`, emailOf(colleague)))
    await bring()
    const before = await simLinks()
    await db.update(simLink).set({ description: 'Mine' }).where(eq(simLink.id, before['link-2'].id))
    await db.delete(simLink).where(eq(simLink.id, before['link-3'].id))

    const changed = { destinationUrl: 'https://new.example/' }
    glean.shortcuts = [
      ...[1, 2, 3].map((id) => shortcut(id, `link-${id}`, emailOf(colleague), changed)),
      shortcut(4, 'link-4', emailOf(colleague)),
      shortcut(5, 'link-5', null),
    ]
    const second = await addAdmin()
    await look(second)
    const offered = byName(await toAdd(second))
    expect(Object.keys(offered).sort()).toEqual([
      'go/link-1',
      'go/link-2',
      'go/link-3',
      'go/link-5',
    ])
    expect(offered['go/link-1']).toMatchObject({
      isInSim: true,
      owner: nameOf(colleague),
      problem: null,
    })
    expect(offered['go/link-2'].problem?.reason).toBe('edited_in_sim')
    expect(offered['go/link-3'].problem?.reason).toBe('deleted_in_sim')

    await bring({ userId: second })
    const after = await simLinks()
    expect(after['link-1']).toMatchObject({ createdBy: colleague, url: 'https://new.example/' })
    expect(after['link-2']).toMatchObject({ description: 'Mine', url: before['link-2'].url })
    expect(after['link-3']).toBeUndefined()
    expect(after['link-4']).toEqual(before['link-4'])
    expect(after['link-5'].createdBy).toBe(second)
    expect(
      Object.fromEntries((await results()).map(({ name, outcome }) => [name, outcome]))
    ).toEqual({
      'go/link-1': 'brought',
      'go/link-2': 'edited_in_sim',
      'go/link-3': 'deleted_in_sim',
      'go/link-5': 'brought',
    })
    expect((await state()).last).toMatchObject({ total: 3, done: 3 })
    expect(await toAdd()).toEqual([])
  })

  it('names the new name that was taken, and what a newer version leaves out', async () => {
    const template = 'https://a.example/{*}'
    glean.shortcuts = [
      shortcut(1, 'old-name', null),
      shortcut(2, 'find', null, { urlTemplate: template, destinationUrl: '' }),
    ]
    await bring()
    await addSimLink('new-name')
    glean.shortcuts = [
      shortcut(1, 'new-name', null),
      shortcut(2, 'find', null, { urlTemplate: template, destinationUrl: 'https://b.example/' }),
    ]
    await bring()
    const found = byName(await results())
    expect(found['go/new-name']).toMatchObject({ outcome: 'name_conflict', notes: [] })
    expect(found['go/find']).toMatchObject({ outcome: 'brought', notes: ['default_left_out'] })
    expect(Object.keys(await simLinks()).sort()).toEqual(['find', 'new-name', 'old-name'])
  })

  it('counts none that Glean no longer had as dealt with', async () => {
    await addSimLink('plan')
    glean.shortcuts = [shortcut(1, 'plan', null)]
    await bring()
    const listing = await look()
    const { run } = await ok<{ run: GleanOrganizationRun }>(confirm(listing))
    glean.shortcuts = []
    await workOnRun(run.id)
    expect((await state()).last).toMatchObject({
      total: 0,
      done: 0,
      outcomes: [{ outcome: 'gone', count: 1 }],
    })
  })

  it('never says it brought one that was gone then and is listed again now', async () => {
    glean.shortcuts = [shortcut(1, 'plan', null)]
    const listing = await look()
    const { run } = await ok<{ run: GleanOrganizationRun }>(confirm(listing))
    glean.shortcuts = []
    await workOnRun(run.id)
    glean.shortcuts = [shortcut(1, 'plan', null)]
    await look()
    expect((await results()).map(({ outcome }) => outcome)).toEqual(['gone'])
    expect(await simLinks()).toEqual({})
  })

  it('goes on telling what the last import did after Glean is looked at again', async () => {
    const template = { urlTemplate: 'https://a.example/{*}', destinationUrl: 'https://b.example/' }
    glean.shortcuts = [shortcut(1, 'plan', null), shortcut(2, 'astray', null, template)]
    const listing = await look()
    const { run } = await ok<{ run: GleanOrganizationRun }>(confirm(listing))
    glean.shortcuts = [shortcut(2, 'astray', null, template)]
    await workOnRun(run.id)
    expect(byName(await results())['go/astray']).toMatchObject({
      outcome: 'brought',
      notes: ['default_left_out'],
    })

    glean.shortcuts = [
      shortcut(1, 'plan', null),
      shortcut(2, 'renamed', null, { destinationUrl: 'https://new.example/' }),
    ]
    const again = await look()
    expect(await results()).toMatchObject([
      { name: 'go/astray', url: 'https://a.example/{*}', outcome: 'brought' },
    ])
    expect((await state()).last?.outcomes).toEqual([{ outcome: 'brought', count: 1 }])

    /** The next import takes the items over, so of the one before nothing is told any more. */
    await ok(confirm(again))
    expect((await state()).last).toBeNull()
    expect(await results()).toEqual([])
  })

  it('keeps the owner a link has, and follows Glean after it was handed on', async () => {
    glean.shortcuts = [shortcut(1, 'theirs', emailOf(colleague)), shortcut(2, 'late', GONE_PERSON)]
    await bring()
    await leave(colleague)
    const { createdBy: successor } = (await simLinks()).theirs
    expect(successor).not.toBe(colleague)

    /** The one who made the other link joins only now: it stays the admin's. */
    const late = await addMember(organizationId)
    await db.update(user).set({ email: GONE_PERSON }).where(eq(user.id, late))
    const changed = { destinationUrl: 'https://new.example/' }
    glean.shortcuts = [
      shortcut(1, 'theirs', emailOf(colleague), changed),
      shortcut(2, 'late', GONE_PERSON, changed),
    ]
    await look()
    expect(byName(await toAdd())['go/late'].owner).toEqual(nameOf(admin))
    await bring()
    expect(await simLinks()).toMatchObject({
      theirs: { createdBy: successor, url: 'https://new.example/' },
      late: { createdBy: admin, url: 'https://new.example/' },
    })
  })

  it('does not bring a deleted link back after the admin who brought it has gone', async () => {
    glean.shortcuts = [shortcut(1, 'open', null), shortcut(2, 'other', null)]
    await bring()
    await db.delete(simLink).where(eq(simLink.name, 'open'))
    const second = await addAdmin()
    await leave(admin)
    await db.delete(user).where(eq(user.id, admin))

    glean.shortcuts = [1, 2].map((id) =>
      shortcut(id, id === 1 ? 'open' : 'other', null, { destinationUrl: 'https://new.example/' })
    )
    await bring({ userId: second })
    expect(Object.keys(await simLinks())).toEqual(['other'])
    expect((await state(second)).last?.startedBy).toEqual(nameOf(second))
  })
})

describe('who a new link belongs to', () => {
  it('is the admin when the person left after it was confirmed', async () => {
    glean.shortcuts = [shortcut(1, 'theirs', emailOf(colleague))]
    const listing = await look()
    const { run } = await ok<{ run: GleanOrganizationRun }>(confirm(listing))
    await leave(colleague)
    await workOnRun(run.id)
    expect((await simLinks()).theirs.createdBy).toBe(admin)
  })

  it('is the admin when the person leaves just before it is written', async () => {
    glean.shortcuts = [shortcut(1, 'theirs', emailOf(colleague))]
    wiring.organizationKinds = [
      {
        ...organizationLinkKind,
        async prepare(input) {
          const prepared = await organizationLinkKind.prepare(input)
          expect(prepared.alsoHolds).toEqual([colleague])
          await leave(colleague)
          return prepared
        },
      } satisfies GleanKindImport,
    ]
    await bring()
    expect((await simLinks()).theirs.createdBy).toBe(admin)
  })

  it('is the admin when two accounts share the email but for its case', async () => {
    const twin = await addMember(organizationId)
    await db
      .update(user)
      .set({ email: emailOf(colleague).toUpperCase() })
      .where(eq(user.id, twin))
    glean.shortcuts = [shortcut(1, 'theirs', emailOf(colleague))]
    await look()
    expect((await toAdd())[0].owner).toBeNull()
    await bring()
    expect((await simLinks()).theirs.createdBy).toBe(admin)
  })

  it('is never a member of another organization', async () => {
    const elsewhere = await addPerson({ withWorkspace: false })
    glean.shortcuts = [shortcut(1, 'theirs', emailOf(elsewhere.userId))]
    await look()
    expect((await toAdd())[0].owner).toBeNull()
    await bring()
    expect((await simLinks()).theirs.createdBy).toBe(admin)
  })

  it('is never someone whose email is not verified', async () => {
    await db.update(user).set({ emailVerified: false }).where(eq(user.id, colleague))
    glean.shortcuts = [shortcut(1, 'theirs', emailOf(colleague))]
    await look()
    expect((await toAdd())[0].owner).toBeNull()
    await bring()
    expect((await simLinks()).theirs.createdBy).toBe(admin)
  })
})

describe('who may do it', () => {
  it('is no member who is not an admin, at any step', async () => {
    glean.shortcuts = [shortcut(1, 'open', null)]
    const listing = await look()
    const query = '?section=go_link'
    const refused = await Promise.all([
      call(colleague, stateRoute.GET),
      call(colleague, itemsRoute.GET, { query }),
      call(colleague, resultsRoute.GET, { query }),
      call(colleague, listingRoute.POST, { method: 'POST' }),
      confirm(listing, [], colleague),
    ])
    expect(refused.every(({ status }) => status === 403 || status === 404)).toBe(true)
    expect(await simLinks()).toEqual({})
  })

  it('is not the admin who lost the role after confirming, and another goes on', async () => {
    glean.shortcuts = [shortcut(1, 'open', null)]
    const listing = await look()
    const { run } = await ok<{ run: GleanOrganizationRun }>(confirm(listing))
    await setRole(admin, 'member')
    await workOnRun(run.id)
    expect(await simLinks()).toEqual({})

    const second = await addAdmin()
    expect(await state(second)).toMatchObject({
      last: { status: 'failed', error: 'not_an_admin' },
      listing: null,
      listingError: 'not_an_admin',
    })
    await bring({ userId: second })
    expect((await simLinks()).open.createdBy).toBe(second)
  })

  it('is one admin at a time', async () => {
    glean.shortcuts = [shortcut(1, 'open', null)]
    const second = await addAdmin()
    const listing = await look()
    const { run } = await ok<{ run: GleanOrganizationRun }>(confirm(listing))
    expect((await confirm(listing, [], second)).status).toBe(409)
    expect((await state(second)).run).toMatchObject({ id: run.id, startedBy: nameOf(admin) })
    await workOnRun(run.id)
    expect((await confirm(listing, [], second)).status).toBe(409)
  })
})

describe('what it needs', () => {
  it('says what is missing, and starts nothing until it is there', async () => {
    const start = () => call(admin, listingRoute.POST, { method: 'POST' })
    await saveSettings(organizationId, admin, { enabled: false })
    expect((await state()).blocked).toBe('imports_off')
    expect((await start()).status).toBe(409)
    await saveSettings(organizationId, admin, { enabled: true })
    links.on = false
    expect((await state()).blocked).toBe('links_off')
    expect((await start()).status).toBe(403)
    links.on = true
    connection = 'needs_reauth'
    expect((await state()).blocked).toBe('needs_reauth')
    expect((await start()).status).toBe(409)
    expect(await importOf(actor(admin))).toBeUndefined()
  })

  it('ends short when Sim Links goes off midway, says so, and brings the rest once it is on', async () => {
    glean.shortcuts = Array.from({ length: 30 }, (_, index) =>
      shortcut(index + 1, `n${index + 1}`, null)
    )
    let prepared = 0
    wiring.organizationKinds = [
      {
        ...organizationLinkKind,
        async prepare(input) {
          if (++prepared === 2) links.on = false
          return organizationLinkKind.prepare(input)
        },
      } satisfies GleanKindImport,
    ]
    await bring()
    const { blocked, run, last } = await state()
    const made = Object.keys(await simLinks()).length
    expect({ blocked, run }).toEqual({ blocked: 'links_off', run: null })
    expect(last).toMatchObject({ status: 'completed', total: 30, done: made })
    expect(made).toBeGreaterThan(0)
    expect(made).toBeLessThan(30)

    links.on = true
    wiring.organizationKinds = [organizationLinkKind]
    await look()
    expect(await toAdd()).toHaveLength(30 - made)
    await bring()
    expect(Object.keys(await simLinks())).toHaveLength(30)
  })

  it('waits while imports are off, and goes on from there', async () => {
    glean.shortcuts = [shortcut(1, 'open', null)]
    const listing = await look()
    const { run } = await ok<{ run: GleanOrganizationRun }>(confirm(listing))
    await saveSettings(organizationId, admin, { enabled: false })
    await workOnRun(run.id)
    expect(await state()).toMatchObject({ blocked: 'imports_off', run: { status: 'paused' } })
    expect(await simLinks()).toEqual({})
    await saveSettings(organizationId, admin, { enabled: true })
    await workOnRun(run.id)
    expect(Object.keys(await simLinks())).toEqual(['open'])
  })
})

it('pages through a large company, and a worker that is replaced brings exactly what was confirmed', async () => {
  glean.shortcuts = Array.from({ length: 70 }, (_, index) => shortcut(index + 1, `n${index}`, null))
  const listing = await look()
  const whole = await ok<Items>(
    call(admin, itemsRoute.GET, { query: '?section=go_link&limit=500' })
  )
  expect([whole.items.length, whole.nextCursor]).toEqual([70, null])
  const first = await ok<Items>(call(admin, itemsRoute.GET, { query: '?section=go_link' }))
  const rest = await ok<Items>(
    call(admin, itemsRoute.GET, { query: `?section=go_link&cursor=${first.nextCursor}` })
  )
  const all = [...first.items, ...rest.items]
  expect(new Set(all.map(({ id }) => id)).size).toBe(70)
  expect(rest.nextCursor).toBeNull()

  const unticked = all.slice(0, 10).map(({ id }) => ({ id, selected: false }))
  const { run } = await ok<{ run: GleanOrganizationRun }>(confirm(listing, unticked))
  for (let slice = 0; slice < 200; slice++) {
    if ((await workOnRun(run.id, { budgetMs: 1 })).next === 'nothing') break
  }
  expect((await state()).last).toMatchObject({ status: 'completed', total: 60, done: 60 })
  const made = await simLinks()
  expect(Object.keys(made)).toHaveLength(60)
  for (const { name } of all.slice(0, 10)) expect(made[name.slice(3)]).toBeUndefined()
})

it('runs beside the admin’s own import, and neither brings the other’s links', async () => {
  glean.overrides.set('memory_schema', () => ({
    content: [{ type: 'text', text: `authenticated_user: "(Name: A) (Email: ${emailOf(admin)})"` }],
  }))
  glean.shortcuts = [
    shortcut(1, 'open', emailOf(admin)),
    shortcut(2, 'mine', emailOf(admin), { unlisted: true }),
  ]
  const listing = await look()
  const { run } = await ok<{ run: GleanOrganizationRun }>(confirm(listing))
  const own = await startRun({ organizationId, userId: admin }, 'manual')
  await Promise.all([workOnRun(run.id), workOnRun(own.run.id)])
  expect(await simLinks()).toMatchObject({ open: { unlisted: false }, mine: { unlisted: true } })
  expect((await results()).map(({ name }) => name)).toEqual(['go/open'])
})

it('finds a link its maker brought unlisted already there once it is listed', async () => {
  await addSimLink('plan', { url: 'https://wiki.acme.example/1', unlisted: true })
  glean.shortcuts = [shortcut(1, 'plan', emailOf(colleague))]
  await bring()
  expect((await results())[0].outcome).toBe('already_in_sim')
  expect((await simLinks()).plan).toMatchObject({ unlisted: true, createdBy: colleague })
})
