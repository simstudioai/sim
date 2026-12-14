import { expect, type Page } from '@playwright/test'
import { generateShortId } from '@sim/utils/id'
import {
  memberEmail,
  organizationId,
  signIn,
  signInAsAdmin,
} from '@/scripts/platform-e2e/live/session'
import { seedPerson, withLiveDatabase } from '@/scripts/platform-e2e/live/support/database'
import { liveRoute, liveRoutePattern } from '@/scripts/platform-e2e/routes'
import { test } from '@/scripts/platform-e2e/test'

/**
 * People is the organization's org chart behind the directory gate: a viewer given the directory
 * reaches it, centered on their own place or on the empty state when no reporting line exists yet,
 * and one withheld it gets no People at all.
 */
test('an admin given the directory reaches the org chart from the sidebar', async ({ page }) => {
  await signInAsAdmin(page, liveRoute('/home'))
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('link', { name: 'People', exact: true })
    .click()
  await expect(page).toHaveURL(liveRoutePattern('/people', '$'))
  await expect(page).toHaveTitle('People | Sim')
  const main = page.getByRole('main')
  await expect(main.getByRole('heading', { level: 1, name: 'People' })).toBeVisible()
  await expect(main.getByRole('searchbox', { name: 'Search people' })).toBeVisible()
  await expect(
    main
      .getByRole('region', { name: 'Org chart' })
      .or(main.getByRole('heading', { name: /reporting lines yet$/ }))
  ).toBeVisible()
})

test('a member withheld the directory gets no People, from the sidebar or a saved link', async ({
  page,
  browser,
  baseURL,
}) => {
  await signInAsAdmin(page, liveRoute('/home'))
  const groups = `/api/organizations/${organizationId()}/permission-groups`
  const created = await page.request.post(groups, {
    data: { name: 'Withhold directory', isDefault: true, config: { hideOrgMemberDirectory: true } },
  })
  expect(created.status(), await created.text()).toBeLessThan(300)
  const {
    permissionGroup: { id },
  } = (await created.json()) as { permissionGroup: { id: string } }
  const context = await browser.newContext({ baseURL })
  try {
    const member = await context.newPage()
    await signIn(member, memberEmail(), liveRoute(''))
    // The bare organization URL redirects in the browser; a navigation started first is aborted.
    await expect(member).toHaveURL(liveRoutePattern('', '/'))
    await expect(member.getByRole('button', { name: 'Organization menu' })).toBeVisible()
    await expect(member.getByRole('link', { name: 'People', exact: true })).toHaveCount(0)
    await member.goto(liveRoute('/people'))
    await expect(member.getByRole('heading', { name: 'Page not found' })).toBeVisible()
  } finally {
    await context.close()
    expect((await page.request.delete(`${groups}/${id}`)).ok()).toBe(true)
  }
})

interface ChartPerson {
  name: string
  memberId: string
  userId: string
}

/**
 * A branch of its own in the seeded organization: a head, a lead reporting to them, and six
 * reports under the lead, so a wide chart pages them four at a time. Every name carries `tag`,
 * which nothing else in the organization does.
 */
async function seedBranch(tag: string) {
  const people: ChartPerson[] = []
  const add = async (name: string) => {
    const seeded = await seedPerson('chart', { organizationId: organizationId(), role: 'member' })
    const person = { name, userId: seeded.id, memberId: '' }
    people.push(person)
    return person
  }
  const head = await add(`Chart ${tag} Head`)
  const lead = await add(`Chart ${tag} Lead`)
  const reports: ChartPerson[] = []
  for (let n = 1; n <= 6; n++) reports.push(await add(`Chart ${tag} Report 0${n}`))
  await withLiveDatabase((sql) =>
    sql.begin(async (tx) => {
      for (const person of people) {
        await tx`update "user" set name = ${person.name} where id = ${person.userId}`
        const [member] = await tx<{ id: string }[]>`
          select id from member where user_id = ${person.userId}`
        if (!member) throw new Error(`No member row for ${person.name}`)
        person.memberId = member.id
      }
      const profile = (person: ChartPerson, title: string, manager: ChartPerson | null) =>
        tx`insert into member_profile (member_id, title, manager_member_id)
          values (${person.memberId}, ${title}, ${manager?.memberId ?? null})`
      await profile(head, 'Head of chart', null)
      await profile(lead, 'Chart lead', head)
      for (const report of reports) await profile(report, 'Chart engineer', lead)
    })
  )
  return { head, lead, reports, people }
}

