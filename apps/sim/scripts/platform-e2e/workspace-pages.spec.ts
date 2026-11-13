import { expect, type Page } from '@playwright/test'
import { fixtureUrl } from '@/scripts/platform-e2e/routes'
import { test } from '@/scripts/platform-e2e/test'

test.use({ viewport: { width: 1440, height: 900 } })

/** The visible page column; navigation keeps earlier pages mounted but hidden. */
function main(page: Page) {
  return page.locator('main:visible')
}

/**
 * A record's bar: the outermost block holding its Back navigation and not its heading, so a wrapper
 * around Back cannot stand in for the bar.
 */
function recordBar(page: Page, back: string) {
  return main(page)
    .locator('div')
    .filter({ has: page.getByRole('navigation', { name: `${back} navigation` }) })
    .filter({ hasNot: page.getByRole('heading', { level: 1 }) })
    .first()
}

/** Record every DOM state of the content region while `action` runs. */
async function watchFrames(page: Page, action: () => Promise<void>) {
  await page.evaluate(() => {
    const region = [...document.querySelectorAll('[data-scroll-axis="vertical"]')].find((element) =>
      element.querySelector('main')
    )
    // Without the region nothing is observed, and no frame could ever read as blank.
    if (!region) throw new Error('No vertical scroll region holds the page column')
    const frames: { heading: boolean; blank: boolean }[] = []
    const record = () => {
      const visible = [...region.querySelectorAll('main')].filter(
        (element) => element.getBoundingClientRect().height > 0
      )
      frames.push({
        heading: visible.some((element) =>
          element.querySelector('h1, nav[aria-label$="navigation"]')
        ),
        blank: visible.length === 0,
      })
    }
    const observer = new MutationObserver(record)
    observer.observe(region, { childList: true, subtree: true, attributes: true })
    Object.assign(window, { __frames: frames, __stopFrames: () => observer.disconnect() })
  })
  await action()
  return page.evaluate(() => {
    const state = window as unknown as {
      __frames: { heading: boolean; blank: boolean }[]
      __stopFrames: () => void
    }
    state.__stopFrames()
    return state.__frames
  })
}

/** The first visible match's box. A missing one fails, so two missing boxes never compare equal. */
async function box(page: Page, selector: string) {
  const found = await page.locator(selector).filter({ visible: true }).first().boundingBox()
  if (!found) throw new Error(`${selector} has no box on screen`)
  return found
}

test('a workspace opens beside the organization sidebar, which stays as it is', async ({
  page,
}) => {
  await page.goto(fixtureUrl('/home?state=full'))
  const sidebar = page.getByRole('complementary', { name: 'Platform sidebar' })
  const navigation = sidebar.getByRole('navigation', { name: 'Main navigation' })
  const workspaces = navigation.getByRole('region', { name: 'Workspaces', exact: true })
  const it = workspaces.getByRole('link', { name: 'IT operations', exact: true })
  const finance = workspaces.getByRole('link', { name: 'Finance', exact: true })
  await it.click()
  await expect(page).toHaveURL(/\/workspace\/it\/logs\?state=full/)
  await expect(main(page).getByRole('heading', { level: 1, name: 'IT operations' })).toBeVisible()
  await expect(navigation.getByRole('link', { name: 'Home', exact: true })).toBeVisible()
  await expect(navigation.getByRole('link', { name: 'Integrations', exact: true })).toBeVisible()
  await expect(it).toHaveAttribute('aria-current', 'page')
  await expect(sidebar.getByRole('link', { name: 'Back', exact: true })).toHaveCount(0)
  await main(page).getByRole('link', { name: 'Settings', exact: true }).click()
  await expect(page).toHaveURL(/\/workspace\/it\/settings\?state=full/)
  await expect(it).toHaveAttribute('aria-current', 'page')
  await finance.click()
  await expect(main(page).getByRole('heading', { level: 1, name: 'Finance' })).toBeVisible()
  await expect(page).toHaveURL(/\/workspace\/[^/]+\/logs\?state=full/)
  await expect(finance).toHaveAttribute('aria-current', 'page')
  await expect(it).not.toHaveAttribute('aria-current', 'page')
  await expect(navigation.getByRole('link', { name: 'Home', exact: true })).toBeVisible()
})

