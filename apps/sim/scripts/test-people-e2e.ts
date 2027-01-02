import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { assertDisposableTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { generateId, generateShortId } from '@sim/utils/id'
import { isRecordLike } from '@sim/utils/object'
import { makeSignature } from 'better-auth/crypto'
import postgres from 'postgres'

/**
 * Exercises the People page's API over real HTTP against a running local app (with
 * `PEOPLE=true`) and a disposable local PostgreSQL database. SQL seeds organizations and their
 * members. Set PEOPLE_E2E_SCREENSHOT_DIR to exercise the signed-in browser and save its views.
 * Every import, edit, and read crosses the real app boundary, and membership changes
 * are made in SQL to prove the database keeps profiles and reporting lines consistent.
 */
const logger = createLogger('PeopleE2E')

/**
 * Answers the cookie consent card whenever it appears, the way a visitor would. It shows only
 * where the visitor's jurisdiction asks for consent, after the page loads, and on a phone-width
 * viewport it docks over the chart's controls, so taps beneath it would never land.
 */
async function answerConsentPrompt(page: Page) {
  const prompt = page.getByRole('region', { name: 'Cookie preferences' })
  await page.addLocatorHandler(prompt, () =>
    prompt
      .getByRole('button', { name: /^(Reject all|Accept all)$/ })
      .first()
      .click()
  )
}

function requiredEnvironment(name: string): string {
  const value = process.env[name]
  assert(value, `${name} must be explicitly provided`)
  return value
}

const baseUrl = new URL(requiredEnvironment('PEOPLE_E2E_BASE_URL'))
const databaseUrl = assertDisposableTestDatabaseUrl(requiredEnvironment('PEOPLE_E2E_DATABASE_URL'))
const authSecret = requiredEnvironment('PEOPLE_E2E_AUTH_SECRET')
const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]'])
assert(loopbackHosts.has(baseUrl.hostname), 'The app must use a loopback host')
assert.equal(baseUrl.protocol, 'http:', 'The app must use local HTTP')
assert.equal(baseUrl.pathname, '/', 'App URL must be an origin without a path')
assert(!baseUrl.username && !baseUrl.password, 'App URL must not contain credentials')
assert(authSecret.length >= 32, 'Use a local auth secret of at least 32 characters')

const sql = postgres(databaseUrl.toString(), { max: 2 })
const organizationIds: string[] = []
const userIds: string[] = []
const checks: { name: string; status: 'passed' | 'failed'; durationMs: number; error?: string }[] =
  []
const startedAt = new Date().toISOString()
let requestCount = 0

interface Member {
  userId: string
  memberId: string
  orgId: string
  email: string
  cookie: string
}

async function api(
  member: Member,
  path: string,
  { method = 'GET', body, expected = 200 }: { method?: string; body?: unknown; expected?: number }
): Promise<Record<string, unknown>> {
  const headers = new Headers({ 'User-Agent': 'Sim-local-people-E2E', Origin: baseUrl.origin })
  headers.set('Cookie', `better-auth.session_token=${member.cookie}`)
  if (body !== undefined) headers.set('Content-Type', 'application/json')
  const response = await fetch(
    new URL(`/api/organizations/${member.orgId}/people${path}`, baseUrl),
    {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(120_000),
    }
  )
  requestCount++
  const text = await response.text()
  assert.equal(response.status, expected, `${method} ${path}: ${response.status} ${text}`)
  const parsed: unknown = text ? JSON.parse(text) : {}
  assert(isRecordLike(parsed), 'Expected a JSON object')
  return parsed
}

function importRows(member: Member, csv: string, apply: boolean, expected = 200) {
  const [headerLine, ...lines] = csv.trim().split('\n')
  const headers = headerLine.split(',')
  const rows = lines.map((line) => line.split(','))
  return api(member, '/import', { method: 'POST', body: { headers, rows, apply }, expected })
}

async function person(member: Member, memberId: string) {
  const result = await api(member, `/${memberId}`, {})
  assert(isRecordLike(result.person), 'Expected a person')
  return result as {
    person: Record<string, unknown> & {
      manager: { memberId: string } | null
      managerMemberId: string | null
    }
    chain: { memberId: string }[]
    reports: { memberId: string }[]
    totalReports: number
  }
}

async function profileRow(memberId: string) {
  const [row] = await sql<
    { title: string | null; department: string | null; manager_member_id: string | null }[]
  >`select title, department, manager_member_id from member_profile where member_id = ${memberId}`
  return row ?? null
}

async function check(name: string, run: () => Promise<void>) {
  const started = performance.now()
  try {
    await run()
    checks.push({ name, status: 'passed', durationMs: Math.round(performance.now() - started) })
    logger.info(`PASS ${name}`)
  } catch (error) {
    checks.push({
      name,
      status: 'failed',
      durationMs: Math.round(performance.now() - started),
      error: getErrorMessage(error),
    })
    throw error
  }
}

