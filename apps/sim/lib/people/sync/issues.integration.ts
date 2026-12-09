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
import { and, eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import {
  configureDirectorySync,
  disconnectDirectorySync,
  getDirectorySync,
  previewDirectorySyncIssues,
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
  title?: unknown
  department?: string
  managerId?: string
  employeeNumber?: string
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

async function issues() {
  return (await readDirectorySyncIssues(organizationId)).issues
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
    issueCounts: { resolved: 1, kept: 0, skipped: 0, changed: 0 },
  })
})

it('skips a new account sharing an email no login settles, keeping the account already in the chart as it was', async () => {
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
      category: 'kept',
      externalId: 'pat',
      resolution: 'needs_review',
      keptPrevious: true,
      login: 'pat.login@example.test',
    }),
    expect.objectContaining({
      category: 'skipped',
      externalId: 'contractor',
      resolution: 'needs_review',
      keptPrevious: false,
      title: 'Temp',
    }),
  ])
  expect(status.issueCounts).toEqual({ resolved: 0, kept: 1, skipped: 1, changed: 0 })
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
    { id: 'new', login: 'not an email', title: 'Contractor' },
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
    expect.objectContaining({
      kind: 'invalid_email',
      externalId: 'kim',
      keptPrevious: true,
      title: 'Changed',
    }),
    expect.objectContaining({
      kind: 'invalid_email',
      externalId: 'new',
      keptPrevious: false,
      email: 'not an email',
      title: 'Contractor',
    }),
  ])
  expect(status.issueCounts).toEqual({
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

it('keeps only the longest-standing of entries an earlier release published with one email', async () => {
  await sync([
    { id: 'first', email: email('first') },
    { id: 'second', email: email('second') },
  ])
  await db
    .update(entry)
    .set({ email: email('shared'), createdAt: new Date('2026-01-01T00:00:00.000Z') })
    .where(and(eq(entry.organizationId, organizationId), eq(entry.externalId, 'first')))
  await db
    .update(entry)
    .set({ email: email('shared') })
    .where(and(eq(entry.organizationId, organizationId), eq(entry.externalId, 'second')))

  await sync([
    { id: 'first', email: email('shared'), login: 'first-login@example.test' },
    { id: 'second', email: email('shared'), login: 'second-login@example.test' },
  ])
  expect([...(await chart()).keys()]).toEqual(['first'])
  expect(await issues()).toEqual([
    expect.objectContaining({ kind: 'duplicate_email', externalId: 'first', keptPrevious: true }),
    expect.objectContaining({ kind: 'duplicate_email', externalId: 'second', keptPrevious: false }),
  ])
})

it('shortens a field over 2,048 characters without a warning', async () => {
  const status = await sync([{ id: 'hire', email: email('hire'), title: 'x'.repeat(2100) }])
  expect((await chart()).get('hire')?.title).toBe('x'.repeat(2048))
  expect(await issues()).toEqual([])
  expect(status.issueCounts.changed).toBe(0)
})

it('publishes an account whose field is not text, keeping the last good value for one already in the chart', async () => {
  await sync([{ id: 'veteran', email: email('veteran'), title: 'Lead' }])

  const status = await sync([
    { id: 'veteran', email: email('veteran'), title: 42, department: 'Sales' },
    { id: 'hire', email: email('hire'), title: 42, department: 'Ops' },
  ])
  const published = await chart()
  expect(published.get('veteran')).toMatchObject({ title: 'Lead', department: 'Sales' })
  expect(published.get('hire')).toMatchObject({ title: null, department: 'Ops' })
  expect(await issues()).toEqual([
    expect.objectContaining({
      kind: 'field_cleared',
      externalId: 'hire',
      fields: ['title'],
      keptPrevious: false,
    }),
    expect.objectContaining({
      kind: 'field_cleared',
      externalId: 'veteran',
      fields: ['title'],
      keptPrevious: true,
    }),
  ])
  expect(status.issueCounts.changed).toBe(2)
})

it('links a manager the directory names by employee number, email or login, in any case', async () => {
  await sync([
    { id: 'boss', email: email('boss'), login: 'Boss.Admin', employeeNumber: 'W100' },
    { id: 'by-number', email: email('by-number'), managerId: 'W100' },
    { id: 'by-email', email: email('by-email'), managerId: ' BOSS@example.test ' },
    { id: 'by-login', email: email('by-login'), managerId: 'boss.admin' },
    { id: 'by-number-case', email: email('by-number-case'), managerId: 'w100' },
  ])
  const published = await chart()
  for (const id of ['by-number', 'by-email', 'by-login', 'by-number-case'])
    expect(published.get(id)?.managerExternalId).toBe('boss')
  expect(await issues()).toEqual([])
})

it('links a manager reference by the first key that matches: Okta ID, then employee number, then email, then login', async () => {
  await sync([
    { id: 'lead', email: email('lead') },
    { id: 'other', email: email('other'), employeeNumber: 'lead' },
    { id: 'report', email: email('report'), managerId: 'lead' },
    { id: 'numbered', email: email('numbered'), employeeNumber: 'chief' },
    { id: 'named', email: email('named'), login: 'chief' },
    { id: 'staff', email: email('staff'), managerId: 'chief' },
    { id: 'mailed', email: email('head') },
    { id: 'logged', email: email('logged'), login: email('head') },
    { id: 'crew', email: email('crew'), managerId: email('head') },
    { id: 'badged', email: email('badged'), employeeNumber: email('desk') },
    { id: 'desk', email: email('desk') },
    { id: 'clerk', email: email('clerk'), managerId: email('desk') },
  ])
  const published = await chart()
  expect(published.get('report')?.managerExternalId).toBe('lead')
  expect(published.get('staff')?.managerExternalId).toBe('numbered')
  expect(published.get('crew')?.managerExternalId).toBe('mailed')
  expect(published.get('clerk')?.managerExternalId).toBe('badged')
  expect(await issues()).toEqual([])
})

it('warns about a manager reference several accounts share, counts one that names nobody, and silently drops one naming its own account', async () => {
  const status = await sync([
    { id: 'twin-a', email: email('twin-a'), employeeNumber: 'E7' },
    { id: 'twin-b', email: email('twin-b'), employeeNumber: 'E7' },
    { id: 'shared', email: email('shared'), managerId: 'E7' },
    { id: 'departed', email: email('departed'), managerId: 'someone-deactivated' },
    { id: 'departed-2', email: email('departed-2'), managerId: 'someone-deactivated' },
    { id: 'solo', email: email('solo'), employeeNumber: 'S1', managerId: 'S1' },
  ])
  const published = await chart()
  for (const id of ['shared', 'departed', 'departed-2', 'solo'])
    expect(published.get(id)?.managerExternalId).toBeNull()
  expect(status.unmatchedManagers).toBe(1)
  expect(await issues()).toEqual([
    expect.objectContaining({
      kind: 'manager_ambiguous',
      externalId: 'shared',
      reference: 'E7',
      category: 'changed',
    }),
  ])
})

it('leaves an unchanged issue row unwritten on the next publish', async () => {
  const accounts = [
    { id: 'a', login: 'no address' },
    { id: 'b', login: 'no address' },
  ]
  const versions = async () => {
    const rows = await db.execute<{ external_id: string; xmin: string }>(
      sql`SELECT external_id, xmin::text FROM people_directory_issue WHERE organization_id = ${organizationId}`
    )
    return Object.fromEntries(rows.map((row) => [row.external_id, row.xmin]))
  }
  await sync(accounts)
  const first = await versions()

  await sync(accounts)
  expect(await versions()).toEqual(first)

  await sync([{ id: 'a', login: 'still no address' }, accounts[1]])
  const changed = await versions()
  expect(changed.a).not.toBe(first.a)
  expect(changed.b).toBe(first.b)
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

it('previews at most three skipped accounts and no settled emails, and exports every warning', async () => {
  const shared = ['s1', 's2', 's3', 's4'].flatMap((key) =>
    ['a', 'b', 'c'].map((suffix) => ({
      id: `${key}-${suffix}`,
      email: `${key}@example.test`,
      login: suffix === 'a' ? `${key}@example.test` : `${key}.${suffix}@example.test`,
    }))
  )
  const unreadable = ['u1', 'u2', 'u3', 'u4'].map((id) => ({ id, login: 'no address' }))
  const status = await sync([...shared, ...unreadable])
  expect(status.issueCounts).toMatchObject({ resolved: 4, skipped: 4 })

  const preview = await previewDirectorySyncIssues(organizationId)
  expect(preview.kept).toEqual([])
  expect(preview.skipped.map((row) => row.externalId)).toEqual(['u1', 'u2', 'u3'])

  const exported = await readDirectorySyncIssues(organizationId)
  expect(exported.issues).toHaveLength(12)
  expect(exported.source).toEqual({ source: 'okta', sourceTarget: 'issues.okta.com' })
})
