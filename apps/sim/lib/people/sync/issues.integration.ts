import { db } from '@sim/db'
import {
  peopleDirectoryEntry as entry,
  peopleDirectoryIssue as issue,
  member,
  organization,
  user,
} from '@sim/db/schema'
import { jsonResponse } from '@sim/testing/helpers/http'
import {
  inputValidationMock,
  inputValidationMockFns,
} from '@sim/testing/mocks/input-validation.mock'
import { generateId } from '@sim/utils/id'
import { and, eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import {
  configureDirectorySync,
  disconnectDirectorySync,
  getDirectorySync,
  listDirectorySyncIssues,
  readDirectorySyncIssues,
  requestDirectorySync,
} from '@/lib/people/sync/service'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)
vi.hoisted(() => vi.stubEnv('PEOPLE', 'true'))

const fetchPage = inputValidationMockFns.mockSecureFetchWithValidation
const organizationId = generateId()
const ownerId = generateId()
const okta = { source: 'okta', domain: 'issues.okta.com', token: 'test-only-token' } as const

interface OktaAccount {
  id: string
  email?: string
  login?: string
  title?: string
  department?: string
  managerId?: string
}

beforeAll(async () => {
  await db.transaction(async (tx) => {
    await tx.insert(organization).values({
      id: organizationId,
      name: 'Directory issues',
      slug: organizationId,
      createdAt: new Date(),
    })
    await tx.insert(user).values({
      id: ownerId,
      name: 'Owner',
      email: `${ownerId}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await tx
      .insert(member)
      .values({ id: generateId(), userId: ownerId, organizationId, role: 'owner' })
  })
})
afterEach(async () => {
  fetchPage.mockReset()
  await disconnectDirectorySync(organizationId)
})
afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(eq(user.id, ownerId))
})

/** Okta serves these pages in order, linking each to the next. */
function serve(...pages: OktaAccount[][]) {
  fetchPage.mockImplementation(async (url) => {
    const page = new URL(url)
    const index = Number(page.searchParams.get('after') ?? 0)
    const records = (pages[index] ?? []).map(({ id, managerId, ...profile }) => ({
      id,
      status: 'ACTIVE',
      profile: { firstName: id, login: profile.email, ...profile, managerId },
    }))
    if (index + 1 >= pages.length) return jsonResponse(records)
    page.searchParams.set('after', String(index + 1))
    return jsonResponse(records, { headers: { Link: `<${page.href}>; rel="next"` } })
  })
}

/** Runs one sync of the directory the fake Okta serves; the first run connects it. */
async function sync(...pages: OktaAccount[][]) {
  serve(...pages)
  const connected = await getDirectorySync(organizationId)
  const status = connected
    ? await requestDirectorySync(organizationId)
    : await configureDirectorySync(organizationId, okta, ownerId)
  expect(status).toMatchObject({ state: 'scheduled', lastError: null })
  return status
}

async function chart() {
  const rows = await db.select().from(entry).where(eq(entry.organizationId, organizationId))
  return new Map(rows.map((row) => [row.externalId, row]))
}

/** Every category, in the order the issues page and the export list them. */
async function issues() {
  return (await readDirectorySyncIssues(organizationId, {})).issues
}

const email = (id: string) => `${id}@example.test`

it('settles an email shared across pages by the account whose login is that email, removing the other from the chart', async () => {
  await sync([{ id: 'admin', email: 'shared@example.test', login: 'admin@example.test' }])
  expect([...(await chart()).keys()]).toEqual(['admin'])

  const status = await sync(
    [{ id: 'admin', email: 'shared@example.test', login: 'admin@example.test' }],
    [{ id: 'owner', email: 'Shared@Example.test', login: 'SHARED@example.test' }]
  )
  const published = await chart()
  expect([...published.keys()]).toEqual(['owner'])
  expect(published.get('owner')?.email).toBe('shared@example.test')
  expect(await issues()).toEqual([
    expect.objectContaining({
      kind: 'duplicate_email',
      externalId: 'admin',
      resolution: 'auto',
      keptPrevious: false,
      chosenName: 'owner',
    }),
  ])
  expect(status).toMatchObject({
    peopleCount: 1,
    issueCounts: { needsReview: 0, resolved: 1, kept: 0, skipped: 0, changed: 0 },
  })
})

it('holds a shared email no login settles for review, keeping the account already in the chart as it was', async () => {
  await sync([{ id: 'pat', email: email('pat'), login: 'pat.login@example.test', title: 'Lead' }])
  const before = (await chart()).get('pat')

  const status = await sync([
    { id: 'pat', email: email('pat'), login: 'pat.login@example.test', title: 'Renamed' },
    { id: 'contractor', email: email('pat'), login: 'contractor@example.test', title: 'Temp' },
  ])
  const published = await chart()
  expect([...published.keys()]).toEqual(['pat'])
  expect(published.get('pat')).toMatchObject({ id: before?.id, title: 'Lead' })
  expect(await issues()).toEqual([
    expect.objectContaining({
      externalId: 'contractor',
      resolution: 'needs_review',
      keptPrevious: false,
      title: 'Temp',
    }),
    expect.objectContaining({
      externalId: 'pat',
      resolution: 'needs_review',
      keptPrevious: true,
      login: 'pat.login@example.test',
    }),
  ])
  expect(status.issueCounts).toEqual({
    needsReview: 1,
    resolved: 0,
    kept: 0,
    skipped: 0,
    changed: 0,
  })
})

it('keeps an account already in the chart that becomes unreadable, with its public ID and reports, and skips a new one', async () => {
  await sync([
    { id: 'kim', email: email('kim'), title: 'Lead' },
    { id: 'lee', email: email('lee'), managerId: 'kim' },
  ])
  const before = await chart()

  const status = await sync([
    { id: 'kim', login: 'kim', title: 'Changed' },
    { id: 'lee', email: email('lee'), managerId: 'kim' },
    { id: 'new', login: 'not an email' },
  ])
  const published = await chart()
  expect([...published.keys()].sort()).toEqual(['kim', 'lee'])
  expect(published.get('kim')).toMatchObject({
    id: before.get('kim')?.id,
    email: email('kim'),
    title: 'Lead',
  })
  expect(published.get('lee')?.managerExternalId).toBe('kim')
  expect(await issues()).toEqual([
    expect.objectContaining({ kind: 'invalid_email', externalId: 'kim', keptPrevious: true }),
    expect.objectContaining({
      kind: 'invalid_email',
      externalId: 'new',
      keptPrevious: false,
      email: 'not an email',
    }),
  ])
  expect(status.issueCounts).toEqual({
    needsReview: 0,
    resolved: 0,
    kept: 1,
    skipped: 1,
    changed: 0,
  })
})

it('removes a kept account whose previous email now belongs to a freshly read account', async () => {
  await sync([{ id: 'old', email: email('sam') }])

  await sync([
    { id: 'old', login: 'broken' },
    { id: 'fresh', email: email('sam') },
  ])
  const published = await chart()
  expect([...published.keys()]).toEqual(['fresh'])
  expect(published.get('fresh')?.email).toBe(email('sam'))
  expect(await issues()).toEqual([
    expect.objectContaining({ kind: 'invalid_email', externalId: 'old', keptPrevious: false }),
  ])
})

it('leaves the chart intact when most of the directory loses its email', async () => {
  const people = Array.from({ length: 60 }, (_, n) => ({
    id: `p${n}`,
    email: email(`p${n}`),
    managerId: n ? 'p0' : undefined,
  }))
  await sync(people)
  const before = await chart()

  const status = await sync(
    people.map((person, n) => (n < 50 ? { id: person.id, managerId: person.managerId } : person))
  )
  const after = await chart()
  expect(after.size).toBe(60)
  for (const [id, row] of before)
    expect(after.get(id)).toMatchObject({
      id: row.id,
      email: row.email,
      managerExternalId: row.managerExternalId,
    })
  expect(status.issueCounts).toEqual({
    needsReview: 0,
    resolved: 0,
    kept: 50,
    skipped: 0,
    changed: 0,
  })
})

it('publishes an account whose field is over 2,048 characters, keeping the last good value for one already in the chart', async () => {
  await sync([{ id: 'veteran', email: email('veteran'), title: 'Lead' }])
  const long = 'x'.repeat(2100)

  const status = await sync([
    { id: 'veteran', email: email('veteran'), title: long, department: 'Sales' },
    { id: 'hire', email: email('hire'), title: long, department: 'Ops' },
  ])
  const published = await chart()
  expect(published.get('veteran')).toMatchObject({ title: 'Lead', department: 'Sales' })
  expect(published.get('hire')).toMatchObject({ title: null, department: 'Ops' })
  expect(await issues()).toEqual([
    expect.objectContaining({ kind: 'field_cleared', externalId: 'hire', fields: ['title'] }),
    expect.objectContaining({ kind: 'field_cleared', externalId: 'veteran', fields: ['title'] }),
  ])
  expect(status.issueCounts.changed).toBe(2)
})

it('replaces the issue list on every publish, carrying forward when an issue began', async () => {
  await sync([
    { id: 'a', login: 'no address' },
    { id: 'b', login: 'no address' },
  ])
  const firstSeen = new Date('2026-01-01T00:00:00.000Z')
  await db
    .update(issue)
    .set({ since: firstSeen })
    .where(and(eq(issue.organizationId, organizationId), eq(issue.externalId, 'a')))

  await sync([
    { id: 'a', login: 'still no address' },
    { id: 'b', email: email('b') },
    { id: 'c', login: 'no address' },
  ])
  const current = new Map((await issues()).map((row) => [row.externalId, row]))
  expect([...current.keys()].sort()).toEqual(['a', 'c'])
  expect(current.get('a')).toMatchObject({
    since: firstSeen.toISOString(),
    email: 'still no address',
  })
  expect(new Date(current.get('c')?.since ?? 0).getTime()).toBeGreaterThan(firstSeen.getTime())
})

it('lists one category at a time and matches a search literally against name, username and email', async () => {
  await sync([
    { id: 'pat', email: 'team@example.test', login: 'pat.login@example.test' },
    { id: 'sam', email: 'team@example.test', login: 'sam.login@example.test' },
    { id: 'pct', login: '50%off' },
    { id: 'raw', login: 'raw' },
  ])

  const review = await listDirectorySyncIssues(organizationId, { category: 'review' })
  expect(review.data.map((row) => row.externalId)).toEqual(['pat', 'sam'])
  const skipped = await listDirectorySyncIssues(organizationId, { category: 'skipped' })
  expect(skipped.data.map((row) => row.externalId)).toEqual(['pct', 'raw'])

  const percent = await listDirectorySyncIssues(organizationId, {
    category: 'skipped',
    search: '%',
  })
  expect(percent.data.map((row) => row.externalId)).toEqual(['pct'])
  const byLogin = await readDirectorySyncIssues(organizationId, { search: 'SAM.LOGIN' })
  expect(byLogin.issues).toEqual([
    expect.objectContaining({ externalId: 'sam', category: 'review' }),
  ])
  expect(byLogin).toMatchObject({
    source: { source: 'okta', sourceTarget: 'issues.okta.com' },
    truncated: false,
  })
})