async function seedOrganization(): Promise<string> {
  const orgId = generateId()
  organizationIds.push(orgId)
  await sql`insert into organization (id, name, slug, created_at)
    values (${orgId}, 'People E2E', ${`people-e2e-${generateShortId().toLowerCase()}`}, now())`
  return orgId
}

async function seedMember(
  orgId: string,
  role: 'owner' | 'admin' | 'member',
  label: string
): Promise<Member> {
  const userId = generateId()
  const memberId = generateId()
  userIds.push(userId)
  const email = `${label.toLowerCase().replaceAll(' ', '-')}-${userId.slice(0, 8)}@people-e2e.test`
  const token = generateShortId()
  await sql.begin(async (tx) => {
    await tx`insert into "user" (id, name, email, normalized_email, email_verified, created_at, updated_at)
      values (${userId}, ${label}, ${email}, ${email}, true, now(), now())`
    await tx`insert into user_stats (id, user_id) values (${generateId()}, ${userId})`
    await tx`insert into member (id, user_id, organization_id, role)
      values (${memberId}, ${userId}, ${orgId}, ${role})`
    await tx`insert into session (id, token, user_id, active_organization_id, expires_at, created_at, updated_at)
      values (${generateId()}, ${token}, ${userId}, ${orgId}, now() + interval '1 day', now(), now())`
  })
  return {
    userId,
    memberId,
    orgId,
    email,
    cookie: encodeURIComponent(`${token}.${await makeSignature(token, authSecret)}`),
  }
}

async function seedBrowserWorkspace(viewer: Member) {
  const id = generateId()
  await sql.begin(async (tx) => {
    await tx`insert into project (id, name, owner_id, organization_id)
      values (${id}, 'People test project', ${viewer.userId}, ${viewer.orgId})`
    await tx`insert into workspace (id, project_id, name, owner_id, billed_account_user_id, organization_id)
      values (${id}, ${id}, 'People test workspace', ${viewer.userId}, ${viewer.userId}, ${viewer.orgId})`
    await tx`insert into permissions (id, user_id, entity_type, entity_id, permission_type)
      values (${generateId()}, ${viewer.userId}, 'workspace', ${id}, 'admin')`
  })
}

