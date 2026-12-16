/**
 * `search_people` counts, against real PostgreSQL: `groupBy` breaks the people a listing would
 * list down by a profile field or by manager, from the same scope as the listing, and the start
 * date filters narrow both and say how many people they leave out for having no start date.
 */
import { db } from '@sim/db'
import {
  member,
  organization,
  peopleDirectoryEntry,
  peopleDirectorySync,
  peopleSlackIdentity,
  user,
} from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { searchPeopleInputSchema } from '@/lib/api/contracts/mothership-assistant-tools'
import { searchDirectoryPeople } from '@/lib/people/directory-lookup'

vi.hoisted(() => vi.stubEnv('PEOPLE', 'true'))

const organizationId = generateId()
const adminId = generateId()
const principal = createSessionPrincipal({ userId: adminId })
const email = (id: string) => `${id}-${organizationId}@example.test`

/** Directory entries, named by their entry ID. */
const chief = generateId()
const leadA = generateId()
const leadB = generateId()
const contractorOne = generateId()
const contractorTwo = generateId()
const contractorThree = generateId()
const designer = generateId()
const wideRoot = generateId()
/** One cost center per report, and two more people in the first, so it is the largest. */
const wideReports = Array.from({ length: 57 }, () => generateId())
const wideCostCenter = (index: number) => `CC-W${String(Math.max(0, index - 2)).padStart(2, '0')}`

/** The search_people input, parsed and looked up as every surface does. */
function find(input: Record<string, unknown>) {
  return searchDirectoryPeople({
    principal,
    organizationId,
    ...searchPeopleInputSchema.parse(input),
  })
}

async function count(input: Record<string, unknown>) {
  const result = await find(input)
  if (!('groups' in result)) throw new Error('Expected counts')
  return result
}

/** Everyone a listing with these filters returns, across every page. */
async function listAll(input: Record<string, unknown>) {
  const ids: string[] = []
  let cursor: string | undefined
  do {
    const result = await find({ ...input, ...(cursor ? { cursor } : {}) })
    if ('person' in result) return [result.person.personId]
    if (!('people' in result)) throw new Error('Expected a listing')
    ids.push(...result.people.map((person) => person.personId))
    cursor = result.nextCursor
  } while (cursor)
  return ids
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: adminId,
    name: 'Administrator',
    email: email(adminId),
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await db
    .insert(organization)
    .values({ id: organizationId, slug: organizationId, name: 'Counts fixture', createdAt: now })
  await db
    .insert(member)
    .values({ id: generateId(), organizationId, userId: adminId, role: 'owner' })
  await db
    .insert(peopleDirectorySync)
    .values({ organizationId, source: 'okta', sourceTarget: 'example.okta.com' })
  const entry = (
    id: string,
    name: string,
    values: Partial<typeof peopleDirectoryEntry.$inferInsert> = {}
  ) => ({
    id,
    organizationId,
    source: 'okta' as const,
    externalId: id,
    email: email(id),
    name,
    ...values,
  })
  await db.insert(peopleDirectoryEntry).values([
    entry(chief, 'Avery Chief', { division: 'Product', startDate: '2020-01-01' }),
    entry(leadA, 'Blair Lead', {
      managerExternalId: chief,
      division: 'Engineering',
      employeeType: 'Employee',
      location: 'New York',
      timezone: 'America/New_York',
      startDate: '2026-10-01',
    }),
    entry(leadB, 'Casey Lead', {
      managerExternalId: chief,
      division: ' engineering ',
      employeeType: ' employee ',
      location: 'new\u00a0 york',
      startDate: '2026-09-30',
    }),
    entry(contractorOne, 'Dana Engineer', {
      managerExternalId: leadA,
      division: 'ENGINEERING',
      employeeType: 'Contractor',
      location: 'New York ',
      startDate: '2026-10-15',
    }),
    entry(contractorTwo, 'Emery Engineer', {
      managerExternalId: leadA,
      division: 'Engineering',
      employeeType: 'Contractor',
    }),
    entry(contractorThree, 'Finley Engineer', {
      managerExternalId: leadB,
      division: '   ',
      employeeType: 'Contractor',
      startDate: '2026-11-01',
    }),
    entry(designer, 'Gray Designer', { managerExternalId: leadB, startDate: '2026-12-01' }),
    entry(wideRoot, 'Wide Root'),
    ...wideReports.map((id, index) =>
      entry(id, `Wide Report ${String(index).padStart(2, '0')}`, {
        managerExternalId: wideRoot,
        costCenter: wideCostCenter(index),
      })
    ),
  ])
  // The directory has no time zone for the designer; their profile shows their Slack one.
  await db.insert(peopleSlackIdentity).values({
    organizationId,
    slackTeamId: 'T1',
    email: email(designer),
    slackUserId: 'U-DESIGNER',
    timezone: 'Europe/Berlin',
  })
})

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(eq(user.id, adminId))
  vi.unstubAllEnvs()
})

it('counts exactly the people a listing with the same filters returns', async () => {
  const scopes = [
    {},
    { underPersonId: chief },
    { underPersonId: chief, employeeType: 'contractor' },
    { managerPersonId: leadA },
    { query: 'engineer' },
    { division: 'engineering', startedAfter: '2026-10-01' },
    { underPersonId: wideRoot },
    { underPersonId: contractorOne },
  ]
  for (const scope of scopes) {
    const listed = await listAll(scope)
    for (const groupBy of ['division', 'manager', 'timezone', 'costCenter']) {
      const { total, groups, unset, other } = await count({ ...scope, groupBy })
      const grouped = groups.reduce((sum, group) => sum + group.count, unset + (other?.people ?? 0))
      expect({ scope, groupBy, total, grouped }).toEqual({
        scope,
        groupBy,
        total: listed.length,
        grouped: listed.length,
      })
    }
  }
})

