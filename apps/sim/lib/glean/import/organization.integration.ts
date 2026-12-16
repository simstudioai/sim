/**
 * The organization's own import against real PostgreSQL, with Glean and what is written made up: it
 * writes only what an admin confirmed, only while they are an admin, and never mixes with anyone's
 * own import.
 */
import { db } from '@sim/db'
import { member, sourceImport, sourceImportItem, sourceImportRun, user } from '@sim/db/schema'
import { sleep } from '@sim/utils/helpers'
import { and, eq, sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const storage = vi.hoisted(() => ({ root: '' }))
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
vi.mock('@/lib/glean/import/wiring', () => ({ gleanImportWiring: wiring }))
vi.mock('@/lib/glean/import/dispatch', () => ({ dispatchRun: async () => {} }))

import { removeUserFromOrganization } from '@/lib/billing/organizations/membership'
import { readAdoption } from '@/lib/glean/import/adoption'
import { type GleanImportActor, ownImport } from '@/lib/glean/import/conditions'
import {
  addPerson,
  FakeGlean,
  importOf,
  itemsOf,
  runRow,
  withGleanFixtures,
} from '@/lib/glean/import/fixtures.test-helpers'
import { importItem, readQueue } from '@/lib/glean/import/items'
import { importWith } from '@/lib/glean/import/kinds'
import type { GleanImportRunTrigger } from '@/lib/glean/import/ledger'
import { listItems } from '@/lib/glean/import/listing'
import { readReport } from '@/lib/glean/import/report'
import { workOnRun } from '@/lib/glean/import/run'
import {
  claimRun,
  failRun,
  GleanAdminLostError,
  type GleanRunLease,
  startRun,
} from '@/lib/glean/import/runs'
import { changeSelection } from '@/lib/glean/import/selection'
import { saveSettings } from '@/lib/glean/import/settings'
import { sweepGleanImports } from '@/lib/glean/import/sweep'
import type { GleanItemWriter } from '@/lib/glean/import/writer'
import type { GleanGoLinkItem } from '@/lib/glean/types'
import { addMember, ago, HOUR_MS } from '@/lib/meetings/fixtures.test-helpers'
import { ConnectorSourceError } from '@/connectors/source-error'

withGleanFixtures(storage)

let glean: FakeGlean
/** What each writer was given: the item and who the import acted as. */
let written: { name: string; as: string }[]
/** Members the organization's writer asks to have held. */
let owners: string[]
let beforeWrite: (name: string) => void | Promise<void>

const linkWriter: GleanItemWriter<'go_link', null> = {
  kind: 'go_link',
  stage: async () => null,
  async write(_, { ledgerItemId, item, person, prior }) {
    await beforeWrite(item.externalId)
    written.push({ name: item.externalId, as: person.userId })
    return {
      outcome: prior ? 'updated' : 'created',
      object: { type: 'sim_link', id: `link-${ledgerItemId}`, revision: '1' },
    }
  },
}

const link = (externalId: string, values: Partial<GleanGoLinkItem> = {}): GleanGoLinkItem => ({
  kind: 'go_link',
  externalId,
  versionKey: JSON.stringify(values),
  title: externalId,
  ownedByCaller: false,
  alias: externalId,
  destinationUrl: 'https://example.test/',
  unlisted: false,
  editableByEveryone: true,
  ...values,
})

beforeEach(async () => {
  await db.delete(sourceImport)
  glean = new FakeGlean()
  glean.organizationItems = [link('a'), link('b', { ownedByCaller: true }), link('c')]
  written = []
  owners = []
  beforeWrite = () => {}
  wiring.source = glean
  wiring.kinds = [importWith(linkWriter)]
  wiring.organizationKinds = [importWith(linkWriter, { alsoHolds: () => owners })]
})

const setRole = ({ organizationId, userId }: GleanImportActor, role: string) =>
  db
    .update(member)
    .set({ role })
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))

async function addAdmin(organizationId: string): Promise<GleanImportActor> {
  const admin = {
    organizationId,
    userId: await addMember(organizationId),
    scope: 'organization' as const,
  }
  await setRole(admin, 'admin')
  return admin
}

async function admins(count = 1) {
  const { organizationId } = await addPerson({ withWorkspace: false })
  return Promise.all(Array.from({ length: count }, () => addAdmin(organizationId)))
}

