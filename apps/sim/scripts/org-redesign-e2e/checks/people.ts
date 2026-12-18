import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { fullPageScreenshot } from '@/scripts/org-redesign-e2e/checks/walk'
import { ADMIN, MEMBER } from '@/scripts/org-redesign-e2e/fixture'
import {
  artifactDirectory,
  check,
  DESKTOP,
  expect,
  onHome,
  org,
  PHONE,
  section,
  url,
  withSession,
} from '@/scripts/org-redesign-e2e/harness'
import {
  composer,
  mainNav,
  navLabels,
  pageTurn,
  routePrefetched,
} from '@/scripts/org-redesign-e2e/locators'

export async function peoplePhaseChecks() {
  section('People with its flag on')
  // Links is a Settings section now (org-parity.md, "Sim Links entry"), so it leaves the nav.
  await check('nav: People sits after Connect', async () => {
    await onHome(MEMBER, async ({ page }) => {
      assert.deepEqual(await navLabels(page), ['Home', 'Connect', 'People'])
    })
  })
  // Loading paints nothing (app/(product)/AGENTS.md): People has no loading.tsx, so the shell keeps the
  // page it leaves on screen until People's own read lands.
  await check('People keeps Home on screen while it loads, then replaces it', async () => {
    await withSession(MEMBER, async ({ page }) => {
      const hold = createDeferred<void>()
      const requested = createDeferred<void>()
      const isPeoplePayload = (address: URL) =>
        address.pathname.endsWith('/people') && address.searchParams.has('_rsc')
      await page.route(isPeoplePayload, async (route) => {
        if (route.request().headers()['next-router-prefetch'] === undefined) {
          requested.resolve()
          await hold.promise
        }
        await route.continue()
      })
      const prefetched = routePrefetched(page, isPeoplePayload)
      await page.goto(url(org.home))
      const link = mainNav(page).getByRole('link', { name: 'People', exact: true })
      await link.hover()
      await prefetched()
      await link.click()
      await requested.promise
      await pageTurn(page)
      const heading = page.getByRole('heading', { name: 'People', exact: true })
      try {
        await expect(composer(page)).toBeVisible()
        await expect(heading).toHaveCount(0)
        await expect(page.getByRole('status', { name: /loading/i })).toHaveCount(0)
      } finally {
        hold.resolve()
      }
      await expect(heading).toBeVisible()
    })
  })
  await check(
    'a member sees the whole organization as one chart, opening on themself',
    async () => {
      await withSession(MEMBER, async (session) => {
        const { page } = session
        await page.goto(url(org.people))
        await expect(page.getByRole('heading', { name: 'People', exact: true })).toBeVisible()
        const chart = page.getByRole('region', { name: 'Org chart' })
        await expect(chart).toBeVisible()
        await expect(
          chart.locator('button[aria-current="true"]', { hasText: MEMBER.name })
        ).toBeVisible()
        await expect(
          page
            .getByRole('complementary', { name: 'Person details' })
            .getByRole('heading', { name: MEMBER.name })
        ).toBeVisible()
        await expect(page.getByRole('navigation', { name: 'Reporting path' })).toHaveCount(0)
      })
    }
  )
  await check('search finds a person and Enter focuses the chart on them', async () => {
    await withSession(MEMBER, async ({ page }) => {
      await page.goto(url(org.people))
      // Arriving names the member themself, so Enter must name someone else.
      await expect(page).toHaveURL(/[?&]focus=/)
      const arrived = page.url()
      const search = page.getByRole('searchbox', { name: 'Search people' })
      await search.fill(ADMIN.name)
      await expect(
        page.getByRole('status').filter({ hasText: /^\d[\d,]* (person|people)$/ })
      ).toBeVisible()
      await search.press('Enter')
      await expect(page).not.toHaveURL(arrived)
      await expect(search).toHaveValue('')
      await expect(
        page
          .getByRole('region', { name: 'Org chart' })
          .locator('button[aria-current="true"]', { hasText: ADMIN.name })
      ).toBeVisible()
    })
  })
  await walkPeopleRoutes()
}

async function walkPeopleRoutes() {
  for (const persona of [MEMBER, ADMIN]) {
    for (const theme of ['light', 'dark'] as const) {
      await check(`${persona.key} ${theme}: People screenshots`, async () => {
        await withSession(
          persona,
          async (session) => {
            for (const viewport of [DESKTOP, PHONE]) {
              await session.page.setViewportSize({ width: viewport.width, height: viewport.height })
              for (const [name, path] of [['chart', org.people]]) {
                const response = await session.page.goto(url(path))
                assert((response?.status() ?? 500) < 400, `${path} ${response?.status()}`)
                await session.contentReady()
                await expect(
                  session.page.getByRole('heading', { name: 'People', exact: true }),
                  `${path} rendered no People page`
                ).toBeVisible()
                await fullPageScreenshot(
                  session.page,
                  resolve(
                    artifactDirectory,
                    `${persona.key}__people-${name}__${viewport.name}__${theme}.png`
                  ),
                  viewport
                )
              }
            }
          },
          { theme }
        )
      })
    }
  }
}
