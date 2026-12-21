/**
 * The People directory's change history against real PostgreSQL: what each publish records, how a
 * SCIM person keeps one identity across a delete and recreate, who may see a departure when
 * `search_people` lists changes, and how long changes are kept.
 */
import { db } from '@sim/db'
import {
  member,
  organization,
  peopleDirectoryChange,
  peopleDirectoryEntry,
  peopleDirectorySync,
  scimConnection,
  scimUser,
  user,
} from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { OrganizationMembershipNotFoundError } from '@/lib/core/application/organization-authorization'
import type { DbTransaction } from '@/lib/db/types'
import { sweepActivityHistory } from '@/lib/organizations/member-activity/retention'
import { findDirectoryChanges } from '@/lib/people/directory-lookup'
import { publishStagedSnapshot } from '@/lib/people/sync/projection'
import { disconnectDirectorySync } from '@/lib/people/sync/service'
import { discardStage, type StageRun, stageUsers } from '@/lib/people/sync/stage'
import type { DirectoryPerson } from '@/lib/people/sync/types'
import { stageScimDirectory } from '@/ee/scim/lib/repository/people-profiles'

vi.hoisted(() => {
  vi.stubEnv('PEOPLE', 'true')
  vi.stubEnv('SCIM_ENABLED', 'true')
})

const organizations: string[] = []
const users: string[] = []

afterAll(async () => {
  if (organizations.length)
    await db.delete(organization).where(inArray(organization.id, organizations))
  if (users.length) await db.delete(user).where(inArray(user.id, users))
})

/** A new organization connected to a directory source, with no published entries. */
async function connectedOrganization(
  source: 'okta' | 'scim' = 'okta',
  sourceTarget = 'x.okta.com'
) {
  const organizationId = generateId()
  organizations.push(organizationId)
  await db
    .insert(organization)
    .values({ id: organizationId, slug: organizationId, name: 'Changes', createdAt: new Date() })
  await db.insert(peopleDirectorySync).values({ organizationId, source, sourceTarget })
  return organizationId
}

/** A directory person whose email is derived from `id`. */
function person(
  organizationId: string,
  id: string,
  manager: string | null = null,
  fields: Partial<DirectoryPerson> = {}
): DirectoryPerson {
  return {
    externalId: id,
    email: `${id}@${organizationId}.test`,
    login: null,
    employeeNumber: null,
    name: id,
    clearedFields: [],
    managerExternalId: manager,
    title: 'Engineer',
    department: null,
    location: null,
    startDate: null,
    timezone: null,
    costCenter: null,
    division: null,
    employeeType: null,
    ...fields,
  }
}

/** Starts a run for `organizationId`'s sync, ready to stage and publish. */
async function startRun(organizationId: string) {
  const run = { organizationId, runId: generateId() }
  await db
    .update(peopleDirectorySync)
    .set({ runId: run.runId, phase: 'publish' })
    .where(eq(peopleDirectorySync.organizationId, organizationId))
  return run
}

/** Publishes the staged run and records its success, as a sync run does. */
async function finishRun(tx: DbTransaction, run: StageRun, source: 'okta' | 'scim') {
  await publishStagedSnapshot(tx, run, source)
  await discardStage(tx, run.organizationId)
  await tx
    .update(peopleDirectorySync)
    .set({ lastSuccessAt: new Date() })
    .where(eq(peopleDirectorySync.organizationId, run.organizationId))
}

/** Stages and publishes one complete Okta read of `people`, as a sync run does. */
async function publish(organizationId: string, people: DirectoryPerson[]) {
  const run = await startRun(organizationId)
  await db.transaction(async (tx) => {
    await stageUsers(tx, run, null, people)
    await finishRun(tx, run, 'okta')
  })
}

