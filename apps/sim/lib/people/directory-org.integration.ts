/**
 * A person's whole org in `search_people`, against real PostgreSQL: the size of the org under one
 * person and the listing of everyone in it, across directory entries and native member profiles,
 * with reporting loops, lines deeper than the manager chain, and pagination; and the directory sync status's count of
 * synced people with no manager.
 */
import { db } from '@sim/db'
import {
  member,
  memberProfile,
  organization,
  peopleDirectoryEntry,
  peopleDirectorySync,
  user,
} from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { REFILTERED_CURSOR_MESSAGE } from '@/lib/api/cursor-binding'
import { getPeopleSync } from '@/lib/people/application/directory-sync'
import { findDirectoryPeople, readDirectoryPerson } from '@/lib/people/directory-lookup'

vi.hoisted(() => vi.stubEnv('PEOPLE', 'true'))

const organizationId = generateId()
const adminId = generateId()
const principal = createSessionPrincipal({ userId: adminId })
const email = (id: string) => `${id}-${organizationId}@example.test`

/** Directory entries are named by their entry ID; members by their member ID. */
const chief = generateId()
const vice = generateId()
const viceMember = generateId()
const viceUser = generateId()
const manager = generateId()
const engineerOne = generateId()
const engineerTwo = generateId()
const native = generateId()
const nativeUser = generateId()
const nativeReport = generateId()
const nativeReportUser = generateId()
const orphan = generateId()
const loop = [generateId(), generateId(), generateId()] as const
const depth = Array.from({ length: 30 }, () => generateId())
const wideRoot = generateId()
const wideLeads = Array.from({ length: 3 }, () => generateId())
const wideReports = Array.from({ length: 60 }, () => generateId())
const users = [adminId, viceUser, nativeUser, nativeReportUser]

type Filters = Omit<Parameters<typeof findDirectoryPeople>[0], 'principal' | 'organizationId'>

function find(filters: Filters) {
  return findDirectoryPeople({ principal, organizationId, ...filters })
}

async function listIds(filters: Filters) {
  const result = await find(filters)
  if (!('people' in result)) throw new Error('Expected a list of people')
  return { ids: result.people.map((person) => person.personId), nextCursor: result.nextCursor }
}

const pad = (index: number) => String(index).padStart(2, '0')

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    [
      [adminId, 'Administrator'],
      [viceUser, 'Blake Vice'],
      [nativeUser, 'Finley Native'],
      [nativeReportUser, 'Gray Native'],
    ].map(([id, name]) => ({
      id,
      name,
      email: email(id === viceUser ? vice : id),
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db
    .insert(organization)
    .values({ id: organizationId, slug: organizationId, name: 'Org fixture', createdAt: now })
  await db.insert(member).values([
    { id: generateId(), organizationId, userId: adminId, role: 'owner' },
    { id: viceMember, organizationId, userId: viceUser, role: 'member' },
    { id: native, organizationId, userId: nativeUser, role: 'member' },
    { id: nativeReport, organizationId, userId: nativeReportUser, role: 'member' },
  ])
  // Native profiles under a directory person matched to a member by email.
  await db.insert(memberProfile).values([
    { memberId: native, managerMemberId: viceMember },
    { memberId: nativeReport, managerMemberId: native },
  ])
  await db.insert(peopleDirectorySync).values({
    organizationId,
    source: 'okta',
    sourceTarget: 'example.okta.com',
    lastSuccessAt: now,
  })
  const entry = (id: string, name: string, managerExternalId?: string) => ({
    id,
    organizationId,
    source: 'okta' as const,
    externalId: id,
    email: email(id),
    name,
    managerExternalId,
  })
  await db.insert(peopleDirectoryEntry).values([
    entry(chief, 'Avery Chief'),
    entry(vice, 'Blake Vice', chief),
    entry(manager, 'Cameron Manager', vice),
    entry(engineerOne, 'Dana Engineer', manager),
    entry(engineerTwo, 'Emery Engineer', manager),
    // Publication clears a manager reference it can't match, so a departed manager's report has none.
    entry(orphan, 'Orphan Departed'),
    entry(loop[0], 'Loop One', loop[1]),
    entry(loop[1], 'Loop Two', loop[0]),
    entry(loop[2], 'Loop Three', loop[0]),
    ...depth.map((id, index) => entry(id, `Depth ${pad(index)}`, depth[index - 1])),
    entry(wideRoot, 'Wide Root'),
    ...wideLeads.map((id, index) => entry(id, `Wide Lead ${index}`, wideRoot)),
    ...wideReports.map((id, index) => entry(id, `Wide Report ${pad(index)}`, wideLeads[index % 3])),
  ])
})

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(inArray(user.id, users))
  vi.unstubAllEnvs()
})

