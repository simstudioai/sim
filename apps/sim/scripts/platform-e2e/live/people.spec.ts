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
 * People is blank until its design pass (Emir, 2026-11-12: "Delete all the UI for now and keep the
 * logic"): its route and access gate stay, so a viewer given the directory reaches a page that
 * paints nothing in the shell, and one withheld it gets no People at all.
 */
test('an admin given the directory reaches People from the sidebar, a blank page', async ({
  page,
}) => {
  await signInAsAdmin(page, liveRoute('/home'))
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('link', { name: 'People', exact: true })
    .click()
  await expect(page).toHaveURL(liveRoutePattern('/people', '$'))
  await expect(page).toHaveTitle('People | Sim')
  // A not-found, error or unavailable state would paint a `main`.
  await expect(page.getByRole('main')).toHaveCount(0)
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