test('workspace tabs share the Integrations heading, tab row and control positions', async ({
  page,
}) => {
  await page.goto(fixtureUrl('/integrations?state=full'))
  const reference = {
    heading: await box(page, 'main h1'),
    tabs: await box(page, 'main nav'),
    sort: await box(page, 'main button[aria-label^="Sort"]'),
  }
  await page.goto(fixtureUrl('/workspace/it/logs?state=full'))
  await expect(main(page).getByRole('heading', { level: 1, name: 'IT operations' })).toBeVisible()
  const heading = await box(page, 'main h1')
  const tabs = await box(page, 'main nav')
  expect(heading.x).toBe(reference.heading.x)
  expect(heading.y).toBe(reference.heading.y)
  expect(tabs.x).toBe(reference.tabs.x)
  expect(tabs.y).toBe(reference.tabs.y)
  expect((await box(page, 'main button[aria-label^="Sort"]')).x).toBe(reference.sort.x)
})

test('tab changes keep a heading on screen and mark the current tab', async ({ page }) => {
  await page.goto(fixtureUrl('/workspace/it/logs?state=full'))
  const tabs = main(page).getByRole('navigation', { name: 'IT operations pages' })
  await expect(tabs.getByRole('link', { name: 'Logs' })).toHaveAttribute('aria-current', 'page')
  for (const name of ['Settings', 'Logs']) {
    const frames = await watchFrames(page, async () => {
      await tabs.getByRole('link', { name, exact: true }).click()
      await expect(tabs.getByRole('link', { name, exact: true })).toHaveAttribute(
        'aria-current',
        'page'
      )
    })
    expect(frames.length, `${name} changed nothing on screen`).toBeGreaterThan(0)
    expect(frames.filter((frame) => frame.blank || !frame.heading)).toEqual([])
  }
})

test('long lists page quietly with edge fades only where content continues', async ({ page }) => {
  await page.goto(fixtureUrl('/workspace/workspace-0/logs?state=stress'))
  const rows = main(page).getByRole('list', { name: 'Runs' }).getByRole('listitem')
  // The list mounts only the rows near view; each row's `data-index` is its place among those read.
  const lastRead = () =>
    rows.evaluateAll((items) =>
      Math.max(-1, ...items.map((item) => Number(item.getAttribute('data-index'))))
    )
  await expect(rows.first()).toBeVisible()
  expect(await lastRead()).toBeLessThan(50)
  const region = page
    .locator('[data-scroll-axis="vertical"]')
    .filter({ has: page.locator('main:visible') })
  await expect(region).toHaveAttribute('data-edges', 'end')
  await page.mouse.move(700, 500)
  for (let step = 0; step < 6; step += 1) await page.mouse.wheel(0, 4000)
  await expect.poll(lastRead).toBeGreaterThanOrEqual(50)
  await expect(region).toHaveAttribute('data-edges', /both|start/)
  await expect(main(page).getByText(/Loading|Load more/)).toHaveCount(0)
})

test('logs refresh themselves, with no refresh or new-runs button', async ({ page }) => {
  await page.goto(fixtureUrl('/workspace/it/logs?state=full'))
  const rows = main(page).getByRole('list', { name: 'Runs' }).getByRole('listitem')
  await expect(rows.first()).toContainText('Running')
  await expect(main(page).getByRole('button', { name: /new runs?$/ })).toHaveCount(0)
})

test('a run opens its trace and selected step, with its execution ID among its facts', async ({
  page,
}) => {
  await page.goto(fixtureUrl('/workspace/it/logs?state=full'))
  const rows = main(page).getByRole('list', { name: 'Runs' }).getByRole('listitem')
  await expect(rows.nth(4)).toBeVisible()
  await rows.nth(4).getByRole('link').click()
  await expect(
    main(page).getByRole('heading', { level: 1, name: /^Run [0-9a-f]{8}$/ })
  ).toBeVisible()
  const executionId = new URL(page.url()).pathname.split('/').at(-1) ?? ''
  const runFacts = main(page).getByLabel('Run facts')
  await expect(runFacts.locator('dd', { hasText: new RegExp(`^${executionId}$`) })).toBeVisible()
  await expect(recordBar(page, 'Logs')).not.toContainText(executionId)
  const trace = main(page).getByRole('list', { name: /steps$/ })
  await trace.getByRole('button', { name: /search_knowledge/ }).click()
  await expect(main(page).getByRole('region', { name: 'search_knowledge step' })).toContainText(
    'Call ID'
  )
  await trace.getByRole('button', { name: 'Collapse Classify request' }).click()
  await expect(trace.getByRole('button', { name: /search_knowledge/ })).toHaveCount(0)
  await expect(runFacts).toContainText(/\d Compute Units/)
  await expect(runFacts).not.toContainText(/\bCU\b/)
  await expect(page.getByRole('complementary', { name: 'Selected step' })).toContainText(
    'search_knowledge'
  )
})