it('merges values that differ only in case or spacing under their most common spelling, counts blank ones as unset, and lists each group back in full', async () => {
  expect(await count({ underPersonId: chief, groupBy: 'division' })).toMatchObject({
    total: 6,
    groups: [{ value: 'Engineering', count: 4 }],
    unset: 2,
  })
  expect(await count({ underPersonId: chief, groupBy: 'location' })).toMatchObject({
    groups: [{ value: 'New York', count: 3 }],
    unset: 3,
  })
  expect(await count({ underPersonId: chief, groupBy: 'employeeType' })).toMatchObject({
    groups: [
      { value: 'Contractor', count: 3 },
      { value: 'Employee', count: 2 },
    ],
    unset: 1,
  })
  expect(await listAll({ underPersonId: chief, location: 'New York' })).toEqual([
    leadA,
    leadB,
    contractorOne,
  ])
  for (const field of ['division', 'location', 'employeeType']) {
    for (const group of (await count({ underPersonId: chief, groupBy: field })).groups) {
      const listed = await listAll({ underPersonId: chief, [field]: group.value })
      expect({ field, value: group.value, listed: listed.length }).toEqual({
        field,
        value: group.value,
        listed: group.count,
      })
    }
  }
})

it('counts time zones as each profile shows them, from Slack when the directory has none', async () => {
  expect(await count({ underPersonId: chief, groupBy: 'timezone' })).toMatchObject({
    total: 6,
    groups: [
      { value: 'America/New_York', count: 1 },
      { value: 'Europe/Berlin', count: 1 },
    ],
    unset: 4,
  })
})

it('counts each manager’s direct reports in a person’s org, and finds no one under a person with no reports', async () => {
  const managers = await count({ underPersonId: chief, groupBy: 'manager' })
  expect(managers).toMatchObject({
    total: 6,
    groups: [
      { value: 'Avery Chief', personId: chief, count: 2 },
      { value: 'Blair Lead', personId: leadA, count: 2 },
      { value: 'Casey Lead', personId: leadB, count: 2 },
    ],
    unset: 0,
  })
  expect(managers).not.toHaveProperty('other')
  const wholeOrg = await count({ groupBy: 'manager' })
  expect(wholeOrg.groups[0]).toEqual({ value: 'Wide Root', personId: wideRoot, count: 57 })
  expect(wholeOrg.groups.map((group) => group.personId)).not.toContain(contractorOne)
  // The administrator, the chief and the wide org's root have no manager.
  expect(wholeOrg.unset).toBe(3)
  expect(await count({ underPersonId: contractorOne, groupBy: 'division' })).toEqual({
    total: 0,
    groups: [],
    unset: 0,
    note: expect.stringContaining('No one under that person matches'),
  })
})

it('lists the 50 largest values and sums the rest into other, so the totals stay exact', async () => {
  const { total, groups, unset, other } = await count({
    underPersonId: wideRoot,
    groupBy: 'costCenter',
  })
  expect(total).toBe(57)
  expect(groups).toHaveLength(50)
  expect(groups[0]).toEqual({ value: 'CC-W00', count: 3 })
  expect(groups.slice(1).map((group) => group.value)).toEqual(
    Array.from({ length: 49 }, (_, index) => wideCostCenter(index + 3))
  )
  expect(unset).toBe(0)
  expect(other).toEqual({ values: 5, people: 5 })
})

it('keeps start dates on both bounds, and says how many people have no start date', async () => {
  const started = { underPersonId: chief, startedAfter: '2026-10-01' }
  expect(await listAll(started)).toEqual([leadA, contractorOne, contractorThree, designer])
  expect(await find(started)).toMatchObject({ withoutStartDate: 1 })
  expect(await count({ ...started, groupBy: 'employeeType' })).toEqual({
    total: 4,
    groups: [
      { value: 'Contractor', count: 2 },
      { value: 'Employee', count: 1 },
    ],
    unset: 1,
    withoutStartDate: 1,
  })
  expect(await listAll({ ...started, startedBefore: '2026-11-01' })).toEqual([
    leadA,
    contractorOne,
    contractorThree,
  ])
  expect(await find({ underPersonId: chief, startedBefore: '2026-09-30' })).toMatchObject({
    person: { personId: leadB },
    withoutStartDate: 1,
  })
  // No one started then: that is the answer, so nothing points at people outside the organization.
  expect(await find({ startedAfter: '2030-01-01' })).toEqual({ people: [], withoutStartDate: 60 })
  expect(await count({ startedAfter: '2030-01-01', groupBy: 'division' })).toEqual({
    total: 0,
    groups: [],
    unset: 0,
    withoutStartDate: 60,
  })
})

it('rejects counts asked for one person or a page and start dates out of order or in year 0000, and trims start dates', () => {
  const message = (input: Record<string, unknown>) =>
    searchPeopleInputSchema.safeParse(input).error?.issues.map((issue) => issue.message)
  expect(message({ personId: chief, groupBy: 'manager' })).toEqual([
    'Pass either personId or a query with its filters and cursor, not both.',
  ])
  expect(message({ groupBy: 'division', cursor: 'next' })).toEqual([
    'groupBy returns counts, not pages: leave out cursor.',
  ])
  expect(message({ startedAfter: '2026-10-02', startedBefore: '2026-10-01' })).toEqual([
    'startedBefore must be on or after startedAfter.',
  ])
  expect(message({ startedBefore: '0000-12-31' })).toEqual(['There is no year 0000.'])
  expect(searchPeopleInputSchema.parse({ startedAfter: ' 2026-01-01 ' })).toEqual({
    startedAfter: '2026-01-01',
  })
})