async function leave({ organizationId, userId }: GleanImportActor) {
  const [{ id: memberId }] = await db
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.userId, userId), eq(member.organizationId, organizationId)))
  return removeUserFromOrganization({ organizationId, userId, memberId })
}

async function run(actor: GleanImportActor, trigger: GleanImportRunTrigger, itemIds?: string[]) {
  const { run, started } = await startRun(actor, trigger, { itemIds })
  expect(started).toBe(true)
  await workOnRun(run.id)
  return runRow(run.id)
}

const { signal } = new AbortController()

const names = () => written.map(({ name }) => name)

describe('what the admin confirmed', () => {
  it('starts with every listed item ticked, whoever owns it, and leaves out what they untick', async () => {
    const [admin] = await admins()
    await run(admin, 'preview')
    const items = await itemsOf(admin)
    expect(Object.values(items).map(({ selected }) => selected)).toEqual([true, true, true])
    expect(Object.values(items).map(({ ownedByCaller }) => ownedByCaller)).toEqual([
      false,
      true,
      false,
    ])
    expect(written).toEqual([])

    await changeSelection(admin, { items: [{ id: items.b.id, selected: false }] })
    const done = await run(admin, 'manual')

    expect(done).toMatchObject({ status: 'completed', startedBy: admin.userId })
    expect(done.counts).toMatchObject({ go_link: { selected: 2, imported: 2 } })
    expect(names().sort()).toEqual(['a', 'c'])
    expect(written.every(({ as }) => as === admin.userId)).toBe(true)
    expect(await importOf(admin)).toMatchObject({
      importedCount: 2,
      lastRunCompletedAt: expect.any(Date),
      externalAccountId: null,
    })
  })

  it('stays what it was while ticks and Glean change, after a takeover too', async () => {
    const [admin] = await admins()
    await run(admin, 'preview')
    const items = await itemsOf(admin)
    await changeSelection(admin, { items: [{ id: items.c.id, selected: false }] })

    const { run: started } = await startRun(admin, 'manual')
    await changeSelection(admin, {
      items: [
        { id: items.a.id, selected: false },
        { id: items.c.id, selected: true },
      ],
    })
    glean.organizationItems.push(link('new'))
    expect(await claimRun(started.id)).not.toBeNull()
    await db
      .update(sourceImportRun)
      .set({ heartbeatAt: ago(HOUR_MS) })
      .where(eq(sourceImportRun.id, started.id))
    await workOnRun(started.id)

    expect(await runRow(started.id)).toMatchObject({ status: 'completed', lease: 2 })
    expect(names().sort()).toEqual(['a', 'b'])
    expect((await itemsOf(admin)).new).toMatchObject({ selected: true, status: 'found' })
  })

  it('ticks all again with the section, and new links even after each was unticked', async () => {
    const [admin] = await admins()
    await run(admin, 'preview')
    const ids = Object.values(await itemsOf(admin)).map(({ id }) => id)
    await changeSelection(admin, { items: ids.map((id) => ({ id, selected: false })) })
    glean.organizationItems.push(link('new'))
    await run(admin, 'preview')
    const ticked = async () =>
      Object.values(await itemsOf(admin)).flatMap((item) => (item.selected ? item.externalId : []))
    expect(await ticked()).toEqual(['new'])

    await changeSelection(admin, {
      sections: [{ section: 'go_link', mode: 'all_except_excluded' }],
    })
    expect(await ticked()).toEqual(['a', 'b', 'c', 'new'])
  })

  it('leaves out what Glean no longer lists, and what was deleted in Sim since', async () => {
    const [admin] = await admins()
    await run(admin, 'preview')
    const { run: started } = await startRun(admin, 'manual')
    glean.organizationItems = glean.organizationItems.filter(({ externalId }) => externalId !== 'a')
    await db
      .update(sourceImportItem)
      .set({ status: 'deleted_in_sim' })
      .where(eq(sourceImportItem.id, (await itemsOf(admin)).b.id))

    await workOnRun(started.id)

    expect(names()).toEqual(['c'])
  })

  it('undoes the staging of an item whose outcome could not be recorded', async () => {
    const [admin] = await admins()
    glean.organizationItems = [link('a')]
    await run(admin, 'preview')
    const { a } = await itemsOf(admin)
    let discarded = 0
    const impossible: GleanItemWriter<'go_link', null> = {
      kind: 'go_link',
      stage: async () => null,
      /** Only an item that was imported before can be, so the record refuses it. */
      write: async () => ({ outcome: 'unchanged' }),
      discard: async () => {
        discarded++
      },
    }
    const { run: started } = await startRun(admin, 'manual')
    const claimed = await claimRun(started.id)
    if (!claimed) throw new Error('The run was not claimed')
    const { session } = await glean.open(admin)

    const attempt = await importItem(claimed.lease, session, importWith(impossible), a, {}, signal)

    expect(attempt).toBe('unfinished')
    expect(discarded).toBe(1)
    expect((await itemsOf(admin)).a).toMatchObject({ status: 'found', simObjectId: null })
  })

  it('brings an item that changed in Glean again, and retries only the one that is named', async () => {
    const [admin] = await admins()
    await run(admin, 'preview')
    await run(admin, 'manual')
    written = []
    glean.organizationItems[0] = link('a', { destinationUrl: 'https://example.test/new' })
    await run(admin, 'manual')
    expect(names()).toEqual(['a'])

    written = []
    const { b, c } = await itemsOf(admin)
    for (const { id } of [b, c]) {
      await db
        .update(sourceImportItem)
        .set({ reason: 'rejected' })
        .where(eq(sourceImportItem.id, id))
    }
    await run(admin, 'retry', [c.id])
    expect(names()).toEqual(['c'])
    await run(admin, 'retry')
    expect(names()).toEqual(['c', 'b'])
  })
})

