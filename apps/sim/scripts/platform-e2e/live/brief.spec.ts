import { expect, type Locator, type Page } from '@playwright/test'
import { generateId } from '@sim/utils/id'
import { adminEmail, requireEnv, signIn, signInAsAdmin } from '@/scripts/platform-e2e/live/session'
import { withLiveDatabase } from '@/scripts/platform-e2e/live/support/database'
import { liveRoute } from '@/scripts/platform-e2e/routes'
import { rowActions } from '@/scripts/platform-e2e/row-actions'
import { test } from '@/scripts/platform-e2e/test'

/**
 * The Platform brief (docs/platform-brief.md), item by item, on the seeded hosted organization: each
 * check names the brief lines it proves. Geometry is compared with the registry value the page
 * itself resolves (`system.css`), so a check follows a token change instead of a pixel.
 */

const WORKSPACE = '/workspace/5e1d7c3a-0b6f-4a2e-9c41-7d8e0f1a2b01'
const WORKSPACE_ID = '5e1d7c3a-0b6f-4a2e-9c41-7d8e0f1a2b01'
const CHAT = liveRoute('/chat/11111111-1111-4111-8111-111111111111')
const CREDENTIAL = liveRoute(
  `/connect/gmail?workspace=${WORKSPACE_ID}&account=platform-live-grant-gmail`
)

/** A registry length in pixels, resolved by the page (rem, calc and all). */
function token(page: Page, name: string): Promise<number> {
  return page.evaluate((property) => {
    const root = document.querySelector('[data-emcn]') ?? document.documentElement
    const probe = document.createElement('div')
    probe.style.position = 'absolute'
    probe.style.inlineSize = `var(${property})`
    root.append(probe)
    const width = probe.getBoundingClientRect().width
    probe.remove()
    return width
  }, name)
}

/** A registry color as the page computes it. */
function tokenColor(page: Page, name: string): Promise<string> {
  return page.evaluate((property) => {
    const root = document.querySelector('[data-emcn]') ?? document.documentElement
    const probe = document.createElement('div')
    probe.style.color = `var(${property})`
    root.append(probe)
    const color = getComputedStyle(probe).color
    probe.remove()
    return color
  }, name)
}

/** A registry color as a background, which keeps its alpha. */
function tokenBackground(page: Page, name: string): Promise<string> {
  return page.evaluate((property) => {
    const root = document.querySelector('[data-emcn]') ?? document.documentElement
    const probe = document.createElement('div')
    probe.style.background = `var(${property})`
    root.append(probe)
    const color = getComputedStyle(probe).backgroundColor
    probe.remove()
    return color
  }, name)
}

/** A registry number (a weight) as the page resolves it. */
function tokenNumber(page: Page, name: string): Promise<string> {
  return page.evaluate(
    (property) =>
      getComputedStyle(document.querySelector('[data-emcn]') ?? document.documentElement)
        .getPropertyValue(property)
        .trim(),
    name
  )
}

const css = (locator: Locator, property: string) =>
  locator.evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property)

async function box(locator: Locator) {
  await expect(locator).toBeVisible()
  const bounds = await locator.boundingBox()
  if (!bounds) throw new Error('The element has no box')
  return bounds
}

/** Within a pixel: layout rounds to device pixels. */
function near(actual: number, expected: number, what: string) {
  expect(Math.abs(actual - expected), `${what}: ${actual} against ${expected}`).toBeLessThanOrEqual(
    1
  )
}

const sidebar = (page: Page) => page.getByRole('complementary', { name: 'Platform sidebar' })
const main = (page: Page) => page.getByRole('main')

const VIEWPORT = { width: 1440, height: 900 }

async function open(page: Page, route: string) {
  await page.setViewportSize(VIEWPORT)
  await signInAsAdmin(page, route)
  await expect(main(page)).toBeVisible()
}

async function expectMenu(page: Page, name: string, items: string[]) {
  await expect(page.getByRole('menu', { name, exact: true }).getByRole('menuitem')).toHaveText(
    items
  )
}

