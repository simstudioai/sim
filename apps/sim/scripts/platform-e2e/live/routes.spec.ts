import path from 'node:path'
import { expect, type Locator, type Page } from '@playwright/test'
import {
  adminEmail,
  memberEmail,
  organizationId,
  reportDir,
  signIn,
} from '@/scripts/platform-e2e/live/session'
import { liveRoute } from '@/scripts/platform-e2e/routes'
import { test } from '@/scripts/platform-e2e/test'

/**
 * Opens every route the way a member would, in both themes at desktop and narrow widths, and leaves
 * a screenshot of each. A route fails on what a person would call broken even when the page looks
 * rendered: an uncaught error, a hydration mismatch, a CSP block, or a server error behind it.
 */
const SCREENSHOTS = path.join(reportDir, 'screenshots')

/** What a route paints inside its `main` once it has rendered its own content, not the shell's. */
type Landmark = (main: Locator) => Locator

const pageHeading =
  (name: string | RegExp): Landmark =>
  (main) =>
    main.getByRole('heading', { level: 1, name, exact: typeof name === 'string' || undefined })

/**
 * A Settings section's `main` opens on the title its navigation gives it (`settings-navigation.ts`),
 * or on its sub-view's own title when the route opens one, since a page renders one header.
 */
const settingsHeading = pageHeading

const composer: Landmark = (main) => main.getByRole('textbox').first()

/**
 * A route that paints nothing inside the shell by design. People is blank until its design pass
 * (Emir, 2026-11-12: "Delete all the UI for now and keep the logic"): its route and access gate
 * stay, so it opens on the shell with no `main`, where a not-found, error or unavailable state
 * would paint one.
 */
const BLANK = null

const ADMIN_ROUTES: readonly (readonly [string, string, Landmark | null])[] = [
  ['home', liveRoute('/home'), pageHeading(/\S/)],
  ['chat-new', liveRoute('/chat'), composer],
  [
    'chat-existing',
    liveRoute('/chat/11111111-1111-4111-8111-111111111111'),
    (main) => main.getByRole('region', { name: 'Conversation' }),
  ],
  // Where Home's Research and a search result's Summarize start an Assistant chat.
  ['chat-assistant-new', liveRoute('/chat?mode=assistant'), composer],
  [
    'chat-assistant-existing',
    liveRoute('/chat/22222222-2222-4222-8222-222222222222'),
    (main) => main.getByRole('region', { name: 'Conversation' }),
  ],
  ['people', liveRoute('/people'), BLANK],
  ['connect', liveRoute('/connect'), pageHeading('Connect')],
  ['settings-preferences', liveRoute('/settings'), settingsHeading('Preferences')],
  ['settings-notifications', liveRoute('/settings/notifications'), settingsHeading('Preferences')],
  [
    'settings-shortcuts',
    liveRoute('/settings/keyboard-shortcuts'),
    settingsHeading('Keyboard shortcuts'),
  ],
  ['settings-privacy', liveRoute('/settings/privacy'), settingsHeading('Privacy')],
  ['settings-account', liveRoute('/settings/account'), settingsHeading('Preferences')],
  [
    'settings-recently-deleted',
    liveRoute('/settings/recently-deleted'),
    settingsHeading('Recently deleted'),
  ],
  ['settings-members', liveRoute('/settings/members'), settingsHeading('Members')],
  ['settings-requests', liveRoute('/settings/requests'), settingsHeading('Requests')],
  ['settings-billing', liveRoute('/settings/billing'), settingsHeading('Subscription')],
  ['settings-usage', liveRoute('/settings/usage'), settingsHeading('Insights')],
  ['settings-usage-events', liveRoute('/settings/usage/events'), settingsHeading('Usage events')],
  ['settings-links', liveRoute('/settings/links'), settingsHeading('Links')],
  [
    'settings-whitelabeling',
    liveRoute('/settings/whitelabeling'),
    settingsHeading('White-labeling'),
  ],
  ['settings-audit-logs', liveRoute('/settings/audit-logs'), settingsHeading('Audit logs')],
  [
    'settings-access-control',
    liveRoute('/settings/access-control'),
    settingsHeading('Permission groups'),
  ],
  ['settings-sso', liveRoute('/settings/sso'), settingsHeading('Single sign-on')],
  ['settings-security', liveRoute('/settings/security'), settingsHeading('Security')],
  [
    'settings-data-retention',
    liveRoute('/settings/data-retention'),
    settingsHeading('Data retention'),
  ],
  ['settings-data-drains', liveRoute('/settings/data-drains'), settingsHeading('Data drains')],
]