describe('whose a link is and where it leads', () => {
  const owned = (externalId: string) =>
    link(externalId, {
      ownerEmail: 'owner@example.test',
      sourceUrl: `https://glean.example.test/${externalId}`,
    })
  const forgotten = { title: 'a', ownerEmail: null, sourceUrl: null, goneAt: expect.any(Date) }
  const kept = { ownerEmail: 'owner@example.test', sourceUrl: expect.any(String), goneAt: null }

  it('follows the listing', async () => {
    const [admin] = await admins()
    glean.organizationItems = [owned('a'), owned('b')]
    await run(admin, 'preview')
    expect(await itemsOf(admin)).toMatchObject({ a: kept, b: kept })

    glean.organizationItems = [link('a', { ownerEmail: 'next@example.test' }), owned('b')]
    await run(admin, 'preview')
    expect(await itemsOf(admin)).toMatchObject({ a: { ownerEmail: 'next@example.test' }, b: kept })
  })

  it('is forgotten once a listing that got to its end no longer has the link, but its title is not', async () => {
    const [admin] = await admins()
    glean.organizationItems = [owned('a'), owned('b')]
    await run(admin, 'preview')
    glean.organizationItems = [owned('b')]
    glean.changeDiscovery = (result) => ({ ...result, coverage: 'since' })
    await run(admin, 'preview')
    /** It did not cover everything, so the link may still be there, but it may have been hidden. */
    expect((await itemsOf(admin)).a).toMatchObject({ ...forgotten, goneAt: null })

    glean.changeDiscovery = (result) => result
    await run(admin, 'preview')
    expect(await itemsOf(admin)).toMatchObject({ a: forgotten, b: kept })
  })

  it('is forgotten when Glean says the link is gone as it is read', async () => {
    const [admin] = await admins()
    glean.organizationItems = [owned('a'), owned('b')]
    await run(admin, 'preview')
    glean.beforeRead = ({ externalId }) => {
      if (externalId === 'a') glean.organizationItems = [owned('b')]
    }
    await run(admin, 'manual')

    expect(await itemsOf(admin)).toMatchObject({ a: forgotten, b: kept })
  })

  it('is not recorded of a person’s own items, which keep their address when gone', async () => {
    const [admin] = await admins()
    const own = { organizationId: admin.organizationId, userId: admin.userId }
    glean.items = [owned('a'), owned('b')].map((item) => ({ ...item, ownedByCaller: true }))
    await run(own, 'preview')
    glean.items = glean.items.slice(1)
    await run(own, 'preview')

    expect(await itemsOf(own)).toMatchObject({
      a: { ownerEmail: null, sourceUrl: expect.any(String), goneAt: expect.any(Date) },
      b: { ownerEmail: null },
    })
  })
})