test.describe('Sidebar (L103–250)', () => {
  test('L105, L153: the header and footer sit --padding-control inside every edge', async ({
    page,
  }) => {
    await open(page, liveRoute('/home'))
    const pad = await token(page, '--padding-control')
    const frame = await box(sidebar(page))
    const org = await box(sidebar(page).getByRole('button', { name: 'Organization menu' }))
    const collapse = await box(sidebar(page).getByRole('button', { name: 'Collapse sidebar' }))
    const help = await box(sidebar(page).getByRole('button', { name: 'Help' }))
    near(org.x - frame.x, pad, 'left')
    near(org.y - frame.y, pad, 'top')
    near(frame.x + frame.width - (collapse.x + collapse.width), pad, 'right')
    near(frame.y + frame.height - (help.y + help.height), pad, 'bottom')
  })

  test('L113, L121: rows are default buttons at the regular weight, full width', async ({
    page,
  }) => {
    await open(page, liveRoute('/home'))
    const row = sidebar(page).getByRole('link', { name: 'Operations', exact: true })
    expect(await css(row, 'font-weight')).toBe(await tokenNumber(page, '--font-weight-regular'))
    near((await box(row)).height, await token(page, '--size-control'), 'row height')
    const home = await box(sidebar(page).getByRole('link', { name: 'Home', exact: true }))
    const frame = await box(sidebar(page))
    near(home.width, frame.width - 2 * (await token(page, '--padding-control')), 'full width')
  })

  test('L133–137: a section header carries small actions', async ({ page }) => {
    await open(page, liveRoute('/home'))
    const small = await token(page, '--size-control-sm')
    for (const name of ['Sort workspaces', 'Add workspace', 'Sort chats'])
      near((await box(sidebar(page).getByRole('button', { name }))).height, small, name)
  })

  test('L141: Home stays outside the scroll area the sections scroll in', async ({ page }) => {
    await open(page, liveRoute('/home'))
    const scroller = (locator: Locator) =>
      locator.evaluate((element) => {
        let node = element.parentElement
        while (node) {
          if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) return node.outerHTML.length
          node = node.parentElement
        }
        return 0
      })
    const home = await scroller(sidebar(page).getByRole('link', { name: 'Home', exact: true }))
    const row = await scroller(sidebar(page).getByRole('link', { name: 'Operations', exact: true }))
    expect(row).toBeGreaterThan(0)
    expect(home).not.toBe(row)
  })

  test('L143–149: the organization menu holds its row with Invite centered on it, then only Settings', async ({
    page,
  }) => {
    await open(page, liveRoute('/home'))
    await sidebar(page).getByRole('button', { name: 'Organization menu' }).click()
    const menu = page.getByRole('dialog', { name: 'Organization menu' })
    const name = requireEnv('PLATFORM_LIVE_ORGANIZATION_NAME')
    await expect(menu).toContainText(name)
    await expect(menu).toContainText(/\d+ people/)
    expect(await menu.getByRole('button').allInnerTexts()).toEqual(['Invite', 'Settings'])
    const invite = menu.getByRole('button', { name: 'Invite' })
    await expect(invite).toHaveAttribute('data-variant', 'outline')
    // Invite sits on the organization's line, centered against its name and member count, rather
    // than wrapping below them.
    const row = await box(menu.getByRole('listitem').filter({ hasText: name }))
    const button = await box(invite)
    near(button.y + button.height / 2, row.y + row.height / 2, 'Invite against the row')
  })

  test('L149, L151: rows sit --gap-item apart and sections --gap-section apart', async ({
    page,
  }) => {
    await open(page, liveRoute('/home'))
    const operations = await box(
      sidebar(page).getByRole('link', { name: 'Operations', exact: true })
    )
    const marketing = await box(sidebar(page).getByRole('link', { name: 'Marketing', exact: true }))
    near(marketing.y - (operations.y + operations.height), await token(page, '--gap-item'), 'rows')
    const chats = await box(sidebar(page).getByRole('button', { name: 'Chats', exact: true }))
    near(chats.y - (marketing.y + marketing.height), await token(page, '--gap-section'), 'sections')
  })

  test('L155–157: the palette has a large search, grouped results and a small-key footer', async ({
    page,
  }) => {
    await open(page, liveRoute('/home'))
    await sidebar(page).getByRole('button', { name: 'Search', exact: true }).click()
    const palette = page.getByRole('dialog', { name: 'Search' })
    const field = palette.getByRole('combobox', { name: 'Search the platform' })
    near(
      (await box(field.locator('xpath=..'))).height,
      await token(page, '--size-control-lg'),
      'search row'
    )
    await expect(palette.getByRole('group', { name: 'Workspaces' })).toBeVisible()
    await expect(palette.getByRole('group', { name: 'Chats' })).toBeVisible()
    await expect(palette.getByRole('contentinfo')).toHaveText(/Navigate.*Select.*Search.*Close/)
  })

  test('Command K: Enter on text nothing matches runs Sim Search, and Tab searches any text', async ({
    page,
  }) => {
    await open(page, liveRoute('/home'))
    await sidebar(page).getByRole('button', { name: 'Search', exact: true }).click()
    const palette = page.getByRole('dialog', { name: 'Search' })
    const field = palette.getByRole('combobox', { name: 'Search the platform' })
    const footer = palette.getByRole('contentinfo')
    const finished = palette
      .getByRole('group', { name: 'Results' })
      .or(palette.getByText(/^(No matching results|No connected apps to search)$/))
    await field.fill('zq renewal terms for the northwind account')
    await expect(footer).toContainText('↵ Search')
    await field.press('Enter')
    // The search ends in its links or in an empty state that says why, never in a failure.
    await expect(finished).toBeVisible({ timeout: 30_000 })
    await expect(palette.getByText('Search couldn’t run')).toHaveCount(0)
    const results = palette.getByRole('group', { name: 'Results' })
    if (await results.isVisible()) {
      const row = results.getByRole('option').first()
      await expect(row.getByRole('button', { name: 'Copy link', exact: true })).toBeVisible()
    }
    // Tab leaves the search for the palette's own entries, and Tab again searches the text.
    await expect(footer).toContainText('tab Go to')
    await field.press('Tab')
    await field.fill('Vendor')
    await expect(
      palette.getByRole('option', { name: 'Vendor renewals', exact: true })
    ).toBeVisible()
    await field.press('Tab')
    await expect(field).toHaveAttribute('placeholder', 'Search your company’s knowledge…')
    await expect(palette.getByRole('option', { name: 'Vendor renewals', exact: true })).toHaveCount(
      0
    )
    await expect(finished).toBeVisible({ timeout: 30_000 })
    await expect(palette.getByText('Search couldn’t run')).toHaveCount(0)
  })

  test('L169: no section offers see more or see less', async ({ page }) => {
    await open(page, liveRoute('/home'))
    await expect(sidebar(page).getByRole('button', { name: /see (more|less)/i })).toHaveCount(0)
  })

  test('L171, L355, L489: the sidebar leads with Home, Connect, People, and no Search page', async ({
    page,
  }) => {
    await open(page, liveRoute('/home'))
    const links = sidebar(page)
      .getByRole('navigation', { name: 'Main navigation' })
      .getByRole('link')
    expect((await links.allInnerTexts()).slice(0, 3)).toEqual(['Home', 'Connect', 'People'])
    await expect(sidebar(page).getByRole('link', { name: 'Search', exact: true })).toHaveCount(0)
  })

  test('L185–187: a workspace row offers Pin, Rename, Copy link and Open in new tab', async ({
    page,
  }) => {
    await open(page, liveRoute('/home'))
    await rowActions(sidebar(page).getByRole('link', { name: 'Operations', exact: true })).click()
    await expectMenu(page, 'Actions', ['Pin', 'Rename', 'Copy link', 'Open in new tab'])
  })

  test('L111, L123, L189–195: a chat row offers its six actions and archives, never deletes', async ({
    page,
  }) => {
    await open(page, liveRoute('/home'))
    await rowActions(
      sidebar(page).getByRole('link', { name: 'Quarterly review', exact: true })
    ).click()
    await expectMenu(page, 'Actions', [
      'Pin',
      'Rename',
      'Mark unread',
      'Copy link',
      'Open in new tab',
      'Archive',
    ])
  })

  test('L192, L197: an unread chat carries the Sim blue dot', async ({ page }) => {
    await open(page, liveRoute('/home'))
    const dot = sidebar(page).getByRole('img', { name: 'Unread' }).first()
    expect(await css(dot, 'background-color')).toBe(await tokenColor(page, '--color-accent'))
  })

  test('L199–203: the account menu holds Settings and Sign out', async ({ page }) => {
    await open(page, liveRoute('/home'))
    await sidebar(page).getByRole('button', { name: 'Ada Admin' }).click()
    const menu = page.getByRole('dialog', { name: 'Account menu' })
    expect(await menu.getByRole('button').allInnerTexts()).toEqual(['Settings', 'Sign out'])
  })

  test('L201: menus share one width', async ({ page }) => {
    await open(page, liveRoute('/home'))
    const width = await token(page, '--size-menu')
    for (const [trigger, menu] of [
      [sidebar(page).getByRole('button', { name: 'Help' }), 'Help'],
      [
        rowActions(sidebar(page).getByRole('link', { name: 'Quarterly review', exact: true })),
        'Actions',
      ],
      [main(page).getByRole('button', { name: 'Customize Home' }), 'Customize Home'],
    ] as const) {
      await trigger.click()
      const popup = page.getByRole('menu', { name: menu, exact: true }).locator('xpath=..')
      near((await box(popup)).width, width, menu)
      await page.keyboard.press('Escape')
    }
  })

  test.describe('on a Mac, where the desktop app is offered', () => {
    test.use({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36',
    })

    test('L205–209: Help offers Download apps and Documentation, and macOS wears its platform mark', async ({
      page,
    }) => {
      await open(page, liveRoute('/home'))
      await sidebar(page).getByRole('button', { name: 'Help' }).click()
      await expectMenu(page, 'Help', ['Download apps', 'Documentation'])
      await page.getByRole('menuitem', { name: 'Download apps' }).hover()
      const mac = page.getByRole('menuitem', { name: 'Sim for macOS' })
      const mark = await box(mac.locator('svg').first())
      near(mark.height, await token(page, '--size-icon'), 'mark height')
    })
  })

  test('L211–249: the invite modal: header, Close, its fields, Cancel and a primary send', async ({
    page,
  }) => {
    await open(page, liveRoute('/home'))
    await sidebar(page).getByRole('button', { name: 'Organization menu' }).click()
    await page
      .getByRole('dialog', { name: 'Organization menu' })
      .getByRole('button', { name: 'Invite' })
      .click()
    const dialog = page.getByRole('dialog', { name: 'Invite people' })
    await expect(dialog.getByRole('heading', { name: 'Invite people' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Close' })).toBeVisible()
    await expect(dialog.getByRole('textbox', { name: 'Email addresses' })).toBeVisible()
    await expect(dialog.getByRole('combobox', { name: 'Role' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toHaveAttribute(
      'data-variant',
      'default'
    )
    await expect(dialog.getByRole('button', { name: 'Send invites' })).toHaveAttribute(
      'data-variant',
      'primary'
    )
    const frame = await box(dialog)
    const heading = await box(dialog.getByRole('heading', { name: 'Invite people' }))
    near(heading.x - frame.x, await token(page, '--padding-dialog'), 'modal padding')
  })
})

test.describe('Home (L251–352)', () => {
  test('L253: the page sits --padding-page-inline and --padding-page-block from its edges, its header level with the sidebar’s Home', async ({
    page,
  }) => {
    await open(page, liveRoute('/home'))
    const heading = await box(main(page).getByRole('heading', { level: 1 }))
    const frame = await box(sidebar(page))
    const home = await box(sidebar(page).getByRole('link', { name: 'Home', exact: true }))
    near(heading.x - (frame.x + frame.width), await token(page, '--padding-page-inline'), 'inline')
    near(heading.y, await token(page, '--padding-page-block'), 'block')
    near(heading.y, home.y, 'level with Home')
  })

  test('L225, L231, L259–267: the greeting is xl medium, its description base muted --gap-item below', async ({
    page,
  }) => {
    await open(page, liveRoute('/home'))
    const heading = main(page).getByRole('heading', { level: 1 })
    const description = main(page).getByText('Your company’s knowledge and work, connected by Sim.')
    near(Number.parseFloat(await css(heading, 'font-size')), await token(page, '--text-xl'), 'size')
    expect(await css(heading, 'font-weight')).toBe(await tokenNumber(page, '--font-weight-medium'))
    expect(await css(description, 'color')).toBe(await tokenColor(page, '--color-text-muted'))
    const top = await box(heading)
    near((await box(description)).y - (top.y + top.height), await token(page, '--gap-item'), 'gap')
  })

  test('L269: description to Sim, composer to Recents and Recents to widgets sit --gap-block apart', async ({
    page,
  }) => {
    await open(page, liveRoute('/home'))
    const gap = await token(page, '--gap-block')
    const description = await box(
      main(page).getByText('Your company’s knowledge and work, connected by Sim.')
    )
    // The logo sits centered in its row beside the switch; the row is the block that follows.
    const row = await box(
      main(page)
        .getByRole('group', { name: 'Mode' })
        .locator('xpath=ancestor::*[.//*[@aria-label="Sim"]][1]')
    )
    near(row.y - (description.y + description.height), gap, 'description to the Sim row')
    const composer = await box(main(page).getByRole('region', { name: 'Start a conversation' }))
    const recents = await box(main(page).getByRole('region', { name: 'Recents', exact: true }))
    near(recents.y - (composer.y + composer.height), gap, 'composer to Recents')
    const widget = await box(main(page).getByRole('region', { name: 'Tasks run' }))
    near(widget.y - (recents.y + recents.height), gap, 'Recents to widgets')
  })

  test('L271: Customize Home lists its widgets under a section header', async ({ page }) => {
    await open(page, liveRoute('/home'))
    await main(page).getByRole('button', { name: 'Customize Home' }).click()
    const menu = page.getByRole('menu', { name: 'Customize Home' })
    await expect(menu).toContainText('Customize Home')
    expect(await menu.getByRole('menuitemcheckbox').allInnerTexts()).toEqual([
      'Tasks run',
      'Email',
      'Calendar',
    ])
  })

  test('L279: the switch reads Build and Research, and Research charts Searches beside the plain Sim logo', async ({
    page,
  }) => {
    await open(page, liveRoute('/home'))
    const mode = main(page).getByRole('group', { name: 'Mode' })
    await expect(mode.getByRole('radio')).toHaveCount(2)
    for (const name of ['Build', 'Research'])
      await expect(mode.getByRole('radio', { name, exact: true })).toBeVisible()
    await mode.getByRole('radio', { name: 'Research', exact: true }).check()
    await expect(main(page).getByRole('img', { name: 'Sim', exact: true })).toBeVisible()
    await expect(main(page).getByRole('img', { name: 'search', exact: true })).toHaveCount(0)
    await expect(main(page).getByRole('region', { name: 'Searches' })).toBeVisible()
  })

  test('L289, L295, L303: + and / on the left, microphone and send on the right, only send primary', async ({
    page,
  }) => {
    await open(page, liveRoute('/home'))
    const composer = main(page).getByRole('region', { name: 'Start a conversation' })
    await expect(composer.getByRole('button')).toHaveCount(4)
    const left = await box(composer.getByRole('button', { name: 'Add attachment' }))
    const slash = await box(composer.getByRole('button', { name: 'Skills' }))
    const mic = await box(composer.getByRole('button', { name: 'Voice input' }))
    const send = composer.getByRole('button', { name: 'Send message' })
    expect(left.x).toBeLessThan(slash.x)
    expect(slash.x).toBeLessThan(mic.x)
    expect(mic.x).toBeLessThan((await box(send)).x)
    await expect(send).toHaveAttribute('data-variant', 'primary')
    for (const name of ['Add attachment', 'Skills', 'Voice input'])
      await expect(composer.getByRole('button', { name })).not.toHaveAttribute(
        'data-variant',
        'primary'
      )
  })

  test('L497: the composer reserves exactly two lines of text', async ({ page }) => {
    await open(page, liveRoute('/home'))
    const field = main(page).getByRole('textbox', { name: /Ask about your business/ })
    const lines = await field.evaluate((element) => {
      const style = getComputedStyle(element)
      const text =
        element.getBoundingClientRect().height -
        Number.parseFloat(style.paddingTop) -
        Number.parseFloat(style.paddingBottom)
      return text / Number.parseFloat(style.lineHeight)
    })
    expect(lines).toBeCloseTo(2, 1)
  })

  test('L307–315: Recents is a section of horizontal links, each with an icon and a remove, no arrows', async ({
    page,
  }) => {
    await open(page, liveRoute('/home'))
    const recents = main(page).getByRole('region', { name: 'Recents', exact: true })
    await expect(recents.getByRole('heading', { name: 'Recents', level: 2 })).toBeVisible()
    const links = recents.getByRole('link')
    const tops = new Set<number>()
    for (const link of await links.all()) {
      tops.add(Math.round((await box(link)).y))
      await expect(link.locator('svg, img').first()).toBeVisible()
    }
    expect(tops.size).toBe(1)
    await expect(recents.getByRole('button', { name: /^Remove / })).toHaveCount(await links.count())
    await expect(recents.getByRole('button', { name: /scroll|previous|next/i })).toHaveCount(0)
  })

  test('L319–329: a widget title reads like a button label and its figure at xl', async ({
    page,
  }) => {
    await open(page, liveRoute('/home'))
    const widget = main(page).getByRole('region', { name: 'Tasks run' })
    const title = widget.getByRole('heading', { name: 'Tasks run' })
    near(
      Number.parseFloat(await css(title, 'font-size')),
      await token(page, '--text-base'),
      'title size'
    )
    expect(await css(title, 'font-weight')).toBe(await tokenNumber(page, '--font-weight-regular'))
    const figure = widget.getByRole('paragraph').first()
    near(
      Number.parseFloat(await css(figure, 'font-size')),
      await token(page, '--text-xl'),
      'figure size'
    )
  })

  test('L323: a widget menu says "Hide calendar"', async ({ page }) => {
    await open(page, liveRoute('/home'))
    await main(page)
      .getByRole('region', { name: 'Calendar', exact: true })
      .getByRole('button', { name: 'Calendar actions' })
      .click()
    await expectMenu(page, 'Calendar actions', ['Hide calendar'])
  })

  test('L331: the connect screen is a bordered box in its widget, centered, with border-shadow buttons', async ({
    page,
  }) => {
    await open(page, liveRoute('/home'))
    const widget = main(page).getByRole('region', { name: 'Calendar' })
    const prompt = widget.getByText('Connect your calendar')
    near(
      Number.parseFloat(
        await prompt
          .locator('xpath=..')
          .evaluate((element) => getComputedStyle(element).borderTopWidth)
      ),
      await token(page, '--stroke-border'),
      'connect border'
    )
    for (const name of ['Google Calendar', 'Outlook'])
      await expect(widget.getByRole('button', { name })).toHaveAttribute('data-variant', 'outline')
    const frame = await box(widget)
    const text = await box(prompt)
    near(text.x + text.width / 2, frame.x + frame.width / 2, 'centered')
  })

  test('L333, L337: no Get started, and the widgets are Home’s', async ({ page }) => {
    await open(page, liveRoute('/home'))
    await expect(main(page).getByText(/get started/i)).toHaveCount(0)
    for (const name of ['Tasks run', 'Email', 'Calendar'])
      await expect(main(page).getByRole('region', { name, exact: true })).toBeVisible()
  })
})

test.describe('Connect (L353–492)', () => {
  test('L355–375: title, description, tabs and control bar spaced like Home', async ({ page }) => {
    await open(page, liveRoute('/connect'))
    const heading = await box(main(page).getByRole('heading', { name: 'Connect', level: 1 }))
    near(
      heading.x - (await box(sidebar(page))).width,
      await token(page, '--padding-page-inline'),
      'inline'
    )
    near(heading.y, await token(page, '--padding-page-block'), 'block')
    const description = await box(main(page).getByText(/^Connect your tools/))
    near(description.y - (heading.y + heading.height), await token(page, '--gap-item'), 'text gap')
    const tabs = await box(main(page).getByRole('navigation', { name: 'Integration categories' }))
    near(tabs.y - (description.y + description.height), await token(page, '--gap-block'), 'tabs')
    // The search field sits centered in a control-height bar.
    const search = await box(main(page).getByRole('searchbox', { name: 'Search apps' }))
    const control = await token(page, '--size-control')
    const barTop = search.y + search.height / 2 - control / 2
    near(barTop - (tabs.y + tabs.height), await token(page, '--gap-icon'), 'control bar')
    const first = await box(
      main(page)
        .getByRole('region', { name: /^(Connected|Available)$/ })
        .first()
    )
    near(first.y - (barTop + control), await token(page, '--gap-section'), 'first section')
  })

  test('L365: the tabs are buttons in a scroll area, with no arrows', async ({ page }) => {
    await open(page, liveRoute('/connect'))
    const tabs = main(page).getByRole('navigation', { name: 'Integration categories' })
    await expect(tabs.getByRole('link')).toHaveText(['Apps', 'Skills', 'MCPs', 'Credentials'])
    await expect(tabs.getByRole('button')).toHaveCount(0)
  })

  test('L377, L387–391: sections list apps in two columns, and Connected waits for a connection', async ({
    page,
  }) => {
    await open(page, liveRoute('/connect'))
    await expect(main(page).getByRole('region', { name: 'Connected', exact: true })).toHaveCount(0)
    const items = main(page)
      .getByRole('region', { name: 'Available', exact: true })
      .getByRole('listitem')
    const first = await box(items.nth(0))
    const second = await box(items.nth(1))
    near(second.y, first.y, 'same row')
    expect(second.x).toBeGreaterThan(first.x + first.width / 2)
  })

  test('L491: an app’s description keeps to one line', async ({ page }) => {
    await open(page, liveRoute('/connect'))
    const item = main(page)
      .getByRole('region', { name: 'Available', exact: true })
      .getByRole('listitem')
      .first()
    const wrapped = await item.evaluate((element) =>
      [...element.querySelectorAll('*')]
        .filter((node) =>
          [...node.childNodes].some((child) => child.nodeType === 3 && child.textContent?.trim())
        )
        .filter(
          (node) =>
            node.getBoundingClientRect().height >
            Number.parseFloat(getComputedStyle(node).lineHeight) + 1
        )
        .map((node) => node.textContent)
    )
    expect(wrapped).toEqual([])
  })

  test('L405–417: an app page: Back, its row, credentials with Docs and Connect, skills marked /, templates with one icon', async ({
    page,
  }) => {
    await open(page, liveRoute('/connect/gmail'))
    await expect(main(page).getByRole('link', { name: 'Back' })).toBeVisible()
    await expect(main(page).getByRole('list', { name: 'Gmail' })).toBeVisible()
    const credentials = main(page).getByRole('region', { name: 'Connected credentials' })
    await expect(credentials.getByRole('link', { name: 'Docs' })).toBeVisible()
    await expect(credentials.getByRole('button', { name: 'Connect' })).toBeVisible()
    await expect(
      credentials.getByRole('heading', { name: 'Connected credentials' })
    ).not.toContainText(/\d/)
    // Every skill row carries the one slash glyph (L413).
    const skills = main(page)
      .getByRole('region', { name: 'Skills', exact: true })
      .getByRole('listitem')
    const glyphs = await skills.evaluateAll((items) =>
      items.map(
        (item) => item.querySelectorAll('svg').length === 1 && item.querySelector('svg')?.innerHTML
      )
    )
    expect(glyphs.length).toBeGreaterThan(0)
    expect(new Set(glyphs).size).toBe(1)
    expect(glyphs[0]).toBeTruthy()
    const templates = main(page)
      .getByRole('region', { name: 'Agent templates' })
      .getByRole('listitem')
    expect(await templates.count()).toBeGreaterThan(0)
    for (const template of await templates.all())
      await expect(template.locator('svg, img')).toHaveCount(1)
  })

  test('L415, L427: Connect’s section headers are default size', async ({ page }) => {
    await open(page, liveRoute('/connect/gmail'))
    const heading = main(page).getByRole('heading', { name: 'Connected credentials' })
    near(
      Number.parseFloat(await css(heading, 'font-size')),
      await token(page, '--text-base'),
      'header size'
    )
  })

  test('L431–447, L451–453: a credential: Back, Disconnect then Reconnect, tabs, a view-only ID with copy, an access table', async ({
    page,
  }) => {
    await page.setViewportSize(VIEWPORT)
    await signIn(page, requireEnv('PLATFORM_LIVE_CONNECTED_EMAIL'), CREDENTIAL)
    await expect(main(page).getByRole('link', { name: 'Back' })).toBeVisible()
    const disconnect = await box(main(page).getByRole('button', { name: 'Disconnect' }))
    const reconnect = await box(main(page).getByRole('button', { name: 'Reconnect' }))
    expect(disconnect.x).toBeLessThan(reconnect.x)
    const tabs = main(page).getByRole('tablist', { name: 'Credential details' })
    expect(await tabs.getByRole('tab').allInnerTexts()).toEqual([
      'Details',
      'Access',
      'Permissions',
    ])
    const credentialId = main(page).getByRole('textbox', { name: 'Credential ID' })
    await expect(credentialId).not.toBeEditable()
    await expect(
      credentialId.locator('..').getByRole('button', { name: 'Copy', exact: true })
    ).toBeVisible()
    await tabs.getByRole('tab', { name: 'Access' }).click()
    await expect(main(page).getByRole('table')).toBeVisible()
    await expect(main(page).getByRole('searchbox')).toBeVisible()
  })

  test('L123, L463, L475: a destructive button rests like a default one and reddens on hover', async ({
    page,
  }) => {
    await page.setViewportSize(VIEWPORT)
    await signIn(page, requireEnv('PLATFORM_LIVE_CONNECTED_EMAIL'), CREDENTIAL)
    const disconnect = main(page).getByRole('button', { name: 'Disconnect' })
    await expect(disconnect).toBeVisible()
    expect(await css(disconnect, 'color')).toBe(await tokenColor(page, '--color-text'))
    await disconnect.hover()
    await expect
      .poll(() => css(disconnect, 'color'))
      .toBe(await tokenColor(page, '--color-destructive'))
  })

  test('L449: a disabled control does not dim', async ({ page }) => {
    await open(page, `${WORKSPACE}/logs`)
    const exportButton = main(page).getByRole('button', { name: 'Export' })
    await expect(exportButton).toBeDisabled()
    expect(await css(exportButton, 'opacity')).toBe('1')
    expect(await css(exportButton, 'cursor')).toBe('not-allowed')
  })

  test('L471, L473, L483–485: MCPs connect here, and Credentials creates a credential in a modal', async ({
    page,
  }) => {
    await open(page, liveRoute('/connect?tab=mcps'))
    await expect(main(page).getByRole('button', { name: 'Connect MCP' })).toBeVisible()
    await page.goto(liveRoute('/connect?tab=credentials'))
    await main(page).getByRole('button', { name: 'Create credential' }).click()
    await expect(page.getByRole('dialog')).toBeVisible()
  })

  test('L489: Search’s old address leads Home, since Sim Search is Command K', async ({ page }) => {
    await open(page, liveRoute('/search?q=renewal'))
    await expect(page).toHaveURL(/\/home\?q=renewal$/)
  })
})

test.describe('Chat (L493–560)', () => {
  test('L495, L501: the title is button type, centered with the sidebar toggle', async ({
    page,
  }) => {
    await open(page, CHAT)
    const title = main(page).getByRole('heading', { level: 1 })
    near(Number.parseFloat(await css(title, 'font-size')), await token(page, '--text-base'), 'size')
    expect(await css(title, 'font-weight')).toBe(await tokenNumber(page, '--font-weight-regular'))
    const heading = await box(title)
    const toggle = await box(sidebar(page).getByRole('button', { name: 'Collapse sidebar' }))
    near(heading.y + heading.height / 2, toggle.y + toggle.height / 2, 'centers')
  })

  test('L495, decision of 2026-12-18: messages and the composer share one column at the reading measure', async ({
    page,
  }) => {
    await open(page, CHAT)
    const message = await box(main(page).getByRole('article').first())
    const composer = await main(page)
      .getByRole('textbox', { name: 'Ask a follow-up…' })
      .evaluate((field) => {
        let frame: HTMLElement | null = field
        while (frame && getComputedStyle(frame).borderTopWidth === '0px')
          frame = frame.parentElement
        if (!frame) throw new Error('The composer draws its border')
        const { x, width } = frame.getBoundingClientRect()
        return { x, width }
      })
    near(composer.x, message.x, 'start edge')
    near(composer.x + composer.width, message.x + message.width, 'end edge')
    expect(message.width).toBeLessThanOrEqual((await token(page, '--size-reading')) + 1)
  })

  test('L497: the chat composer reserves the same two lines as Home’s', async ({ page }) => {
    await open(page, CHAT)
    const chat = await box(main(page).getByRole('textbox', { name: 'Ask a follow-up…' }))
    await page.goto(liveRoute('/home'))
    const home = await box(main(page).getByRole('textbox', { name: /Ask about your business/ }))
    near(chat.height, home.height, 'composer height')
  })

  test('L499, L503: the panel toggle mirrors the sidebar’s, and the open panel pads by --padding-control', async ({
    page,
  }) => {
    await open(page, CHAT)
    const pad = await token(page, '--padding-control')
    const toggle = main(page).getByRole('button', { name: 'Open chat panel' })
    const closed = await box(toggle)
    near(VIEWPORT.width - (closed.x + closed.width), pad, 'toggle inset')
    await toggle.click()
    const panel = page.getByRole('complementary', { name: 'Chat panel' })
    const frame = await box(panel)
    const close = await box(panel.getByRole('button', { name: 'Close chat panel' }))
    near(frame.x + frame.width - (close.x + close.width), pad, 'panel right')
    near(close.y - frame.y, pad, 'panel top')
  })

  test('L505, L507: a sent message: button padding on the hover color, small time and copy', async ({
    page,
  }) => {
    await open(page, CHAT)
    const message = main(page).getByRole('article').first()
    const bubble = message.getByRole('paragraph').filter({ hasText: /^About Quarterly review$/ })
    expect(await css(bubble, 'background-color')).toBe(
      await tokenBackground(page, '--color-subtle')
    )
    near(
      Number.parseFloat(await css(bubble, 'padding-left')),
      await token(page, '--padding-control'),
      'padding'
    )
    near(
      Number.parseFloat(await css(message.locator('time').first(), 'font-size')),
      await token(page, '--text-sm'),
      'time'
    )
    near(
      (await box(message.getByRole('button', { name: 'Copy message' }))).height,
      await token(page, '--size-control-sm'),
      'copy'
    )
  })

  test('L511–529: an answer opens with "Worked for" over a rule, its buttons always show, no sources', async ({
    page,
  }) => {
    await open(page, CHAT)
    const conversation = main(page).getByRole('region', { name: 'Conversation' })
    await expect(conversation.getByText(/^Worked for /)).toBeVisible()
    await expect(conversation.getByRole('separator').first()).toBeVisible()
    for (const name of ['Copy response', 'Rate response', 'Fork in new chat'])
      expect(await css(conversation.getByRole('button', { name }), 'opacity')).toBe('1')
    await expect(conversation.getByRole('button', { name: /sources/i })).toHaveCount(0)
  })

  test('L535–559: the web panel: removable tabs, a new tab, expand and close, Recents, then the workspaces', async ({
    page,
  }) => {
    await open(page, CHAT)
    await main(page).getByRole('button', { name: 'Open chat panel' }).click()
    const panel = page.getByRole('complementary', { name: 'Chat panel' })
    const tabs = panel.getByRole('region', { name: 'Chat panel tabs' })
    await expect(tabs.getByRole('button', { name: /^Remove / }).first()).toBeVisible()
    for (const name of ['New panel tab', 'Expand panel', 'Close chat panel'])
      await expect(panel.getByRole('button', { name })).toBeVisible()
    await expect(panel.getByRole('region', { name: 'Recents', exact: true })).toBeVisible()
    await expect(panel.getByRole('region', { name: 'Workspaces', exact: true })).toBeVisible()
    await expect(panel.getByText(/^(Terminal|Browser)$/)).toHaveCount(0)
  })
})

test.describe('Workspaces (L561–653)', () => {
  test('L563–571: the header, then the tabs in the brief’s order', async ({ page }) => {
    await open(page, `${WORKSPACE}/workflows`)
    const heading = await box(main(page).getByRole('heading', { level: 1 }))
    near(
      heading.x - (await box(sidebar(page))).width,
      await token(page, '--padding-page-inline'),
      'inline'
    )
    near(heading.y, await token(page, '--padding-page-block'), 'block')
    const tabs = main(page).getByRole('navigation', { name: 'Operations pages' })
    expect(await tabs.getByRole('link').allInnerTexts()).toEqual([
      'Workflows',
      'Tables',
      'Files',
      'Knowledge bases',
      'Logs',
      'Teammates',
      'Settings',
    ])
    near(
      (await box(tabs)).y - (heading.y + heading.height),
      await token(page, '--gap-block'),
      'tabs'
    )
  })

  test('L573–586: Workflows, Tables and Files are data tables with select-all, actions, and the main action last', async ({
    page,
  }) => {
    await open(page, `${WORKSPACE}/workflows`)
    for (const [path, name, action] of [
      ['workflows', 'Workflows', 'New workflow'],
      ['tables', 'Tables', 'New table'],
      ['files', 'Files', 'New file'],
    ] as const) {
      await page.goto(`${WORKSPACE}/${path}`)
      const table = main(page).getByRole('table', { name })
      await expect(table.getByRole('checkbox', { name: /^Select all/ })).toBeAttached()
      await expect(table.getByRole('columnheader', { name: 'Actions' })).toBeAttached()
      const primary = main(page).getByRole('button', { name: action })
      await expect(primary).toHaveAttribute('data-variant', 'outline')
      const right = await box(primary)
      for (const other of await main(page).locator('button[data-variant]').all()) {
        const bounds = await other.boundingBox()
        if (bounds && Math.abs(bounds.y - right.y) < 2)
          expect(bounds.x).toBeLessThanOrEqual(right.x)
      }
    }
  })

  test('L593–596: a workflow row carries no type icon', async ({ page }) => {
    const workflowId = `platform-live-workflow-${generateId()}`
    await withLiveDatabase(
      (sql) => sql`insert into workflow
        (id, user_id, workspace_id, name, last_synced, created_at, updated_at)
        values (${workflowId}, (select id from "user" where email = ${adminEmail()}), ${WORKSPACE_ID},
          'Brief row check', now(), now(), now())`
    )
    try {
      await open(page, `${WORKSPACE}/workflows`)
      const row = main(page).getByRole('row', { name: /Brief row check/ })
      await expect(row).toBeVisible()
      await expect(row.getByRole('cell').nth(1).locator('svg')).toHaveCount(0)
    } finally {
      await withLiveDatabase((sql) => sql`delete from workflow where id = ${workflowId}`)
    }
  })

  test('L597–602: Logs is a data table with no search and no select-all', async ({ page }) => {
    await open(page, `${WORKSPACE}/logs`)
    await expect(main(page).getByRole('table', { name: 'Runs' })).toBeVisible()
    await expect(main(page).getByRole('searchbox')).toHaveCount(0)
    await expect(main(page).getByRole('checkbox', { name: /^Select all/ })).toHaveCount(0)
  })

  test('L605–624: Settings is one page of sections, with no Sim Mailer', async ({ page }) => {
    await open(page, `${WORKSPACE}/settings`)
    for (const name of ['Workspace', 'Tools', 'Developer', 'System'])
      await expect(main(page).getByRole('heading', { name, exact: true })).toBeVisible()
    await expect(main(page).getByText(/mailer/i)).toHaveCount(0)
  })

  test('L625–630: Teammates is an access table with Invite to email and a workspace role', async ({
    page,
  }) => {
    await open(page, `${WORKSPACE}/teammates`)
    await expect(main(page).getByRole('table', { name: 'Teammates' })).toBeVisible()
    await main(page).getByRole('button', { name: 'Invite' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('textbox').first()).toBeVisible()
    await expect(dialog.getByRole('combobox').first()).toBeVisible()
  })

  test('L645, L648: the sidebar resizes from its edge', async ({ page }) => {
    await open(page, liveRoute('/home'))
    await expect(page.getByRole('separator', { name: 'Resize sidebar' })).toBeVisible()
  })

  test('L491, L594: every Knowledge header keeps its whole label at a laptop width', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await signInAsAdmin(page, `${WORKSPACE}/knowledge`)
    const headers = main(page).getByRole('columnheader')
    await expect(headers.first()).toBeVisible()
    const clipped = await headers.evaluateAll((cells) =>
      cells
        // The select-all and actions columns carry a visually hidden name, clipped on purpose.
        .filter((cell) => !['selection', 'action'].includes(cell.getAttribute('data-kind') ?? ''))
        .filter((cell) =>
          [...cell.querySelectorAll('span')].some((span) => span.scrollWidth > span.clientWidth + 1)
        )
        .map((cell) => cell.textContent)
    )
    expect(clipped).toEqual([])
  })
})