it('counts everyone under a person across directory and native reporting lines', async () => {
  const size = async (personId: string) => {
    const { person } = await readDirectoryPerson({ principal, organizationId, personId })
    return [person.totalDirectReports, person.totalOrgSize]
  }
  expect(await size(chief)).toEqual([1, 6])
  expect(await size(viceMember)).toEqual([2, 5])
  expect(await size(native)).toEqual([1, 1])
  expect(await size(engineerOne)).toEqual([0, 0])
})

it('lists everyone under a person at any depth, not the person themselves', async () => {
  const everyone = [viceMember, manager, engineerOne, engineerTwo, native, nativeReport]
  expect(await listIds({ underPersonId: chief })).toEqual({ ids: everyone, nextCursor: undefined })
  // A member's directory entry ID names the same person as their member ID.
  expect((await listIds({ underPersonId: vice })).ids).toEqual(everyone.slice(1))
  expect((await listIds({ underPersonId: viceMember })).ids).toEqual(everyone.slice(1))
})

it('answers whether someone is in a person’s org with a name filter', async () => {
  expect(await find({ underPersonId: chief, name: 'dana' })).toMatchObject({
    person: {
      personId: engineerOne,
      managerChain: [{ personId: manager }, { personId: viceMember }, { personId: chief }],
    },
  })
  expect(await find({ underPersonId: manager, name: 'finley' })).toMatchObject({
    people: [],
    note: expect.stringContaining('No one under that person matches'),
  })
  expect(await find({ underPersonId: generateId() })).toMatchObject({
    people: [],
    note: expect.stringContaining('No one under that person matches'),
  })
  expect((await listIds({ underPersonId: chief, name: 'engineer' })).ids).toEqual([
    engineerOne,
    engineerTwo,
  ])
})

it('ends at a reporting loop without listing the person twice or under themselves', async () => {
  expect((await listIds({ underPersonId: loop[0] })).ids).toEqual([loop[2], loop[1]])
  const { person } = await readDirectoryPerson({ principal, organizationId, personId: loop[0] })
  expect(person.totalOrgSize).toBe(2)
})

it('follows a reporting line deeper than the manager chain shows', async () => {
  expect((await listIds({ underPersonId: depth[0] })).ids).toEqual(depth.slice(1))
  const { person } = await readDirectoryPerson({ principal, organizationId, personId: depth[0] })
  expect(person.totalOrgSize).toBe(depth.length - 1)
})

it('pages through a large org once each, and rejects a cursor minted for another person', async () => {
  const first = await listIds({ underPersonId: wideRoot })
  expect(first.ids).toHaveLength(50)
  expect(first.nextCursor).toBeDefined()
  const second = await listIds({ underPersonId: wideRoot, cursor: first.nextCursor })
  expect(second.nextCursor).toBeUndefined()
  expect([...first.ids, ...second.ids].sort()).toEqual([...wideLeads, ...wideReports].sort())
  await expect(find({ underPersonId: chief, cursor: first.nextCursor })).rejects.toThrow(
    REFILTERED_CURSOR_MESSAGE
  )
})

it('reports how many synced people have no manager and lead no one', async () => {
  const id = () => generateId()
  // A synced leader whose only report is a native member, matched to their account by email.
  const [soloEntry, soloUser, soloMember, soloReportUser, soloReport] = [
    id(),
    id(),
    id(),
    id(),
    id(),
  ]
  // A synced person whose only report is a stale profile link from Blake Vice, whom the directory
  // places under the chief: the chart follows the directory, so this person leads no one.
  const [staleEntry, staleUser, staleMember] = [id(), id(), id()]
  users.push(soloUser, soloReportUser, staleUser)
  const now = new Date()
  await db.insert(user).values(
    [
      [soloUser, email(soloEntry)],
      [soloReportUser, email(soloReportUser)],
      [staleUser, email(staleEntry)],
    ].map(([userId, address]) => ({
      id: userId,
      name: 'Count fixture',
      email: address,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(member).values([
    { id: soloMember, organizationId, userId: soloUser, role: 'member' },
    { id: soloReport, organizationId, userId: soloReportUser, role: 'member' },
    { id: staleMember, organizationId, userId: staleUser, role: 'member' },
  ])
  await db.insert(memberProfile).values([
    { memberId: soloReport, managerMemberId: soloMember },
    { memberId: viceMember, managerMemberId: staleMember },
  ])
  await db.insert(peopleDirectoryEntry).values(
    [
      [soloEntry, 'Solo Lead'],
      [staleEntry, 'Stale Lead'],
    ].map(([entryId, name]) => ({
      id: entryId,
      organizationId,
      source: 'okta' as const,
      externalId: entryId,
      email: email(entryId),
      name,
    }))
  )
  const { sync } = await getPeopleSync.execute({ principal, input: { organizationId } })
  // The report whose manager left and the stale leader. The chief, the depth chain's head, the
  // wide org's root and the solo leader lead someone, so they are not counted.
  expect(sync?.peopleWithoutManager).toBe(2)
})