describe('who may run it', () => {
  it('is refused to a member, for starting and for ticking', async () => {
    const [admin] = await admins()
    await run(admin, 'preview')
    const someone = { ...admin, userId: await addMember(admin.organizationId) }

    await expect(startRun(someone, 'manual')).rejects.toThrow()
    await expect(
      changeSelection(someone, { sections: [{ section: 'go_link', mode: 'only_selected' }] })
    ).rejects.toThrow()
  })

  it('stops halfway when the admin loses the role, and lets another start at once', async () => {
    const [first, second] = await admins(2)
    await run(first, 'preview')
    glean.beforeRead = async () => {
      if (written.length > 0) await setRole(first, 'member')
    }
    wiring.organizationKinds = [importWith(linkWriter)]
    glean.organizationItems = Array.from({ length: 30 }, (_, at) => link(`l${at}`))
    await run(second, 'preview')

    const { run: started } = await startRun(first, 'manual')
    await workOnRun(started.id)

    expect(await runRow(started.id)).toMatchObject({ status: 'failed', error: 'not_an_admin' })
    expect(written.length).toBeLessThan(30)
    expect((await runRow(started.id)).counts).toMatchObject({
      go_link: { selected: 30, imported: written.length },
    })

    glean.beforeRead = () => {}
    expect(await run(second, 'manual')).toMatchObject({ status: 'completed' })
    expect(new Set(names()).size).toBe(30)
    expect(written).toHaveLength(30)
  })

  it.each([
    ['lost the role', (admin: GleanImportActor) => setRole(admin, 'member')],
    ['left', leave],
    ['had their account deleted', ({ userId }) => db.delete(user).where(eq(user.id, userId))],
  ] as [string, (admin: GleanImportActor) => Promise<unknown>][])(
    'ends a waiting run whose admin %s, when it is taken up or another starts one',
    async (_, goes) => {
      const [first, second, third] = await admins(3)
      await run(first, 'preview')
      const waiting = await startRun(first, 'manual')
      await goes(first)
      expect(await claimRun(waiting.run.id)).toBeNull()
      expect(await runRow(waiting.run.id)).toMatchObject({
        status: 'failed',
        error: 'not_an_admin',
      })

      const blocking = await startRun(second, 'manual')
      await goes(second)
      expect(await run(third, 'manual')).toMatchObject({ status: 'completed' })
      expect(await runRow(blocking.run.id)).toMatchObject({ error: 'not_an_admin' })
      expect(new Set(written.map(({ as }) => as))).toEqual(new Set([third.userId]))
    }
  )

  it('spends no attempt on an item once the role is gone', async () => {
    const [admin] = await admins()
    await run(admin, 'preview')
    const { run: started } = await startRun(admin, 'manual')
    const claimed = await claimRun(started.id)
    if (!claimed) throw new Error('The run was not claimed')
    const [row] = await readQueue(claimed.lease, claimed.progress, 'go_link', {
      afterId: '',
      limit: 1,
    })
    await setRole(admin, 'member')

    const { session } = await glean.open(admin)
    await expect(
      importItem(claimed.lease, session, importWith(linkWriter), row, {}, signal)
    ).rejects.toThrow(GleanAdminLostError)

    expect((await itemsOf(admin))[row.externalId].attempts).toBe(0)
    expect(written).toEqual([])
  })

  it.each([
    ['its worker', async (lease: GleanRunLease) => failRun(lease, 'glean_unavailable')],
    [
      'another admin',
      async ({ person }: GleanRunLease, other: GleanImportActor) => {
        await setRole({ ...person, scope: 'organization' }, 'member')
        await startRun(other, 'preview')
      },
    ],
  ])('has its last counts as soon as %s has ended it as failed', async (_, end) => {
    const [first, second] = await admins(2)
    await run(first, 'preview')
    const { run: started } = await startRun(first, 'manual')
    const claimed = await claimRun(started.id)
    if (!claimed) throw new Error('The run was not claimed')
    const { lease, progress } = claimed
    const [row] = await readQueue(lease, progress, 'go_link', { afterId: '', limit: 1 })
    const { session } = await glean.open(first)
    await importItem(lease, session, importWith(linkWriter), row, {}, signal)

    await end(lease, second)

    expect(await runRow(started.id)).toMatchObject({
      status: 'failed',
      counts: { go_link: { selected: 3, imported: 1 } },
    })
  })

  it.each(['another starts one', 'it is taken up'])(
    'is kept when the role is given back as %s',
    async (when) => {
      const [first, second] = await admins(2)
      await run(first, 'preview')
      const { run: waiting } = await startRun(first, 'manual')
      await setRole(first, 'member')
      /** Given back by a change that is not yet saved when the role is asked for. */
      let release = () => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      const giving = db.transaction(async (tx) => {
        await tx
          .update(member)
          .set({ role: 'admin' })
          .where(
            and(eq(member.organizationId, first.organizationId), eq(member.userId, first.userId))
          )
        await held
      })
      await sleep(100)
      const asked = when === 'it is taken up' ? claimRun(waiting.id) : startRun(second, 'preview')
      await sleep(300)
      release()
      await Promise.all([giving, asked])

      expect((await runRow(waiting.id)).error).toBeNull()
    }
  )

  it('is one run when two admins start at once', async () => {
    const [first, second] = await admins(2)
    const both = await Promise.all([startRun(first, 'preview'), startRun(second, 'preview')])

    expect(both.filter(({ started }) => started)).toHaveLength(1)
    expect(both[0].run.id).toBe(both[1].run.id)
  })

  it('finishes beside the removal of the member it is writing for', async () => {
    const [admin] = await admins()
    const owner = { ...admin, userId: await addMember(admin.organizationId) }
    owners = [owner.userId]
    await run(admin, 'preview')
    let gone = false
    const goneDuring: boolean[] = []
    let writing = () => {}
    const underWay = new Promise<void>((resolve) => {
      writing = resolve
    })
    beforeWrite = async () => {
      writing()
      await sleep(200)
      goneDuring.push(gone)
    }
    /** Started out here, since a transaction may not wait for another. */
    const left = underWay
      .then(() => leave(owner))
      .finally(() => {
        gone = true
      })

    expect(await run(admin, 'manual')).toMatchObject({ status: 'completed' })
    expect(await left).toMatchObject({ success: true })
    expect(goneDuring[0], 'the first write has them as a member to its end').toBe(false)
    expect(names()).toHaveLength(3)
  })
})