/** A member of `organizationId` with `email`, which links them to the directory entry that has it. */
async function addMember(organizationId: string, email: string, role = 'member') {
  const userId = generateId()
  users.push(userId)
  await db.insert(user).values({
    id: userId,
    name: email,
    email,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db.insert(member).values({ id: generateId(), organizationId, userId, role })
  return userId
}

type ChangeFilters = Omit<
  Parameters<typeof findDirectoryChanges>[0],
  'principal' | 'organizationId' | 'changedSince'
>

/** What `userId` sees of the changes since `changedSince`: `<change> <name>`, any return and fields. */
async function changesSeen(
  organizationId: string,
  userId: string,
  changedSince: string,
  filters: ChangeFilters = {}
) {
  const result = await findDirectoryChanges({
    principal: createSessionPrincipal({ userId }),
    organizationId,
    changedSince,
    ...filters,
  })
  return {
    changes: result.changes
      .map((change) => {
        const returned = change.returned ? ' (returned)' : ''
        const fields = change.changes
          ? ` ${change.changes.map((c) => `${c.field}:${c.before}>${c.after}`).join(',')}`
          : ''
        return `${change.change} ${change.name}${returned}${fields}`
      })
      .sort(),
    counts: result.counts,
  }
}

function recorded(organizationId: string) {
  return db
    .select()
    .from(peopleDirectoryChange)
    .where(eq(peopleDirectoryChange.organizationId, organizationId))
}

describe('recording', () => {
  it('records nothing for an organization’s first publish', async () => {
    const org = await connectedOrganization()
    await publish(org, [person(org, 'lead'), person(org, 'report', 'lead')])
    expect(await recorded(org)).toEqual([])
  })

  it('records one event each for a join, a departure, a title change and a manager change, with the manager chains', async () => {
    const org = await connectedOrganization()
    const baseline = [
      person(org, 'ceo'),
      person(org, 'vp', 'ceo'),
      person(org, 'lead', 'vp'),
      person(org, 'leaver', 'lead'),
      person(org, 'promoted', 'lead'),
      person(org, 'mover', 'lead'),
      person(org, 'steady', 'lead'),
    ]
    await publish(org, baseline)
    await publish(org, [
      ...baseline.filter((p) => !['leaver', 'promoted', 'mover'].includes(p.externalId)),
      person(org, 'promoted', 'lead', { title: 'Staff Engineer' }),
      person(org, 'mover', 'ceo'),
      person(org, 'hire', 'lead', { department: 'Platform' }),
    ])
    const rows = await recorded(org)
    expect(rows.map((e) => e.personKey).sort()).toEqual(['hire', 'leaver', 'mover', 'promoted'])
    const events = Object.fromEntries(rows.map((e) => [e.personKey, e]))
    expect(events.leaver).toMatchObject({
      kind: 'left',
      after: null,
      before: { name: 'leaver', title: 'Engineer', manager: 'lead', managerKey: 'lead' },
      managers: ['lead', 'vp', 'ceo'],
    })
    expect(events.hire).toMatchObject({
      kind: 'joined',
      before: null,
      after: { name: 'hire', department: 'Platform', manager: 'lead' },
      managers: ['lead', 'vp', 'ceo'],
    })
    expect(events.promoted).toMatchObject({
      kind: 'changed',
      before: { title: 'Engineer' },
      after: { title: 'Staff Engineer' },
    })
    expect(events.mover).toMatchObject({
      kind: 'changed',
      before: { manager: 'lead' },
      after: { manager: 'ceo' },
      managers: ['lead', 'vp', 'ceo'],
    })
  })

  it('records nothing when the source clears a field publication keeps, nothing changed, or a manager reference names no one', async () => {
    const org = await connectedOrganization()
    const people = [
      person(org, 'lead'),
      person(org, 'report', 'lead', { title: 'Analyst' }),
      person(org, 'orphan', 'departed-manager'),
    ]
    await publish(org, people)
    await publish(org, people)
    await publish(org, [
      people[0],
      person(org, 'report', null, { title: null, clearedFields: ['title', 'manager'] }),
      people[2],
    ])
    expect(await recorded(org)).toEqual([])
  })

  it('puts the session’s planner settings back as they were', async () => {
    const org = await connectedOrganization()
    await publish(org, [person(org, 'lead'), person(org, 'report', 'lead')])
    const settings = (tx: DbTransaction) =>
      tx.execute<{ nestloop: string; jit: string }>(
        sql`SELECT current_setting('enable_nestloop') AS nestloop, current_setting('jit') AS jit`
      )
    const run = await startRun(org)
    const [before, after] = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL jit = off`)
      const [prior] = await settings(tx)
      await stageUsers(tx, run, null, [person(org, 'lead'), person(org, 'hire', 'lead')])
      await finishRun(tx, run, 'okta')
      const [later] = await settings(tx)
      return [prior, later]
    })
    expect(before).toEqual({ nestloop: 'on', jit: 'off' })
    expect(after).toEqual(before)
    expect((await recorded(org)).map((event) => event.kind).sort()).toEqual(['joined', 'left'])
  })

  it('records nothing for the first publish after the source is disconnected and replaced, and forgets the old source’s changes', async () => {
    const org = await connectedOrganization()
    await publish(org, [person(org, 'old-lead')])
    await publish(org, [person(org, 'old-lead'), person(org, 'old-hire')])
    expect(await recorded(org)).toHaveLength(1)
    await disconnectDirectorySync(org)
    await db
      .insert(peopleDirectorySync)
      .values({ organizationId: org, source: 'okta', sourceTarget: 'y.okta.com' })
    await publish(
      org,
      Array.from({ length: 5 }, (_, index) => person(org, `new-${index}`))
    )
    expect(await recorded(org)).toEqual([])
  })

  it('records the departures of a publish that empties the directory, and the returns of the one that restores it', async () => {
    const org = await connectedOrganization()
    const people = [person(org, 'lead'), person(org, 'report', 'lead')]
    await publish(org, people)
    await publish(org, [])
    await publish(org, people)
    const events = await recorded(org)
    const kinds = (key: string) =>
      events
        .filter((event) => event.personKey === key)
        .sort((a, b) => a.publishedAt.getTime() - b.publishedAt.getTime())
        .map((event) => event.kind)
    expect(kinds('lead')).toEqual(['left', 'joined'])
    expect(kinds('report')).toEqual(['left', 'joined'])
  })
})

describe('SCIM identity', () => {
  /** A provisioned SCIM user, optionally with the provider's own ID and a manager reference. */
  async function provision(
    connectionId: string,
    label: string,
    providerId: string | null,
    { manager, userId = generateId() }: { manager?: string; userId?: string } = {}
  ) {
    const email = `${userId}@example.test`
    if (!users.includes(userId)) {
      users.push(userId)
      await db.insert(user).values({
        id: userId,
        name: label,
        email,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
    }
    const id = generateId()
    await db.insert(scimUser).values({
      id,
      connectionId,
      userId,
      externalId: providerId,
      userName: email,
      orderKey: id,
      attributes: {
        userName: email,
        active: true,
        emails: [{ value: email, primary: true }],
        name: { formatted: label },
        displayName: label,
        displayNameSource: 'provider' as const,
        ...(manager ? { enterprise: { manager: { value: manager } } } : {}),
      },
    })
    return { id, userId }
  }

  async function publishScim(organizationId: string, connectionId: string) {
    const run = await startRun(organizationId)
    await db.transaction(async (tx) => {
      await stageScimDirectory(tx, organizationId, run.runId, connectionId)
      await finishRun(tx, run, 'scim')
    })
  }

  it('keeps one person across a provider’s delete and recreate, and records nothing for entries published before provider IDs were kept', async () => {
    const connectionId = generateId()
    const org = await connectedOrganization('scim', connectionId)
    await db.insert(scimConnection).values({ id: connectionId, organizationId: org })
    const lead = await provision(connectionId, 'Lead', 'okta-lead')
    const report = await provision(connectionId, 'Report', 'okta-report', { manager: lead.id })
    await provision(connectionId, 'Keyless', null, { manager: lead.id })
    await publishScim(org, connectionId)

    // Entries an earlier release published carry no source key.
    await db
      .update(peopleDirectoryEntry)
      .set({ sourceKey: null })
      .where(eq(peopleDirectoryEntry.organizationId, org))
    await publishScim(org, connectionId)
    expect(await recorded(org)).toEqual([])
    const keys = await db
      .select({ sourceKey: peopleDirectoryEntry.sourceKey })
      .from(peopleDirectoryEntry)
      .where(eq(peopleDirectoryEntry.organizationId, org))
    expect(keys.map((row) => row.sourceKey ?? 'none').sort()).toEqual([
      'none',
      'scim:okta-lead',
      'scim:okta-report',
    ])

    // The provider deletes the lead and the report and recreates them under new records, which
    // relink to the same accounts, the report renamed; references to the lead follow it.
    await db.delete(scimUser).where(inArray(scimUser.id, [lead.id, report.id]))
    const newLead = await provision(connectionId, 'Lead', 'okta-lead', { userId: lead.userId })
    await provision(connectionId, 'Report Renamed', 'okta-report', {
      manager: newLead.id,
      userId: report.userId,
    })
    await db.execute(sql`
      UPDATE ${scimUser} SET attributes = jsonb_set(attributes, '{enterprise}',
        ${JSON.stringify({ manager: { value: newLead.id } })}::jsonb)
      WHERE connection_id = ${connectionId} AND external_id IS NULL`)
    await publishScim(org, connectionId)
    const events = await recorded(org)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      personKey: 'scim:okta-report',
      kind: 'changed',
      before: { name: 'Report' },
      after: { name: 'Report Renamed', managerKey: 'scim:okta-lead' },
      managers: [],
    })
  })

  it('keeps people’s history, and a manager’s past departures, when the provider edits an ID in place or first sends one', async () => {
    const connectionId = generateId()
    const org = await connectedOrganization('scim', connectionId)
    await db.insert(scimConnection).values({ id: connectionId, organizationId: org })
    const lead = await provision(connectionId, 'Lead', 'okta-lead')
    const report = await provision(connectionId, 'Report', null, { manager: lead.id })
    const leaver = await provision(connectionId, 'Leaver', 'okta-leaver', { manager: lead.id })
    const leadMember = generateId()
    await db
      .insert(member)
      .values({ id: leadMember, organizationId: org, userId: lead.userId, role: 'member' })
    await publishScim(org, connectionId)

    const since = new Date(Date.now() - 60_000).toISOString()
    await db.delete(scimUser).where(eq(scimUser.id, leaver.id))
    await db
      .update(scimUser)
      .set({ attributes: sql`jsonb_set(${scimUser.attributes}, '{extra}', '{"title":"Manager"}')` })
      .where(eq(scimUser.id, report.id))
    await publishScim(org, connectionId)
    const seenByLead = (managerPersonId?: string) =>
      findDirectoryChanges({
        principal: createSessionPrincipal({ userId: lead.userId }),
        organizationId: org,
        changedSince: since,
        managerPersonId,
      })
    const all = await seenByLead()
    const ofReports = await seenByLead(leadMember)
    for (const { changes } of [all, ofReports])
      expect(changes.map((change) => `${change.change} ${change.name}`).sort()).toEqual([
        'changed Report',
        'no_longer_in_directory Leaver',
      ])

    const renumber = (id: string, externalId: string) =>
      db.update(scimUser).set({ externalId }).where(eq(scimUser.id, id))
    await renumber(lead.id, 'new-lead')
    await renumber(report.id, 'new-report')
    await publishScim(org, connectionId)
    expect(await seenByLead()).toEqual(all)
    expect(await seenByLead(leadMember)).toEqual(ofReports)
    expect((await recorded(org)).map((event) => event.personKey).sort()).toEqual([
      'scim:new-report',
      'scim:okta-leaver',
    ])
  })
})

describe('listing changes', () => {
  const org = generateId()
  const otherOrg = generateId()
  const ids = {
    admin: generateId(),
    vp: generateId(),
    peer: generateId(),
    unlinked: generateId(),
    outsider: generateId(),
  }
  let since: string

  function listAs(userId: string, filters: ChangeFilters = {}) {
    return findDirectoryChanges({
      principal: createSessionPrincipal({ userId }),
      organizationId: org,
      changedSince: since,
      ...filters,
    })
  }

  const seen = (userId: string, filters: ChangeFilters = {}) =>
    changesSeen(org, userId, since, filters)

  beforeAll(async () => {
    since = new Date(Date.now() - 60_000).toISOString()
    organizations.push(org, otherOrg)
    users.push(...Object.values(ids))
    const now = new Date()
    await db.insert(organization).values([
      { id: org, slug: org, name: 'Listed', createdAt: now },
      { id: otherOrg, slug: otherOrg, name: 'Other', createdAt: now },
    ])
    await db.insert(user).values(
      Object.entries(ids).map(([label, id]) => ({
        id,
        name: label,
        // A member is linked to the directory entry that has their email.
        email:
          label === 'unlinked' || label === 'admin' ? `${id}@example.test` : `${label}@${org}.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db.insert(member).values([
      { id: generateId(), organizationId: org, userId: ids.admin, role: 'admin' },
      { id: generateId(), organizationId: org, userId: ids.vp, role: 'member' },
      { id: generateId(), organizationId: org, userId: ids.peer, role: 'member' },
      { id: generateId(), organizationId: org, userId: ids.unlinked, role: 'member' },
      { id: generateId(), organizationId: otherOrg, userId: ids.outsider, role: 'owner' },
    ])
    await db
      .insert(peopleDirectorySync)
      .values({ organizationId: org, source: 'okta', sourceTarget: 'x.okta.com' })
    const p = (id: string, manager: string | null, fields: Partial<DirectoryPerson> = {}) =>
      person(org, id, manager, fields)
    const stays = [
      p('ceo', null),
      p('vp', 'ceo'),
      p('lead', 'vp'),
      p('peer', 'lead', { title: 'Engineer' }),
      p('other', 'ceo'),
    ]
    await publish(org, [
      ...stays,
      p('leaver', 'lead'),
      p('returner', 'lead'),
      p('unchanged-returner', 'lead'),
    ])
    await publish(org, [
      ...stays.filter((s) => !['peer', 'other'].includes(s.externalId)),
      p('peer', 'lead', { title: 'Senior Engineer' }),
      p('other', 'vp'),
      p('hire', 'lead'),
      p('brief', 'lead'),
    ])
    await publish(org, [
      ...stays.filter((s) => !['peer', 'other'].includes(s.externalId)),
      p('peer', 'lead', { title: 'Senior Engineer' }),
      p('other', 'vp'),
      p('hire', 'lead'),
      p('returner', 'lead', { title: 'Staff Engineer' }),
      p('unchanged-returner', 'lead'),
    ])
  })

  it('shows departures and returns only to an organization admin and the people the person reported to, at any level', async () => {
    const everything = [
      'changed other manager:ceo>vp',
      'changed peer title:Engineer>Senior Engineer',
      'joined brief',
      'joined hire',
      'joined returner (returned) title:Engineer>Staff Engineer',
      'joined unchanged-returner (returned)',
      'no_longer_in_directory brief',
      'no_longer_in_directory leaver',
      'no_longer_in_directory returner',
      'no_longer_in_directory unchanged-returner',
    ]
    expect(await seen(ids.admin)).toEqual({
      changes: everything,
      counts: { joined: 4, changed: 2, no_longer_in_directory: 4 },
    })
    // Two levels above everyone who left.
    expect((await seen(ids.vp)).changes).toEqual(everything)
    // A peer and a member with no directory entry see nobody leave: not someone who joined and
    // left within the window, and a return only as the fields that ended up different.
    const withoutDepartures = {
      changes: [
        'changed other manager:ceo>vp',
        'changed peer title:Engineer>Senior Engineer',
        'changed returner title:Engineer>Staff Engineer',
        'joined hire',
      ],
      counts: { joined: 1, changed: 3, no_longer_in_directory: 0 },
    }
    expect(await seen(ids.peer)).toEqual(withoutDepartures)
    expect(await seen(ids.unlinked)).toEqual(withoutDepartures)
  })

  it('says no_longer_in_directory with the person’s last details and no personId, and gives a current person their personId', async () => {
    const result = await listAs(ids.admin, { changeKinds: ['no_longer_in_directory', 'joined'] })
    const times = result.changes.map((change) => change.at)
    expect(times).toEqual([...times].sort().reverse())
    expect(result.note).toMatch(/published the change, not when it took effect/)
    const leaver = result.changes.find((change) => change.name === 'leaver')
    expect(leaver).toEqual({
      change: 'no_longer_in_directory',
      at: expect.any(String),
      name: 'leaver',
      email: `leaver@${org}.test`,
      title: 'Engineer',
      manager: 'lead',
    })
    const hire = result.changes.find((change) => change.name === 'hire')
    const [entry] = await db
      .select({ id: peopleDirectoryEntry.id })
      .from(peopleDirectoryEntry)
      .where(eq(peopleDirectoryEntry.email, `hire@${org}.test`))
    expect(hire).toMatchObject({ change: 'joined', personId: entry.id })
    expect(result.counts).toEqual({ joined: 4, no_longer_in_directory: 4 })
  })

  it('finds a departure under the people the person reported to, a move under both managers, and any other change under who is above the person now', async () => {
    const [vp] = await db
      .select({ id: peopleDirectoryEntry.id })
      .from(peopleDirectoryEntry)
      .where(eq(peopleDirectoryEntry.email, `vp@${org}.test`))
    const [ceo] = await db
      .select({ id: peopleDirectoryEntry.id })
      .from(peopleDirectoryEntry)
      .where(eq(peopleDirectoryEntry.email, `ceo@${org}.test`))
    expect(
      (await seen(ids.vp, { underPersonId: vp.id, changeKinds: ['no_longer_in_directory'] }))
        .changes
    ).toEqual([
      'no_longer_in_directory brief',
      'no_longer_in_directory leaver',
      'no_longer_in_directory returner',
      'no_longer_in_directory unchanged-returner',
    ])
    // `other` moved from the CEO to the VP: a direct report of both, before and after.
    expect(
      (await seen(ids.admin, { managerPersonId: vp.id, changeKinds: ['changed'] })).changes
    ).toEqual(['changed other manager:ceo>vp'])
    expect((await seen(ids.admin, { managerPersonId: ceo.id })).changes).toEqual([
      'changed other manager:ceo>vp',
    ])
    expect(
      (await seen(ids.admin, { underPersonId: vp.id, changeKinds: ['changed'] })).changes
    ).toEqual(['changed other manager:ceo>vp', 'changed peer title:Engineer>Senior Engineer'])
    // A caller who can't see departures gets the same scopes without them.
    expect((await seen(ids.peer, { underPersonId: vp.id })).changes).toEqual([
      'changed other manager:ceo>vp',
      'changed peer title:Engineer>Senior Engineer',
      'changed returner title:Engineer>Staff Engineer',
      'joined hire',
    ])
    expect((await seen(ids.peer, { managerPersonId: ceo.id })).changes).toEqual([
      'changed other manager:ceo>vp',
    ])
  })

  it('matches filters on the details before or after a change, ignoring case and spacing', async () => {
    expect((await seen(ids.peer, { title: 'senior   engineer' })).changes).toEqual([
      'changed peer title:Engineer>Senior Engineer',
    ])
    // Only the manager-change row and the rows of people titled Engineer before or after match.
    expect((await seen(ids.peer, { query: 'returner', title: 'Engineer' })).changes).toEqual([
      'changed returner title:Engineer>Staff Engineer',
    ])
    expect((await seen(ids.peer, { email: `PEER@${org}.test` })).changes).toEqual([
      'changed peer title:Engineer>Senior Engineer',
    ])
    expect((await seen(ids.peer, { department: 'Platform' })).changes).toEqual([])
  })

  it('refuses a caller from another organization', async () => {
    await expect(listAs(ids.outsider)).rejects.toThrow(OrganizationMembershipNotFoundError)
  })

  it('counts a return as one when the departure is older than the window', async () => {
    const earlier = await connectedOrganization()
    const admin = await addMember(earlier, `admin@${earlier}.test`, 'admin')
    const peer = await addMember(earlier, `peer@${earlier}.test`)
    const stays = [person(earlier, 'boss'), person(earlier, 'peer', 'boss')]
    await publish(earlier, [...stays, person(earlier, 'returner', 'boss')])
    await publish(earlier, stays)
    await db.execute(sql`
      UPDATE ${peopleDirectoryChange} SET published_at = published_at - interval '2 days'
      WHERE organization_id = ${earlier} AND person_key = 'returner'`)
    await publish(earlier, [...stays, person(earlier, 'returner', 'boss', { title: 'Manager' })])
    const window = new Date(Date.now() - 86_400_000).toISOString()
    expect((await changesSeen(earlier, admin, window)).changes).toEqual([
      'joined returner (returned) title:Engineer>Manager',
    ])
    expect((await changesSeen(earlier, peer, window)).changes).toEqual([
      'changed returner title:Engineer>Manager',
    ])
  })
})

describe('who sees what', () => {
  it('keeps a departed person’s earlier changes in the org they left', async () => {
    const org = await connectedOrganization()
    const manager = await addMember(org, `boss@${org}.test`)
    const stays = [person(org, 'boss')]
    await publish(org, [...stays, person(org, 'leaver', 'boss')])
    await publish(org, [...stays, person(org, 'leaver', 'boss', { title: 'Principal' })])
    await publish(org, stays)
    const [boss] = await db
      .select({ id: peopleDirectoryEntry.id })
      .from(peopleDirectoryEntry)
      .where(eq(peopleDirectoryEntry.email, `boss@${org}.test`))
    const window = new Date(Date.now() - 60_000).toISOString()
    expect((await changesSeen(org, manager, window, { underPersonId: boss.id })).changes).toEqual([
      'changed leaver title:Engineer>Principal',
      'no_longer_in_directory leaver',
    ])
  })

  it('hides someone the chart no longer shows from a caller who can’t see departures', async () => {
    const org = await connectedOrganization()
    const admin = await addMember(org, `admin@${org}.test`, 'admin')
    const peer = await addMember(org, `peer@${org}.test`)
    const people = [person(org, 'peer'), person(org, 'suspended')]
    await publish(org, people)
    await publish(org, [people[0], person(org, 'suspended', null, { title: 'Director' })])
    // A suspended Sim account with the person's email hides them from the chart.
    const hidden = await addMember(org, `suspended@${org}.test`)
    await db.update(user).set({ suspendedAt: new Date() }).where(eq(user.id, hidden))
    const window = new Date(Date.now() - 60_000).toISOString()
    expect((await changesSeen(org, admin, window)).changes).toEqual([
      'changed suspended title:Engineer>Director',
    ])
    expect(await changesSeen(org, peer, window)).toEqual({
      changes: [],
      counts: { joined: 0, changed: 0, no_longer_in_directory: 0 },
    })
  })

  it('doesn’t tell a former manager that someone who moved away is gone before the directory says so', async () => {
    const org = await connectedOrganization()
    const former = await addMember(org, `former@${org}.test`)
    const admin = await addMember(org, `admin@${org}.test`, 'admin')
    const managers = [person(org, 'former'), person(org, 'current')]
    await publish(org, [...managers, person(org, 'mover', 'former')])
    await publish(org, [...managers, person(org, 'mover', 'current')])
    const window = new Date(Date.now() - 60_000).toISOString()
    const moved = ['changed mover manager:former>current']
    expect((await changesSeen(org, former, window)).changes).toEqual(moved)
    // Suspending their Sim account hides them from the chart at once, with no departure recorded.
    const account = await addMember(org, `mover@${org}.test`)
    await db.update(user).set({ suspendedAt: new Date() }).where(eq(user.id, account))
    expect((await changesSeen(org, former, window)).changes).toEqual([])
    expect((await changesSeen(org, admin, window)).changes).toEqual(moved)
  })

  it('scopes a return a caller can’t see as one like the plain change it reads as', async () => {
    const org = await connectedOrganization()
    const peer = await addMember(org, `peer@${org}.test`)
    const admin = await addMember(org, `admin@${org}.test`, 'admin')
    const stays = [person(org, 'first'), person(org, 'second'), person(org, 'peer')]
    const title = { title: 'Director' }
    await publish(org, [...stays, person(org, 'plain', 'first'), person(org, 'returner', 'first')])
    await publish(org, [...stays, person(org, 'plain', 'first', title)])
    await publish(org, [
      ...stays,
      person(org, 'plain', 'first', title),
      person(org, 'returner', 'first', title),
    ])
    await publish(org, [
      ...stays,
      person(org, 'plain', 'second', title),
      person(org, 'returner', 'second', title),
    ])
    const [first] = await db
      .select({ id: peopleDirectoryEntry.id })
      .from(peopleDirectoryEntry)
      .where(eq(peopleDirectoryEntry.email, `first@${org}.test`))
    const window = new Date(Date.now() - 60_000).toISOString()
    const under = { underPersonId: first.id }
    expect((await changesSeen(org, peer, window, under)).changes).toEqual([
      'changed plain manager:first>second',
      'changed returner manager:first>second',
    ])
    expect((await changesSeen(org, admin, window, under)).changes).toContain(
      'joined returner (returned) title:Engineer>Director'
    )
  })

  it('still shows a manager the departure of their report who came back under someone else and left again', async () => {
    const org = await connectedOrganization()
    const first = await addMember(org, `first@${org}.test`)
    const stays = [person(org, 'first'), person(org, 'second')]
    await publish(org, [...stays, person(org, 'leaver', 'first')])
    await publish(org, stays)
    await publish(org, [...stays, person(org, 'leaver', 'second')])
    await publish(org, stays)
    const window = new Date(Date.now() - 60_000).toISOString()
    expect((await changesSeen(org, first, window)).changes).toEqual([
      'no_longer_in_directory leaver',
    ])
  })

  it('keeps hiding a return after its departure’s own row is deleted', async () => {
    const org = await connectedOrganization()
    const peer = await addMember(org, `peer@${org}.test`)
    const admin = await addMember(org, `admin@${org}.test`, 'admin')
    const stays = [person(org, 'peer')]
    await publish(org, [...stays, person(org, 'returner')])
    await publish(org, stays)
    await publish(org, [...stays, person(org, 'returner')])
    await db
      .delete(peopleDirectoryChange)
      .where(
        and(eq(peopleDirectoryChange.organizationId, org), eq(peopleDirectoryChange.kind, 'left'))
      )
    const window = new Date(Date.now() - 60_000).toISOString()
    expect((await changesSeen(org, peer, window)).changes).toEqual([])
    expect((await changesSeen(org, admin, window)).changes).toEqual(['joined returner (returned)'])
  })

  it('reads a return as a plain join once the departure is past retention, even if the purge lags', async () => {
    const org = await connectedOrganization()
    const admin = await addMember(org, `admin@${org}.test`, 'admin')
    const stays = [person(org, 'stay')]
    await publish(org, [...stays, person(org, 'returner')])
    await publish(org, stays)
    await db
      .update(peopleDirectoryChange)
      .set({ publishedAt: new Date(Date.now() - 91 * 86_400_000) })
      .where(eq(peopleDirectoryChange.organizationId, org))
    await publish(org, [...stays, person(org, 'returner', null, { title: 'Director' })])
    const window = new Date(Date.now() - 60_000).toISOString()
    expect((await changesSeen(org, admin, window)).changes).toEqual(['joined returner'])
  })

  it('shows a workflow run no departures, even when an admin runs it', async () => {
    const org = await connectedOrganization()
    const admin = await addMember(org, `admin@${org}.test`, 'admin')
    await publish(org, [person(org, 'stay'), person(org, 'leaver')])
    await publish(org, [person(org, 'stay'), person(org, 'hire')])
    const issuedAt = new Date(Date.now() - 1000)
    const run = await findDirectoryChanges({
      principal: {
        kind: 'organization_delegated',
        serviceId: 'executor',
        organizationId: org,
        subjectUserId: admin,
        delegationId: generateId(),
        audience: 'sim:knowledge',
        issuedAt,
        expiresAt: new Date(issuedAt.getTime() + 60_000),
        resourceScope: { workflowId: generateId(), workspaceId: generateId() },
        delegationContext: { kind: 'workflow_execution', workflowId: generateId() },
      },
      organizationId: org,
      changedSince: new Date(Date.now() - 60_000).toISOString(),
    })
    expect(run.changes.map((change) => `${change.change} ${change.name}`)).toEqual(['joined hire'])
    expect(
      (await changesSeen(org, admin, new Date(Date.now() - 60_000).toISOString())).changes
    ).toEqual(['joined hire', 'no_longer_in_directory leaver'])
  })
})

describe('paging', () => {
  it('pages and counts only the changes the caller may see', async () => {
    const org = await connectedOrganization()
    const peer = await addMember(org, `stay@${org}.test`)
    const admin = await addMember(org, `owner@${org}.test`, 'owner')
    const since = new Date(Date.now() - 60_000).toISOString()
    const batch = (prefix: string) =>
      Array.from({ length: 60 }, (_, index) => person(org, `${prefix}-${index}`, 'boss'))
    const stays = [person(org, 'boss'), person(org, 'stay')]
    await publish(org, [...stays, ...batch('old')])
    await publish(org, [...stays, ...batch('new')])

    async function walk(userId: string) {
      const pages: number[] = []
      const names: string[] = []
      let counts: unknown
      let cursor: string | undefined
      do {
        const result = await findDirectoryChanges({
          principal: createSessionPrincipal({ userId }),
          organizationId: org,
          changedSince: since,
          cursor,
        })
        counts ??= result.counts
        pages.push(result.changes.length)
        names.push(...result.changes.map((change) => change.name))
        cursor = result.nextCursor
      } while (cursor)
      return { pages, unique: new Set(names).size, counts }
    }
    expect(await walk(peer)).toEqual({
      pages: [50, 10],
      unique: 60,
      counts: { joined: 60, changed: 0, no_longer_in_directory: 0 },
    })
    expect(await walk(admin)).toEqual({
      pages: [50, 50, 20],
      unique: 120,
      counts: { joined: 60, changed: 0, no_longer_in_directory: 60 },
    })
  })
})

it('deletes changes after 90 days', async () => {
  const org = await connectedOrganization()
  const row = (personKey: string, days: number) =>
    sql`(${generateId()}, ${org}, ${personKey}, 'left', '{}'::text[], now() - make_interval(days => ${days}))`
  await db.execute(sql`
    INSERT INTO ${peopleDirectoryChange} (id, organization_id, person_key, kind, managers, published_at)
    VALUES ${row('expired', 91)}, ${row('kept', 89)}`)
  await sweepActivityHistory(new Date())
  expect((await recorded(org)).map((change) => change.personKey)).toEqual(['kept'])
})

it('never lists a change older than 90 days, even before the cleanup deletes it', async () => {
  const org = await connectedOrganization()
  const admin = await addMember(org, `admin@${org}.test`, 'admin')
  const row = (name: string, days: number) => sql`(${generateId()}, ${org}, ${name}, 'joined',
    ${JSON.stringify({ name })}::jsonb, '{}'::text[], now() - make_interval(days => ${days}))`
  await db.execute(sql`
    INSERT INTO ${peopleDirectoryChange} (id, organization_id, person_key, kind, after, managers, published_at)
    VALUES ${row('expired', 91)}, ${row('kept', 89)}`)
  const window = new Date(Date.now() - 100 * 86_400_000).toISOString()
  expect((await changesSeen(org, admin, window)).changes).toEqual(['joined kept'])
})