async function run() {
  const orgId = await seedOrganization()
  const owner = await seedMember(orgId, 'owner', 'Grace')
  const ada = await seedMember(orgId, 'member', 'Ada')
  const linus = await seedMember(orgId, 'member', 'Linus')
  const outsider = await seedMember(await seedOrganization(), 'owner', 'Outsider')

  await check('members see everyone in their organization, and no one else does', async () => {
    const { people } = await api(ada, '', {})
    assert(Array.isArray(people) && people.length === 3, `Expected 3 people, got ${people}`)
    await api({ ...outsider, orgId }, '', { expected: 404 })
    await api({ ...outsider, orgId }, `/${ada.memberId}`, { expected: 404 })
    await api(outsider, `/${ada.memberId}`, { expected: 404 })
  })

  await check('only administrators import or edit people data', async () => {
    await importRows(ada, `email,title\n${ada.email},Engineer`, false, 403)
    await api(ada, `/${ada.memberId}`, {
      method: 'PUT',
      body: {
        title: 'x',
        department: null,
        location: null,
        startDate: null,
        managerMemberId: null,
      },
      expected: 403,
    })
  })

  await check(
    'sync settings and credentials are restricted to this organization’s admins',
    async () => {
      const credentials = { source: 'okta', domain: 'untrusted.invalid', token: 'test-only-token' }
      for (const [subject, denial] of [
        [ada, 403],
        [{ ...outsider, orgId }, 404],
      ] as const) {
        await api(subject, '/sync', { expected: denial })
        await api(subject, '/sync/issues', { expected: denial })
        await api(subject, '/sync/issues/export', { expected: denial })
        await api(subject, '/sync', { method: 'PUT', body: credentials, expected: denial })
        await api(subject, '/sync/run', { method: 'POST', expected: denial })
        await api(subject, '/sync', { method: 'DELETE', expected: denial })
      }
      await api(owner, '/sync', { method: 'PUT', body: credentials, expected: 400 })
      assert.equal((await api(owner, '/sync', {})).sync, null)
      assert.deepEqual(await api(owner, '/sync/issues', {}), { kept: [], skipped: [] })
      const exported = await fetch(
        new URL(`/api/organizations/${owner.orgId}/people/sync/issues/export`, baseUrl),
        {
          headers: {
            'User-Agent': 'Sim-local-people-E2E',
            Origin: baseUrl.origin,
            Cookie: `better-auth.session_token=${owner.cookie}`,
          },
          redirect: 'manual',
          signal: AbortSignal.timeout(120_000),
        }
      )
      requestCount++
      assert.equal(exported.status, 200)
      assert.match(exported.headers.get('content-type') ?? '', /^text\/csv/)
      assert.match(exported.headers.get('content-disposition') ?? '', /^attachment; filename="/)
      assert.equal(exported.headers.get('x-export-truncated'), '0')
      assert.equal((await exported.text()).split('\n')[0].split(',')[0], 'Category')
    }
  )

  await check('the graph is scoped to the viewer and the routed organization', async () => {
    await api(ada, `/${outsider.memberId}`, { expected: 404 })
    const graph = await api(ada, '/graph', {})
    assert.equal(graph.viewerId, ada.memberId, 'The graph names the viewer')
    assert(Array.isArray(graph.people) && graph.people.length === 3)
    assert.equal(graph.truncated, false)
    await api({ ...outsider, orgId }, '/graph', { expected: 404 })
    await api(ada, '/import', {
      method: 'POST',
      body: { source: 'directory', apply: false },
      expected: 403,
    })
  })

  await check(
    'direct provider reads require administrator access and refuse external Okta hosts',
    async () => {
      const body = {
        source: 'okta',
        domain: 'outside.invalid',
        token: 'fixture-token',
        apply: false,
      }
      await api(ada, '/import', { method: 'POST', body, expected: 403 })
      await api(owner, '/import', { method: 'POST', body, expected: 400 })
      await api(ada, '/import', {
        method: 'POST',
        body: { source: 'entra', token: 'fixture-token', apply: false },
        expected: 403,
      })
    }
  )

  const csv = [
    'Work Email,Job Title,Dept,City,Country,Hire Date,Manager Email',
    `${ada.email.toUpperCase()},Engineer,Platform,Berlin,Germany,3/4/2021,${owner.email}`,
    `${linus.email},Kernel Lead,Platform,,Finland,2019-07-01,${ada.email}`,
    `${owner.email},CEO,Leadership,Austin,United States,2018-01-15,`,
    `stranger@people-e2e.test,Ghost,Nowhere,,,,`,
    `${ada.email},Duplicate,Platform,,,,`,
    `${outsider.email},Spy,Leadership,,,,`,
    `not-an-email,X,Y,,,,`,
    `${linus.email.toUpperCase()},Again,,,,,`,
  ].join('\n')

  await check('a preview reports every change and issue and writes nothing', async () => {
    const preview = await importRows(owner, csv, false)
    assert.equal(preview.applied, false)
    assert.equal(preview.updated, 3)
    assert.equal(preview.skipped, 5)
    assert.equal(preview.warnings, 0)
    assert.deepEqual(
      (preview.issues as { row: number; message: string }[]).map((issue) => [
        issue.row,
        issue.message,
      ]),
      [
        [5, 'Not a member of this organization'],
        [6, 'Already listed in row 2'],
        [7, 'Not a member of this organization'],
        [8, 'Enter a valid email address'],
        [9, 'Already listed in row 3'],
      ]
    )
    assert.equal(await profileRow(ada.memberId), null)
  })

  await check(
    'applying writes profiles, resolves managers by email, and is idempotent',
    async () => {
      const applied = await importRows(owner, csv, true)
      assert.equal(applied.updated, 3)
      const adaProfile = await person(owner, ada.memberId)
      assert.equal(adaProfile.person.title, 'Engineer')
      assert.equal(adaProfile.person.location, 'Berlin, Germany')
      assert.equal(adaProfile.person.startDate, '2021-03-04')
      assert.equal(adaProfile.person.manager?.memberId, owner.memberId)
      assert.equal(await profileRow(outsider.memberId), null)
      const again = await importRows(owner, csv, true)
      assert.equal(again.updated, 0)
      assert.equal(again.unchanged, 3)
    }
  )

  await check(
    'the graph links each person to their manager and a profile counts direct reports',
    async () => {
      const graph = await api(linus, '/graph', {})
      const managers = new Map(
        (graph.people as { memberId: string; managerId: string | null }[]).map((p) => [
          p.memberId,
          p.managerId,
        ])
      )
      assert.equal(managers.get(linus.memberId), ada.memberId)
      assert.equal(managers.get(ada.memberId), owner.memberId)
      assert.equal(managers.get(owner.memberId), null)
      const ownerProfile = await person(linus, owner.memberId)
      assert.equal(ownerProfile.totalReports, 1)
      assert.deepEqual(
        ownerProfile.reports.map((r) => r.memberId),
        [ada.memberId]
      )
      assert.deepEqual((await person(linus, linus.memberId)).reports, [])
    }
  )

  await check('profiles show the reporting chain above and the reports below', async () => {
    const linusProfile = await person(ada, linus.memberId)
    assert.deepEqual(
      linusProfile.chain.map((entry) => entry.memberId),
      [ada.memberId, owner.memberId]
    )
    const ownerProfile = await person(ada, owner.memberId)
    assert.deepEqual(
      ownerProfile.reports.map((entry) => entry.memberId),
      [ada.memberId]
    )
  })

  await check('search narrows the list', async () => {
    const kernel = await api(ada, '?search=kernel', {})
    assert.equal((kernel.people as unknown[]).length, 1)
    await api(ada, '?cursor=not-a-cursor', { expected: 400 })
  })

  await check('reporting loops and foreign managers are refused', async () => {
    const body = { title: 'CEO', department: 'Leadership', location: null, startDate: null }
    for (const [managerMemberId, message] of [
      [linus.memberId, 'That manager reports to this person'],
      [owner.memberId, "A person can't be their own manager"],
      [outsider.memberId, 'The manager must be a member of this organization'],
    ]) {
      const refused = await api(owner, `/${owner.memberId}`, {
        method: 'PUT',
        body: { ...body, managerMemberId },
        expected: 400,
      })
      assert.equal(refused.error, message)
    }
    const loop = await importRows(owner, `email,manager_email\n${owner.email},${linus.email}`, true)
    assert.equal(loop.updated, 0)
    assert.equal(loop.warnings, 1)
    assert.equal((await profileRow(owner.memberId))?.manager_member_id, null)
  })

  await check('an edit replaces the profile and blank values clear it', async () => {
    await api(owner, `/${linus.memberId}`, {
      method: 'PUT',
      body: {
        title: '  Principal Engineer ',
        department: '',
        location: null,
        startDate: '2019-07-01',
        managerMemberId: owner.memberId,
      },
    })
    const row = await profileRow(linus.memberId)
    assert.equal(row?.title, 'Principal Engineer')
    assert.equal(row?.department, null)
    assert.equal(row?.manager_member_id, owner.memberId)
  })

  await check(
    "an edit keeps a suspended manager it doesn't change, and refuses one as a new manager",
    async () => {
      const margaret = await seedMember(orgId, 'member', 'Margaret')
      const edit = (memberId: string, body: Record<string, unknown>, expected = 200) =>
        api(owner, `/${memberId}`, { method: 'PUT', body, expected })
      await edit(ada.memberId, {
        title: 'Engineer',
        department: 'Platform',
        location: 'Berlin, Germany',
        startDate: '2021-03-04',
        managerMemberId: margaret.memberId,
      })
      await sql`update "user" set suspended_at = now() where id = ${margaret.userId}`

      const { person: shown } = await person(owner, ada.memberId)
      assert.equal(shown.manager, null, 'A suspended manager is not shown')
      assert.equal(shown.managerMemberId, margaret.memberId, 'The stored link is still reported')
      const saved = await edit(ada.memberId, {
        title: 'Staff Engineer',
        department: shown.department,
        location: shown.location,
        startDate: shown.startDate,
        managerMemberId: shown.managerMemberId,
      })
      assert(isRecordLike(saved.person), 'Expected a person')
      assert.equal(saved.person.managerMemberId, margaret.memberId)
      const row = await profileRow(ada.memberId)
      assert.equal(row?.title, 'Staff Engineer')
      assert.equal(row?.manager_member_id, margaret.memberId)

      const refused = await edit(
        linus.memberId,
        {
          title: 'Principal Engineer',
          department: null,
          location: null,
          startDate: '2019-07-01',
          managerMemberId: margaret.memberId,
        },
        400
      )
      assert.equal(refused.error, 'The manager must be a member of this organization')
      assert.equal((await profileRow(linus.memberId))?.manager_member_id, owner.memberId)

      await edit(ada.memberId, {
        title: 'Staff Engineer',
        department: shown.department,
        location: shown.location,
        startDate: shown.startDate,
        managerMemberId: owner.memberId,
      })
      assert.equal((await profileRow(ada.memberId))?.manager_member_id, owner.memberId)
    }
  )

  await check(
    'leaving the organization removes the profile and clears reporting lines',
    async () => {
      await sql`delete from member where id = ${owner.memberId}`
      assert.equal(await profileRow(owner.memberId), null)
      assert.equal((await profileRow(ada.memberId))?.manager_member_id, null)
      assert.equal((await profileRow(linus.memberId))?.manager_member_id, null)
    }
  )

  await check('imports and edits are audited', async () => {
    const expected = { 'org_people.imported': 3, 'org_member.profile_updated': 4 }
    let counts: Record<string, number> = {}
    for (let attempt = 0; attempt < 20; attempt++) {
      const rows = await sql<
        { action: string; count: number }[]
      >`select action, count(*)::int as count
        from audit_log where resource_id = ${orgId} and action in ${sql(Object.keys(expected))}
        group by action`
      counts = Object.fromEntries(rows.map((row) => [row.action, row.count]))
      if (Object.entries(expected).every(([action, count]) => counts[action] === count)) break
      await sleep(250)
    }
    assert.deepEqual(counts, expected, 'Previews are not audited; each apply and edit is')
  })

  const teamOrg = await seedOrganization()
  const lead = await seedMember(teamOrg, 'owner', 'Maya Chen')
  const teammates: Member[] = []
  const roster = [
    ['Amara Cole', 'Staff Engineer for Infrastructure Reliability and Developer Experience'],
    ['Ben Ortega', 'Design Lead'],
    ['Elena Park', 'Product Manager'],
    ['Felix Ward', 'Platform Lead'],
    ['Lena Ali', 'Research Lead'],
    ['Robin Bell', 'Director of Product'],
  ]
  for (const [name] of roster) teammates.push(await seedMember(teamOrg, 'member', name))
  const report = await seedMember(teamOrg, 'member', 'June Evans')
  await importRows(
    lead,
    [
      'email,title,department,manager_email',
      `${lead.email},VP Engineering,Engineering,`,
      ...teammates.map(
        (person, index) => `${person.email},${roster[index][1]},Engineering,${lead.email}`
      ),
      `${report.email},Engineer,Engineering,${teammates[0].email}`,
    ].join('\n'),
    true
  )

  await check(
    'provider exports prefer mail and fall back to a blank row’s sign-in address',
    async () => {
      const preview = await importRows(
        lead,
        [
          'mail,userPrincipalName,jobTitle',
          `${teammates[0].email},${teammates[1].email},Architect`,
          `,${teammates[1].email},Product Designer`,
        ].join('\n'),
        false
      )
      assert.equal(preview.updated, 2)
      assert.equal(preview.skipped, 0)
    }
  )

  await check('direct reports list in name order and shrink after offboarding', async () => {
    const before = await person(lead, lead.memberId)
    assert.equal(before.totalReports, 6)
    assert.deepEqual(
      before.reports.map((r) => r.memberId),
      teammates.map((p) => p.memberId)
    )
    await sql`update "user" set suspended_at = now() where id = ${teammates[5].userId}`
    const after = await person(lead, lead.memberId)
    assert.equal(after.totalReports, 5)
    assert.deepEqual(
      after.reports.map((r) => r.memberId),
      teammates.slice(0, 5).map((p) => p.memberId)
    )
  })

  const unlinked = await seedMember(teamOrg, 'member', 'Rae Dunn')
  await check('the graph puts a leader whose manager is suspended at the top', async () => {
    type GraphPerson = { memberId: string; managerId: string | null }
    const graphOf = async (viewer: Member) =>
      (await api(viewer, '/graph', {})).people as GraphPerson[]
    const before = await graphOf(lead)
    assert.equal(before.find((p) => p.memberId === teammates[0].memberId)?.managerId, lead.memberId)
    await sql`update "user" set suspended_at = now() where id = ${lead.userId}`
    try {
      const after = await graphOf(teammates[0])
      assert(!after.some((p) => p.memberId === lead.memberId), 'A suspended member is left out')
      assert.equal(after.find((p) => p.memberId === teammates[0].memberId)?.managerId, null)
    } finally {
      await sql`update "user" set suspended_at = null where id = ${lead.userId}`
    }
  })

  const screenshotDir = process.env.PEOPLE_E2E_SCREENSHOT_DIR
  if (screenshotDir)
    await check(
      'browse the org chart by pointer, keyboard, search, history and touch',
      async () => {
        const { chromium, expect: browserExpect } = await import('@playwright/test')
        const expect = browserExpect.configure({ timeout: 60_000 })
        await Promise.all([seedBrowserWorkspace(lead), seedBrowserWorkspace(outsider)])
        const felix = teammates[3]
        // The one searched for is named in letters no hex address suffix holds, so the search
        // (which reads addresses too) finds them alone.
        for (let n = 1; n <= 51; n++) {
          const label = n === 51 ? 'Crew Omega' : `Crew ${String(n).padStart(2, '0')}`
          const crew = await seedMember(teamOrg, 'member', label)
          await sql`insert into member_profile (member_id, manager_member_id)
          values (${crew.memberId}, ${felix.memberId})`
        }
        const browser = await chromium.launch()
        try {
          await mkdir(screenshotDir, { recursive: true })
          const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
          await answerConsentPrompt(page)
          page.setDefaultTimeout(60_000)
          await page
            .context()
            .addCookies([
              { name: 'better-auth.session_token', value: lead.cookie, url: baseUrl.origin },
            ])
          const path = `/o/${teamOrg}/people`
          const cardOf = (target: Page) => target.getByLabel('Person details')
          const cardShows = (target: Page, name: string) =>
            expect(cardOf(target).getByRole('heading', { name, exact: true })).toBeVisible()
          /** A person drawn in the chart, by the name their accessible label starts with. */
          const inChart = (target: Page, name: string) =>
            target
              .getByRole('region', { name: 'Org chart' })
              .getByRole('button', { name: new RegExp(`^${name}\\b`) })
          await page.goto(new URL(path, baseUrl).href, {
            waitUntil: 'domcontentloaded',
            timeout: 180_000,
          })
          // People opens on the viewer, picked, their card open, and names them in the URL in place.
          await cardShows(page, 'Maya Chen')
          await page.waitForURL((url) => url.searchParams.get('focus') === lead.memberId)
          await expect(inChart(page, 'Maya Chen')).toHaveAttribute('aria-current', 'true')
          await expect(page.getByRole('navigation', { name: 'People view' })).toHaveCount(0)
          await expect(cardOf(page).getByText('Not recorded')).toHaveCount(0)
          await expect(
            cardOf(page).getByRole('link', { name: /^Amara Cole\b/ }),
            'The card lists direct reports'
          ).toBeVisible()
          await page.screenshot({ path: join(screenshotDir, 'desktop.png') })
          await page.emulateMedia({ colorScheme: 'dark' })
          await page.screenshot({ path: join(screenshotDir, 'desktop-dark.png') })
          await page.emulateMedia({ colorScheme: 'light' })

          // A click picks someone as a history entry; Back returns to who was picked before.
          await inChart(page, 'Amara Cole').click()
          await cardShows(page, 'Amara Cole')
          await page.waitForURL((url) => url.searchParams.get('focus') === teammates[0].memberId)
          await page.goBack()
          await cardShows(page, 'Maya Chen')
          // Keyboard focus, left in the chart by the click, follows the pick a frame later.
          await expect(inChart(page, 'Maya Chen')).toBeFocused()

          // The keyboard walks the chart: down to a first report, up to the manager, Enter picks.
          await inChart(page, 'Amara Cole').focus()
          await page.keyboard.press('ArrowDown')
          await expect(inChart(page, 'June Evans')).toBeFocused()
          await page.keyboard.press('ArrowUp')
          await expect(inChart(page, 'Amara Cole')).toBeFocused()
          await page.keyboard.press('Enter')
          await cardShows(page, 'Amara Cole')

          // The search is bounded, lights matches without picking, and Enter picks the best one.
          const search = page.getByRole('textbox', { name: 'Search people…', exact: true })
          const boundedPaste = 'q'.repeat(200)
          await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
          await page.evaluate(
            (text) => navigator.clipboard.writeText(text),
            `${boundedPaste}${'界'.repeat(4096)}`
          )
          await search.focus()
          await search.press('ControlOrMeta+v')
          await expect(search).toHaveValue(boundedPaste)
          await expect(
            page.getByRole('status').filter({ hasText: 'No matching people' })
          ).toBeAttached()
          const direct = new URL(path, baseUrl)
          const prefix = 'z'.repeat(199)
          direct.searchParams.set('search', `${prefix}😀legacy`)
          // The chart is held until the search is typed, so it first draws with a match to frame.
          let releaseGraph = () => {}
          const typed = new Promise<void>((resolve) => {
            releaseGraph = resolve
          })
          await page.route('**/people/graph', async (route) => {
            await typed
            await route.continue()
          })
          await page.goto(direct.href)
          await expect(search).toHaveValue(prefix)
          await search.fill('Crew Omega')
          releaseGraph()
          await expect(page.getByRole('status').filter({ hasText: '1 person' })).toBeAttached()
          await expect(
            inChart(page, 'Crew Omega'),
            'A match in a folded team is drawn'
          ).toBeVisible()
          await search.press('Enter')
          await cardShows(page, 'Crew Omega')
          await expect(search).toHaveValue('')

          // The card's manager link moves the card; its Open goes to the profile, whose Back returns.
          await cardOf(page).getByRole('link', { name: 'Felix Ward', exact: true }).click()
          await cardShows(page, 'Felix Ward')
          // The pick's URL write is throttled, and one landing mid-navigation undoes the navigation.
          await page.waitForURL((url) => url.searchParams.get('focus') === felix.memberId)
          await cardOf(page).getByRole('link', { name: 'Open profile' }).click()
          await page.waitForURL((url) => url.pathname === `${path}/${felix.memberId}`)
          // The profile's own heading: the card's shares the name, and its manager link Maya's.
          await expect(
            page.getByRole('heading', { level: 1, name: 'Felix Ward', exact: true })
          ).toBeAttached()
          await expect(page.getByRole('link', { name: 'Maya Chen', exact: true })).toBeVisible()
          await expect(page.getByText('Not recorded')).toHaveCount(0)
          await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeVisible()
          await page.screenshot({ path: join(screenshotDir, 'profile.png') })
          await page.getByRole('link', { name: 'Back', exact: true }).click()
          await cardShows(page, 'Felix Ward')

          // A link followed while a pick's URL write is still pending keeps its route: the
          // write once landed mid-navigation and Next took it for a Back to the chart. Both
          // clicks run in one task, and the profile is held so its navigation is still open.
          const profilePath = `${path}/${felix.memberId}`
          const toProfile = (url: URL) => url.pathname === profilePath
          await page.route(toProfile, async (route) => {
            await sleep(1_000)
            await route.continue()
          })
          await page.evaluate(() => {
            const card = document.querySelector('[aria-label="Person details"]')
            const links = Array.from(card?.querySelectorAll('a') ?? [])
            const manager = links.find((link) => link.textContent?.trim() === 'Maya Chen')
            const open = links.find((link) => link.getAttribute('aria-label') === 'Open profile')
            if (!manager || !open) throw new Error('The card shows a manager and an Open link')
            manager.click()
            open.click()
          })
          const profileHeading = page.getByRole('heading', {
            level: 1,
            name: 'Felix Ward',
            exact: true,
          })
          await expect(profileHeading).toBeVisible()
          await page.waitForTimeout(1_500)
          assert.equal(new URL(page.url()).pathname, profilePath, 'The profile stays open')
          await expect(profileHeading).toBeVisible()
          await page.unroute(toProfile)
          await page.goBack()
          await cardShows(page, 'Felix Ward')

          // Dragging the chart pans it without picking anyone; closing the card picks no one.
          const felixInChart = inChart(page, 'Felix Ward')
          const before = await felixInChart.boundingBox()
          const stage = await page.getByRole('region', { name: 'Org chart' }).boundingBox()
          assert(before && stage, 'The chart and Felix are laid out')
          await page.mouse.move(stage.x + 40, stage.y + stage.height - 40)
          await page.mouse.down()
          await page.mouse.move(stage.x + 140, stage.y + stage.height - 140, { steps: 10 })
          await page.mouse.up()
          await expect
            .poll(async () => (await felixInChart.boundingBox())?.x, {
              message: 'Dragging pans the chart',
            })
            .toBeGreaterThan(before.x + 50)
          await cardShows(page, 'Felix Ward')
          await cardOf(page).getByRole('button', { name: 'Close' }).click()
          await page.waitForURL((url) => !url.searchParams.get('focus'))
          await expect(cardOf(page)).toHaveCount(0)

          // Someone with no reporting line is still in the chart and picks like anyone else.
          await page.goto(new URL(`${path}?focus=${unlinked.memberId}`, baseUrl).href)
          await cardShows(page, 'Rae Dunn')

          const empty = await browser.newPage({ viewport: { width: 1280, height: 800 } })
          await answerConsentPrompt(empty)
          empty.setDefaultTimeout(60_000)
          await empty
            .context()
            .addCookies([
              { name: 'better-auth.session_token', value: outsider.cookie, url: baseUrl.origin },
            ])
          await empty.goto(new URL(`/o/${outsider.orgId}/people`, baseUrl).href)
          await cardShows(empty, 'Outsider')
          await empty.screenshot({ path: join(screenshotDir, 'empty-chart.png') })
          await empty.getByRole('button', { name: 'Import', exact: true }).click()
          const picker = empty.getByRole('dialog', { name: 'Import people' })
          await picker.getByRole('button', { name: 'Okta', exact: true }).waitFor()
          await expect(picker.getByRole('button', { name: 'SCIM provisioning' })).toHaveCount(0)
          await empty.screenshot({ path: join(screenshotDir, 'import-sources.png') })
          await picker.getByRole('button', { name: 'Microsoft Entra ID' }).click()
          await empty.getByRole('dialog', { name: 'Import from Microsoft Entra ID' }).waitFor()
          await empty.close()

          const mobile = await browser.newPage({
            isMobile: true,
            hasTouch: true,
            viewport: { width: 390, height: 844 },
          })
          await answerConsentPrompt(mobile)
          mobile.setDefaultTimeout(60_000)
          await mobile
            .context()
            .addCookies([
              { name: 'better-auth.session_token', value: lead.cookie, url: baseUrl.origin },
            ])
          // A phone opens on the viewer, framed to read, with no card covering the chart.
          await mobile.goto(new URL(path, baseUrl).href, { waitUntil: 'domcontentloaded' })
          await expect(inChart(mobile, 'Maya Chen')).toBeVisible()
          await expect(cardOf(mobile)).toHaveCount(0)
          for (const width of [390, 320]) {
            await mobile.setViewportSize({ width, height: 844 })
            await expect(inChart(mobile, 'Maya Chen')).toBeVisible()
            await mobile.screenshot({ path: join(screenshotDir, `mobile-${width}.png`) })
            assert(
              await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
            )
          }
          const maya = inChart(mobile, 'Maya Chen')
          const start = await maya.boundingBox()
          assert(start, 'Maya is laid out')
          const touch = await mobile.context().newCDPSession(mobile)
          const x = start.x + start.width / 2
          const y = start.y + start.height + 40
          await touch.send('Input.dispatchTouchEvent', {
            type: 'touchStart',
            touchPoints: [{ x, y }],
          })
          for (const moved of [20, 40, 60])
            await touch.send('Input.dispatchTouchEvent', {
              type: 'touchMove',
              touchPoints: [{ x, y: y - moved }],
            })
          await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
          await expect
            .poll(async () => (await maya.boundingBox())?.y, { message: 'Swiping pans the chart' })
            .toBeLessThan(start.y - 30)
          await maya.tap()
          await cardShows(mobile, 'Maya Chen')
        } finally {
          await browser.close()
        }
      }
    )

  if (screenshotDir)
    await check(
      'a transient status poll preserves a credential draft until administrator access is revoked',
      async () => {
        const { chromium, expect } = await import('@playwright/test')
        const browser = await chromium.launch()
        try {
          await sql`insert into people_directory_sync (organization_id, source, source_target, next_sync_at)
          values (${teamOrg}, 'okta', 'draft.okta.com', now() + interval '1 hour')`
          const page = await browser.newPage()
          await answerConsentPrompt(page)
          page.setDefaultTimeout(60_000)
          await page
            .context()
            .addCookies([
              { name: 'better-auth.session_token', value: lead.cookie, url: baseUrl.origin },
            ])
          const statusUrl = new URL(`/api/organizations/${teamOrg}/people/sync`, baseUrl).href
          const draft = `unsaved-e2e-${generateId()}`
          let transmitted = false
          page.on('request', (req) => {
            transmitted ||= [req.url(), req.postData() ?? '', ...Object.values(req.headers())].some(
              (value) => value.includes(draft)
            )
          })
          await page.clock.install()
          await page.goto(new URL(`/o/${teamOrg}/people?panel=sync`, baseUrl).href)
          await page.getByRole('button', { name: 'Update credentials' }).click()
          const token = page
            .getByRole('dialog', { name: 'Update Okta credentials' })
            .getByLabel('API token', { exact: true })
          await token.click()
          await token.fill(draft)

          let failures = 0
          await page.route(statusUrl, (route) => {
            if (route.request().method() === 'GET' && failures < 2) {
              failures++
              return route.fulfill({
                status: 503,
                json: { error: 'Directory status temporarily unavailable' },
              })
            }
            return route.continue()
          })
          const response = (code: number) =>
            page.waitForResponse((event) => event.url() === statusUrl && event.status() === code)
          const failed = response(503)
          await page.clock.fastForward(30_001)
          await failed
          await expect.poll(() => failures).toBe(2)
          const recovered = response(200)
          await page.clock.fastForward(30_001)
          await recovered
          await expect(token).toHaveValue(draft)

          await sql`update member set role='member' where id=${lead.memberId}`
          const denied = response(403)
          await page.clock.fastForward(30_001)
          await denied
          await expect(token).toHaveCount(0)
          assert.equal(
            transmitted,
            false,
            'Polling and revoking access must never transmit the unsaved credential'
          )
        } finally {
          await browser.close()
          await sql`update member set role='owner' where id=${lead.memberId}`
          await sql`delete from people_directory_sync where organization_id=${teamOrg}`
        }
      }
    )
}

async function cleanup() {
  if (organizationIds.length) {
    await sql`delete from audit_log where resource_id in ${sql(organizationIds)}`
    if (userIds.length) {
      await sql`delete from workspace where owner_id in ${sql(userIds)} or billed_account_user_id in ${sql(userIds)}`
      await sql`delete from project where owner_id in ${sql(userIds)}`
    }
    await sql`delete from project where organization_id in ${sql(organizationIds)}`
    await sql`delete from organization where id in ${sql(organizationIds)}`
  }
  if (userIds.length) await sql`delete from "user" where id in ${sql(userIds)}`
}

try {
  await run()
} catch (error) {
  logger.error('People E2E failed', { error: getErrorMessage(error) })
  process.exitCode = 1
} finally {
  try {
    await cleanup()
  } catch (error) {
    logger.error('People E2E fixture cleanup failed', { error: getErrorMessage(error) })
    process.exitCode = 1
  }
  await sql.end()
  const report = {
    startedAt,
    completedAt: new Date().toISOString(),
    status: process.exitCode ? 'failed' : 'passed',
    transport: 'Real HTTP against a local Next.js app and PostgreSQL',
    requestCount,
    checks,
  }
  if (process.env.PEOPLE_E2E_REPORT_PATH) {
    await writeFile(process.env.PEOPLE_E2E_REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`)
  }
  logger.info(
    `People E2E ${report.status}: ${checks.filter((item) => item.status === 'passed').length}/${checks.length} checks, ${requestCount} HTTP requests`
  )
}