describe('confirming', () => {
  it('saves the ticks and starts in one step, or changes nothing', async () => {
    const [admin, other] = await admins(2)
    const { id: listing } = await run(admin, 'preview')
    const { a, b } = await itemsOf(admin)
    const items = [{ id: a.id, selected: false }]
    const { id: later } = await run(other, 'preview')

    await expect(startRun(admin, 'manual', { items, listing })).rejects.toMatchObject({
      code: 'conflict',
    })
    expect((await itemsOf(admin)).a.selected).toBe(true)

    const { run: started } = await startRun(admin, 'manual', { items, listing: later })
    await expect(
      startRun(other, 'manual', { items: [{ id: b.id, selected: false }], listing: later })
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(await startRun(other, 'preview')).toMatchObject({
      run: { id: started.id },
      started: false,
    })
    await workOnRun(started.id)

    expect(names().sort()).toEqual(['b', 'c'])
    expect((await itemsOf(admin)).b.selected).toBe(true)
  })

  it('is refused for a listing that was cut short, and not because of a retry since', async () => {
    const [admin] = await admins()
    glean.beforeDiscover = () => {
      throw new ConnectorSourceError('Refused', 403, 'request_rejected')
    }
    const { run: short } = await startRun(admin, 'preview')
    await workOnRun(short.id)
    await expect(startRun(admin, 'manual', { listing: short.id })).rejects.toMatchObject({
      code: 'conflict',
    })

    await db.delete(sourceImport).where(ownImport(admin))
    glean.beforeDiscover = () => {}
    const { id: listing } = await run(admin, 'preview')
    await run(admin, 'retry')
    expect(await startRun(admin, 'manual', { listing })).toMatchObject({ started: true })
  })
})

describe('which Glean it reads', () => {
  it('may be through another admin’s account there, but never at another address', async () => {
    const [first, second] = await admins(2)
    await run(first, 'preview')
    glean.personId = 'someone-else'
    expect(await run(second, 'preview')).toMatchObject({ status: 'completed' })

    glean.host = 'other-be.glean.com'
    glean.organizationItems = []
    expect(await run(second, 'manual')).toMatchObject({
      status: 'failed',
      error: 'different_glean_host',
    })
    const items = Object.values(await itemsOf(first))
    expect(items.map(({ goneAt }) => goneAt)).toEqual([null, null, null])
    expect(written).toEqual([])
  })
})

describe('beside people’s own imports', () => {
  it('shares nothing with the import of the admin who runs it', async () => {
    const [admin] = await admins()
    const own = { organizationId: admin.organizationId, userId: admin.userId }
    glean.items = [link('mine', { ownedByCaller: true })]
    const [theirs, shared] = await Promise.all([
      startRun(own, 'preview'),
      startRun(admin, 'preview'),
    ])
    expect(theirs.run.id).not.toBe(shared.run.id)
    await Promise.all([workOnRun(theirs.run.id), workOnRun(shared.run.id)])

    expect(Object.keys(await itemsOf(own))).toEqual(['mine'])
    expect(Object.keys(await itemsOf(admin))).toEqual(['a', 'b', 'c'])
    const listed = async (actor: GleanImportActor) =>
      (await listItems(actor, { section: 'go_link' })).data.length
    expect([await listed(own), await listed(admin)]).toEqual([1, 3])

    await changeSelection(admin, { sections: [{ section: 'go_link', mode: 'only_selected' }] })
    expect((await itemsOf(own)).mine.selected).toBe(true)
    const tickable = async (actor: GleanImportActor) =>
      (await readReport(actor)).sections.find(({ section }) => section === 'go_link')?.tickable
    expect([await tickable(own), await tickable(admin)]).toEqual([1, 3])
  })

  it('says how far it came when imports are turned off partway, and goes on from there', async () => {
    const [admin] = await admins()
    glean.organizationItems = Array.from({ length: 40 }, (_, at) => link(`l${at}`))
    await run(admin, 'preview')
    glean.beforeRead = async () => {
      if (written.length < 15) return
      glean.beforeRead = () => {}
      await saveSettings(admin.organizationId, admin.userId, { enabled: false })
    }
    const { run: started } = await startRun(admin, 'manual')
    await workOnRun(started.id)

    const done = written.length
    expect(done).toBeLessThan(40)
    expect(await runRow(started.id)).toMatchObject({
      status: 'paused',
      counts: { go_link: { selected: 40, imported: done } },
    })

    await saveSettings(admin.organizationId, admin.userId, { enabled: true })
    await workOnRun(started.id)
    expect(await runRow(started.id)).toMatchObject({
      status: 'completed',
      counts: { go_link: { selected: 40, imported: 40 } },
    })
    expect(new Set(names()).size).toBe(written.length)
  })

  it('has no schedule, reminder, adoption or leaver, and parks with everyone’s', async () => {
    const [admin, other] = await admins(2)
    const before = await readAdoption(admin.organizationId)
    await run(admin, 'preview')
    await expect(changeSelection(admin, { keepImporting: true })).rejects.toThrow()
    await run(admin, 'manual')
    expect(await readAdoption(admin.organizationId)).toEqual(before)

    const { run: parked } = await startRun(admin, 'manual')
    await saveSettings(admin.organizationId, admin.userId, { enabled: false })
    expect(await runRow(parked.id)).toMatchObject({ status: 'paused' })
    await saveSettings(admin.organizationId, admin.userId, {
      enabled: true,
      syncIntervalMinutes: 360,
    })
    await workOnRun(parked.id)
    expect(await runRow(parked.id)).toMatchObject({ status: 'completed' })

    await leave(admin)
    await sweepGleanImports()
    expect(await importOf(other)).toMatchObject({
      keepImporting: false,
      nextRunAt: null,
      ownerLeftAt: null,
      firstImportedAt: null,
    })
    expect(await db.$count(sourceImport, ownImport(other))).toBe(1)
    expect(
      await db.$count(sourceImportRun, sql`${sourceImportRun.status} IN ('queued', 'running')`)
    ).toBe(0)
  })
})