/** A person beside the focus: the button that moves the chart to them, named by its first line. */
const chartNode = (page: Page, person: ChartPerson) =>
  page
    .getByRole('region', { name: 'Org chart' })
    .getByRole('button', { name: new RegExp(`^${person.name}`) })

/** The person in focus, as the heading the chart moves keyboard focus to. */
const focusHeading = (page: Page, person: ChartPerson) =>
  page.getByRole('heading', { level: 2, name: person.name, exact: true })

test('the org chart is walked by keyboard, paged, searched and retraced with Back', async ({
  page,
}) => {
  const tag = generateShortId(8, 'abcdefghijklmnopqrstuvwxyz')
  const branch = await seedBranch(tag)
  const { head, lead, reports } = branch
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await signInAsAdmin(page, liveRoute(`/people?view=chart&focus=${lead.memberId}`))
    await expect(focusHeading(page, lead)).toBeVisible()
    const reportList = page.getByRole('list', { name: `Direct reports of ${lead.name}` })
    await expect(reportList.getByRole('listitem')).toHaveCount(4)
    const pager = page.getByRole('navigation', { name: `Direct reports of ${lead.name}` })
    await expect(pager).toContainText('Page 1 of 2')

    // The arrow keys walk the branch like a tree: across the reports, up to the focus and its
    // manager, and back down.
    await chartNode(page, reports[0]).focus()
    await page.keyboard.press('ArrowRight')
    await expect(chartNode(page, reports[1])).toBeFocused()
    await page.keyboard.press('ArrowLeft')
    await expect(chartNode(page, reports[0])).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(focusHeading(page, lead)).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(chartNode(page, head)).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(focusHeading(page, lead)).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(chartNode(page, reports[0])).toBeFocused()

    // Enter on a report moves the chart to them and their heading takes focus; Back returns.
    await page.keyboard.press('Enter')
    await expect(focusHeading(page, reports[0])).toBeFocused()
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${reports[0].memberId}(?:&|$)`))
    await page.goBack()
    await expect(focusHeading(page, lead)).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${lead.memberId}(?:&|$)`))

    // Paging keeps focus on the pager, on the button still enabled.
    await pager.getByRole('button', { name: 'Next' }).click()
    await expect(pager).toContainText('Page 2 of 2')
    await expect(reportList.getByRole('listitem')).toHaveCount(2)
    await expect(chartNode(page, reports[5])).toBeVisible()
    await expect(pager.getByRole('button', { name: 'Previous' })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(pager).toContainText('Page 1 of 2')
    await expect(pager.getByRole('button', { name: 'Next' })).toBeFocused()

    // Search replaces the chart, never sends more than the bounded term, and choosing a match
    // moves the chart there as a new history entry.
    const searched: string[] = []
    page.on('request', (request) => {
      const url = new URL(request.url())
      const term = url.searchParams.get('search')
      if (url.pathname.endsWith('/people') && term !== null) searched.push(term)
    })
    const search = page.getByRole('searchbox', { name: 'Search people' })
    await search.fill('q'.repeat(250))
    await expect(search).toHaveValue('q'.repeat(200))
    await search.fill(tag)
    const match = page
      .getByRole('main')
      .getByRole('button', { name: new RegExp(`^${reports[2].name}`) })
    await expect(match).toBeVisible()
    await expect(page.getByRole('region', { name: 'Org chart' })).toHaveCount(0)
    await match.click()
    await expect(focusHeading(page, reports[2])).toBeVisible()
    await expect(search).toHaveValue('')
    expect(searched.length, 'the search reached the people API').toBeGreaterThan(0)
    expect(searched.every((term) => term.length <= 200)).toBe(true)
    await page.goBack()
    await expect(focusHeading(page, lead)).toBeVisible()

    // The top-level teams move the chart to a branch's head.
    await page.getByRole('button', { name: 'Top-level teams' }).click()
    await page.getByLabel('Search teams').fill(tag)
    await page.getByRole('menuitem', { name: head.name }).click()
    await expect(focusHeading(page, head)).toBeVisible()
    await expect(chartNode(page, lead)).toBeVisible()
  } finally {
    await withLiveDatabase(
      (sql) => sql`delete from "user" where id in ${sql(branch.people.map(({ userId }) => userId))}`
    )
  }
})