const MEMBER_ROUTES: readonly (readonly [string, string, Landmark])[] = [
  ['member-home', liveRoute('/home'), pageHeading(/\S/)],
  ['member-settings-members', liveRoute('/settings/members'), settingsHeading('Members')],
]

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'narrow', width: 390, height: 844 },
] as const

const THEMES = ['light', 'dark'] as const

/** Everything a route may do wrong without its page failing to render. */
function watchForBreakage(page: Page) {
  const problems: string[] = []
  page.on('pageerror', (error) => problems.push(`uncaught: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    const text = message.text()
    if (/content security policy|hydrat|minified react error/i.test(text)) {
      problems.push(`console: ${text}`)
    }
  })
  page.on('response', (response) => {
    const url = new URL(response.url())
    if (
      response.status() >= 500 ||
      (url.pathname.includes('/_next/') && response.status() >= 400)
    ) {
      problems.push(`${response.status()} ${response.request().method()} ${url.pathname}`)
    }
  })
  return problems
}

/**
 * The page has rendered its own content and holds no loading state, so its screenshot is of it. The
 * route's landmark sits inside its `main`, so a shell painted around an empty page does not pass.
 * A {@link BLANK} route instead paints the shell, whose sidebar toggle shows at every width, and
 * no `main` at all.
 */
async function settle(page: Page, route: string, landmark: Landmark | null) {
  const main = page.getByRole('main')
  if (landmark === BLANK) {
    await expect(
      page.getByRole('button', { name: /^(Collapse|Expand) sidebar$/ }).filter({ visible: true }),
      `${route} painted no shell`
    ).toBeVisible()
    await expect(main, `${route} painted a page where it should be blank`).toHaveCount(0)
  } else {
    await expect(main, `${route} rendered no main content`).toHaveText(/\S/)
    await expect(landmark(main), `${route} rendered an empty shell`).toBeVisible()
  }
  await expect(
    page.getByRole('status', { name: /Loading/i }),
    `${route} is still loading`
  ).toHaveCount(0)
}

async function visitEverywhere(page: Page, name: string, route: string, landmark: Landmark | null) {
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height })
    for (const colorScheme of THEMES) {
      await page.emulateMedia({ colorScheme })
      const response = await page.goto(route)
      expect(response?.status(), `${route} status`).toBeLessThan(400)
      await settle(page, route, landmark)
      await page.screenshot({
        path: path.join(SCREENSHOTS, `${name}-${viewport.name}-${colorScheme}.png`),
        fullPage: true,
      })
      const unstyled = await page.evaluate(() =>
        getComputedStyle(document.body).fontFamily.includes('Times')
      )
      expect(unstyled, `${route} rendered with no stylesheet`).toBe(false)
    }
  }
}

for (const [routes, email] of [
  [ADMIN_ROUTES, adminEmail],
  [MEMBER_ROUTES, memberEmail],
] as const) {
  for (const [name, route, landmark] of routes) {
    test(`${name} renders healthy in both themes at both widths`, async ({ page }) => {
      const problems = watchForBreakage(page)
      await signIn(page, email(), route)
      await visitEverywhere(page, name, route, landmark)
      expect(problems).toEqual([])
    })
  }
}

test('people-profile renders healthy in both themes at both widths', async ({ page }) => {
  const problems = watchForBreakage(page)
  await signIn(page, adminEmail(), liveRoute('/people'))
  const people = await page.request.get(`/api/organizations/${organizationId()}/people`)
  const { people: rows } = (await people.json()) as { people: { memberId: string }[] }
  const first = rows[0]
  if (!first) throw new Error('The seeded directory is empty')
  await visitEverywhere(page, 'people-profile', liveRoute(`/people/${first.memberId}`), BLANK)
  expect(problems).toEqual([])
})

test('Each route names its own tab', async ({ page }) => {
  await signIn(page, adminEmail(), liveRoute('/home'))
  const titles = [
    [liveRoute('/home'), 'Home'],
    [liveRoute('/chat'), 'Chat'],
    [liveRoute('/connect'), 'Connect'],
    [liveRoute('/people'), 'People'],
    [liveRoute('/settings'), 'Preferences'],
    [liveRoute('/settings/members'), 'Members'],
    [liveRoute('/settings/usage/events'), 'Usage events'],
  ]
  for (const [route, title] of titles) {
    await page.goto(route as string)
    await expect(page).toHaveTitle(`${title} | Sim`)
  }
})