test('trace rows share one disclosure-to-name gap and hang guides under open parents', async ({
  page,
}) => {
  await page.goto(fixtureUrl('/workspace/it/logs?state=full'))
  await main(page)
    .getByRole('list', { name: 'Runs' })
    .getByRole('listitem')
    .nth(3)
    .getByRole('link')
    .click()
  const trace = main(page).getByRole('list', { name: /steps$/ })
  await expect(trace.getByRole('button', { name: /^Classify request/ })).toBeVisible()
  const rows = await trace.locator(':scope > li').evaluateAll((items) =>
    items.slice(0, 6).map((item) => {
      const target = item.querySelector('[data-trace-target]')
      const disclosure = target?.previousElementSibling?.getBoundingClientRect()
      const name = target?.querySelector('[data-type="T060"]')?.getBoundingClientRect()
      const guides = [...item.children].filter(
        (child) => child !== target?.previousElementSibling && child !== target
      )
      const guide = guides.at(-1)
      return {
        name: target?.querySelector('[data-type="T060"]')?.textContent ?? '',
        marked: (target?.firstElementChild?.childElementCount ?? 0) > 0,
        gap: name && disclosure ? Math.round(name.left - disclosure.left) : null,
        disclosureCenter: disclosure ? disclosure.left + disclosure.width / 2 : null,
        depth: guides.length,
        guideCenter: guide
          ? guide.getBoundingClientRect().left + guide.getBoundingClientRect().width / 2
          : null,
        guideStyle: guide ? getComputedStyle(guide, '::before').borderInlineStartStyle : null,
      }
    })
  )
  // Every step carries its mark except a parallel's branches and a loop's iterations, as legacy.
  expect(rows.some((row) => /^(Branch|Iteration) \d+$/.test(row.name))).toBe(true)
  for (const row of rows)
    expect(row.marked, row.name).toBe(!/^(Branch|Iteration) \d+$/.test(row.name))
  expect(new Set(rows.map((row) => row.gap)).size).toBe(1)
  for (const [index, row] of rows.entries()) {
    if (!row.depth) continue
    const parent = rows
      .slice(0, index)
      .reverse()
      .find((candidate) => candidate.depth === row.depth - 1)
    expect(row.guideStyle).toBe('solid')
    expect(
      Math.abs((row.guideCenter ?? 0) - (parent?.disclosureCenter ?? -99))
    ).toBeLessThanOrEqual(1)
  }
})

test('logs filter from the leading edge of the bar, with no search', async ({ page }) => {
  await page.goto(fixtureUrl('/workspace/it/logs?state=full'))
  await expect(main(page).getByRole('button', { name: /Status/ })).toBeVisible()
  await expect(main(page).getByRole('searchbox')).toHaveCount(0)
  const tabs = await main(page)
    .getByRole('navigation', { name: /pages$/ })
    .getByRole('link', { name: 'Logs' })
    .boundingBox()
  const status = await main(page)
    .getByRole('button', { name: /Status/ })
    .boundingBox()
  if (!tabs || !status) throw new Error('Control geometry is unavailable')
  expect(Math.abs(status.x - tabs.x)).toBeLessThanOrEqual(1)
})

test('an empty workspace shows one centered empty state in Logs', async ({ page }) => {
  await page.goto(fixtureUrl('/workspace/it/logs?state=empty'))
  const heading = main(page).getByRole('heading', { level: 2, name: 'No runs yet' })
  await expect(heading).toBeVisible()
  await expect(main(page).getByRole('searchbox')).toHaveCount(0)
  const tabs = await box(page, 'main nav')
  const empty = await heading.locator('xpath=ancestor::section[1]').boundingBox()
  const viewport = page.viewportSize()
  if (!tabs || !empty || !viewport) throw new Error('Empty state geometry is unavailable')
  const below = (tabs.y + tabs.height + viewport.height) / 2
  expect(Math.abs(empty.y + empty.height / 2 - below)).toBeLessThan(48)
})
