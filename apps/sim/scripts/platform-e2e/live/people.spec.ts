import { expect } from '@playwright/test'
import {
  memberEmail,
  organizationId,
  signIn,
  signInAsAdmin,
} from '@/scripts/platform-e2e/live/session'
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
