import { expect, type Page } from '@playwright/test'
import { generateShortId } from '@sim/utils/id'
import {
  adminEmail,
  memberEmail,
  organizationId,
  signIn,
  signInAsAdmin,
} from '@/scripts/platform-e2e/live/session'
import { seedPerson, withLiveDatabase } from '@/scripts/platform-e2e/live/support/database'
import { liveRoute, liveRoutePattern } from '@/scripts/platform-e2e/routes'
import { test } from '@/scripts/platform-e2e/test'

/** The member id the organization's chart knows a signed-in person by. */
async function memberIdOf(email: string) {
  const [row] = await withLiveDatabase(
    (sql) => sql<{ id: string }[]>`
      select m.id from member m join "user" u on u.id = m.user_id
      where m.organization_id = ${organizationId()} and u.email = ${email}`
  )
  if (!row) throw new Error(`No member row for ${email}`)
  return row.id
}

/**
 * People is the whole organization as one chart behind the directory gate: a viewer given the
 * directory reaches it, opening on themself with their details card open, and one withheld it
 * gets no People at all.
 */
test('an admin given the directory reaches the org chart from the sidebar, opening on themself', async ({
  page,
}) => {
  const viewer = await memberIdOf(adminEmail())
  await signInAsAdmin(page, liveRoute('/home'))
  const entries = await page.evaluate(() => history.length)
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('link', { name: 'People', exact: true })
    .click()
  // Arriving picks the viewer and names them in the URL in place of the bare address.
  await expect(page).toHaveURL(liveRoutePattern('/people', `\\?view=chart&focus=${viewer}$`))
  await expect(page).toHaveTitle('People | Sim')
  const main = page.getByRole('main')
  await expect(main.getByRole('heading', { level: 1, name: 'People' })).toBeVisible()
  await expect(main.getByRole('searchbox', { name: 'Search people' })).toBeVisible()
  const chart = main.getByRole('region', { name: 'Org chart' })
  await expect(chart.locator('button[aria-current="true"]')).toHaveCount(1)
  await expect(page.getByRole('complementary', { name: 'Person details' })).toBeVisible()
  // That naming adds no history entry: Back leaves People for Home in one step.
  expect(await page.evaluate(() => history.length)).toBe(entries + 1)
  await page.goBack()
  await expect(page).toHaveURL(liveRoutePattern('/home', '$'))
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
 * reports under the lead. Every name carries `tag`, which nothing else in the organization does.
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

const web = (page: Page) => page.getByRole('region', { name: 'Org chart' })

/** Someone on the chart: the button that picks them, named by their name and then their title. */
const person = (page: Page, someone: ChartPerson) =>
  web(page).getByRole('button', { name: new RegExp(`^${someone.name}(,|$)`) })

/** The person picked: the current one of the chart's people, showing their name and title. */
const inFocus = (page: Page, someone: ChartPerson) =>
  web(page).locator('button[aria-current="true"]', { hasText: someone.name })

const details = (page: Page) => page.getByRole('complementary', { name: 'Person details' })

/** A row in the details card, which picks that person and turns the card to them. */
const inCard = (page: Page, someone: ChartPerson) =>
  details(page).getByRole('link', { name: new RegExp(`^${someone.name}`) })

test('the chart is walked by keyboard, searched, retraced with Back and put down with Escape', async ({
  page,
}) => {
  const tag = generateShortId(8, 'abcdefghijklmnopqrstuvwxyz')
  const branch = await seedBranch(tag)
  const { head, lead, reports } = branch
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await signInAsAdmin(page, liveRoute(`/people?view=chart&focus=${lead.memberId}`))
    await expect(inFocus(page, lead)).toHaveAttribute('aria-current', 'true')
    await expect(details(page).getByRole('heading', { name: lead.name })).toBeVisible()
    for (const report of reports) await expect(person(page, report)).toBeVisible()
    await expect(person(page, head)).toBeVisible()

    // The arrow keys walk the chart: across a team, up to a manager and down to a first report.
    await person(page, reports[0]).focus()
    await page.keyboard.press('ArrowRight')
    await expect(person(page, reports[1])).toBeFocused()
    await page.keyboard.press('ArrowLeft')
    await expect(person(page, reports[0])).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(inFocus(page, lead)).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(person(page, head)).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(inFocus(page, lead)).toBeFocused()

    // Enter on someone picks them and keeps keyboard focus there; Back returns.
    await page.keyboard.press('ArrowDown')
    await expect(person(page, reports[0])).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(inFocus(page, reports[0])).toBeFocused()
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${reports[0].memberId}(?:&|$)`))
    await page.goBack()
    await expect(inFocus(page, lead)).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${lead.memberId}(?:&|$)`))

    // Search lights every match in place, keeps the term bounded, and Enter picks the best one as
    // a new history entry, ending the search.
    const search = page.getByRole('searchbox', { name: 'Search people' })
    await search.fill('q'.repeat(250))
    await expect(search).toHaveValue('q'.repeat(200))
    await expect(page.getByRole('status').filter({ hasText: 'No matching people' })).toBeVisible()
    await search.fill(tag)
    await expect(page.getByRole('status').filter({ hasText: '8 people' })).toBeVisible()
    await search.press('Enter')
    await expect(inFocus(page, head)).toBeVisible()
    await expect(search).toHaveValue('')
    // The pick reaches the URL a moment later; Back before then would leave the page.
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${head.memberId}(?:&|$)`))
    await page.goBack()
    await expect(inFocus(page, lead)).toBeVisible()
    await page.goForward()
    await expect(inFocus(page, head)).toBeVisible()

    // The card follows whoever is picked: a report there picks them. Escape in the card, or Close,
    // puts it away and picks no one, so nothing on the chart stays highlighted.
    await expect(details(page).getByRole('heading', { name: head.name })).toBeVisible()
    await inCard(page, lead).click()
    await expect(details(page).getByRole('heading', { name: lead.name })).toBeVisible()
    await expect(inFocus(page, lead)).toBeVisible()
    for (const report of reports) await expect(inCard(page, report)).toBeVisible()
    await details(page)
      .getByRole('button', { name: `Close ${lead.name}'s details` })
      .focus()
    await page.keyboard.press('Escape')
    await expect(details(page)).toHaveCount(0)
    await expect(page).not.toHaveURL(/[?&]focus=/)
    await expect(web(page).locator('button[aria-current]')).toHaveCount(0)
    await person(page, head).click()
    await expect(details(page).getByRole('heading', { name: head.name })).toBeVisible()
    await expect(inFocus(page, head)).toBeVisible()
    await details(page)
      .getByRole('button', { name: `Close ${head.name}'s details` })
      .click()
    await expect(details(page)).toHaveCount(0)
    await expect(page).not.toHaveURL(/[?&](focus|panel)=/)
    await expect(web(page).locator('button[aria-current]')).toHaveCount(0)

    // Put away, the card stays away through Back and Forward, but loading the page again opens it
    // on the viewer, as arriving does.
    await page.goBack()
    await expect(inFocus(page, head)).toBeVisible()
    await page.goForward()
    await expect(web(page).locator('button[aria-current]')).toHaveCount(0)
    await page.reload()
    const viewer = await memberIdOf(adminEmail())
    await expect(page).toHaveURL(new RegExp(`[?&]focus=${viewer}(?:&|$)`))
    await expect(web(page).locator('button[aria-current="true"]')).toHaveCount(1)
    await expect(details(page)).toBeVisible()
  } finally {
    await withLiveDatabase(
      (sql) => sql`delete from "user" where id in ${sql(branch.people.map(({ userId }) => userId))}`
    )
  }
})
