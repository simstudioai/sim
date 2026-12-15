/**
 * The fields and filters `search_people` reads from the People directory, against real
 * PostgreSQL: start dates, time zones, cost centers, divisions and employee types from the
 * directory source, Slack identities matched by email, the reporting line on each listed person,
 * and the per-field filters.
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
import { findDirectoryPeople } from '@/lib/people/directory-lookup'

vi.hoisted(() => vi.stubEnv('PEOPLE', 'true'))

const organizationId = generateId()
const adminId = generateId()
const lead = generateId()
const engineer = generateId()
const designer = generateId()
const email = (name: string) => `${name}-${organizationId}@example.test`
const principal = createSessionPrincipal({ userId: adminId })

type Filters = Omit<Parameters<typeof findDirectoryPeople>[0], 'principal' | 'organizationId'>

function find(filters: Filters) {
  return findDirectoryPeople({ principal, organizationId, ...filters })
}

beforeAll(async () => {
  await db.insert(user).values({
    id: adminId,
    name: 'Administrator',
    email: email('admin'),
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db.insert(organization).values({
    id: organizationId,
    slug: organizationId,
    name: 'Fields fixture',
    createdAt: new Date(),
  })
  await db
    .insert(member)
    .values({ id: generateId(), organizationId, userId: adminId, role: 'owner' })
  await db
    .insert(peopleDirectorySync)
    .values({ organizationId, source: 'okta', sourceTarget: 'example.okta.com' })
  const entry = (id: string, values: Partial<typeof peopleDirectoryEntry.$inferInsert>) => ({
    id,
    organizationId,
    source: 'okta' as const,
    externalId: id,
    email: email(id),
    name: id,
    ...values,
  })
  await db.insert(peopleDirectoryEntry).values([
    entry(lead, {
      name: 'Morgan Lead',
      title: 'Engineering Director',
      department: 'Platform Engineering',
      location: 'Austin, TX',
      startDate: '2020-01-15',
      timezone: 'America/Chicago',
      costCenter: 'CC-100 Engineering',
      division: 'Product Division',
      employeeType: 'Employee',
    }),
    entry(engineer, {
      name: 'Riley Engineer',
      title: 'Software Engineer',
      department: 'Platform Engineering',
      location: 'Remote',
      managerExternalId: lead,
      costCenter: 'CC-100 Engineering',
      employeeType: 'Contractor',
    }),
    entry(designer, {
      name: 'Casey Designer',
      title: 'Product Designer',
      department: 'Design',
      location: 'Austin, TX',
      managerExternalId: lead,
    }),
  ])
  await db.insert(peopleSlackIdentity).values([
    {
      organizationId,
      slackTeamId: 'T1',
      email: email(engineer),
      slackUserId: 'U-ENGINEER',
      timezone: 'Europe/Berlin',
    },
    {
      organizationId,
      slackTeamId: 'T1',
      email: email(lead),
      slackUserId: 'U-LEAD',
      timezone: 'Asia/Tokyo',
    },
  ])
})

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(eq(user.id, adminId))
  vi.unstubAllEnvs()
})

it('lists each person with their manager, direct report count, start date, time zone and Slack ID', async () => {
  const result = await find({ location: 'austin' })
  expect(result).toMatchObject({
    people: [
      {
        personId: designer,
        manager: 'Morgan Lead',
        managerPersonId: lead,
        managerEmail: email(lead),
        totalDirectReports: 0,
      },
      {
        personId: lead,
        startDate: '2020-01-15',
        timezone: 'America/Chicago',
        slackUserId: 'U-LEAD',
        totalDirectReports: 2,
      },
    ],
  })
})

it('narrows by each field ignoring case, matching employee type whole and the rest anywhere', async () => {
  const ids = async (filters: Filters) => {
    const result = await find(filters)
    return 'people' in result ? result.people.map((p) => p.personId) : [result.person.personId]
  }
  expect(await ids({ department: 'platform' })).toEqual([lead, engineer])
  expect(await ids({ title: 'designer', location: 'austin' })).toEqual([designer])
  expect(await ids({ name: 'RILEY' })).toEqual([engineer])
  expect(await ids({ managerPersonId: lead })).toEqual([designer, engineer])
  expect(await ids({ department: 'platform', location: 'remote', query: 'software' })).toEqual([
    engineer,
  ])
  expect(await ids({ costCenter: 'cc-100' })).toEqual([lead, engineer])
  expect(await ids({ division: 'PRODUCT' })).toEqual([lead])
  expect(await ids({ employeeType: 'CONTRACTOR' })).toEqual([engineer])
  expect(await ids({ employeeType: 'contract' })).toEqual([])
  expect(await ids({ costCenter: 'engineering', employeeType: 'employee' })).toEqual([lead])
})

it('returns cost center, division and employee type when recorded, and leaves them out when not', async () => {
  const result = await find({ managerPersonId: lead })
  if (!('people' in result)) throw new Error('Expected a list of people')
  const [design, engineering] = result.people
  expect(engineering).toMatchObject({
    personId: engineer,
    costCenter: 'CC-100 Engineering',
    employeeType: 'Contractor',
  })
  expect(engineering).not.toHaveProperty('division')
  expect(design.personId).toBe(designer)
  for (const field of ['costCenter', 'division', 'employeeType'])
    expect(design).not.toHaveProperty(field)
  expect(await find({ email: email(lead) })).toMatchObject({
    person: {
      costCenter: 'CC-100 Engineering',
      division: 'Product Division',
      employeeType: 'Employee',
    },
  })
})

it('finds the one person with an email, taking the Slack time zone when the source has none', async () => {
  const result = await find({ email: ` ${email(engineer).toUpperCase()} ` })
  expect(result).toMatchObject({
    person: {
      personId: engineer,
      timezone: 'Europe/Berlin',
      slackUserId: 'U-ENGINEER',
      managerChain: [{ personId: lead }],
    },
  })
  expect(await find({ email: email('nobody') })).toMatchObject({ people: [] })
})
