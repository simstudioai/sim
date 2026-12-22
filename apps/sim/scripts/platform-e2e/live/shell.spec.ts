import { expect, type Page } from '@playwright/test'
import {
  adminEmail,
  memberEmail,
  organizationId,
  organizationName,
  signIn,
  signInThroughForm,
} from '@/scripts/platform-e2e/live/session'
import {
  removeWorkspacesNamed,
  withLiveDatabase,
} from '@/scripts/platform-e2e/live/support/database'
import { liveLoginPattern, liveRoute, liveRoutePattern } from '@/scripts/platform-e2e/routes'
import { test } from '@/scripts/platform-e2e/test'

test('signing in through the zone lands on a shell showing the real organization', async ({
  page,
}) => {
  await page.goto(liveRoute(''))
  await expect(page).toHaveURL(liveLoginPattern(''))
  await signInThroughForm(page, adminEmail(), liveRoute(''))

  await expect(page).toHaveURL(liveRoutePattern('', '(?:/|$)'))
  await expect(page.getByRole('button', { name: 'Organization menu' })).toContainText(
    organizationName()
  )
})

async function open(page: Page, email: string) {
  await signIn(page, email, liveRoute(''))
  await expect(page).toHaveURL(liveRoutePattern('', '/'))
  await expect(page.getByRole('button', { name: 'Organization menu' })).toBeVisible()
}

const openAsAdmin = (page: Page) => open(page, adminEmail())

test('a member is offered no Invite, and the server refuses a rename anyway', async ({ page }) => {
  await open(page, memberEmail())

  await page.getByRole('button', { name: 'Organization menu' }).click()
  const card = page.getByRole('dialog', { name: 'Organization menu' })
  await expect(card.getByRole('button', { name: 'Settings' })).toBeVisible()
  await expect(card.getByRole('button', { name: 'Invite' })).toHaveCount(0)

  const rename = await page.request.put(`/api/organizations/${organizationId()}`, {
    data: { name: 'Not allowed' },
  })
  expect(rename.status()).toBe(403)
})

test('navigation lists what the surface grants, and leaves for legacy routes in a full navigation', async ({
  page,
}) => {
  await openAsAdmin(page)
  const surfaceResponse = await page.request.get('/api/organizations/surface')
  const surface = (await surfaceResponse.json()) as {
    mothershipAvailable: boolean
    navFlags: { people: boolean }
  }
  const nav = page.getByRole('navigation', { name: 'Main navigation' })
  const granted: Record<string, boolean> = {
    Home: surface.mothershipAvailable,
    Connect: true,
    People: surface.navFlags.people,
    Search: false,
    Benchmark: false,
  }
  for (const [label, visible] of Object.entries(granted)) {
    await expect(nav.getByRole('link', { name: label, exact: true })).toHaveCount(visible ? 1 : 0)
  }

  await nav.getByRole('link', { name: 'Home', exact: true }).click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Open in new tab' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Copy link' })).toHaveCount(0)
  await page.keyboard.press('Escape')
})

test('creating a workspace opens it in the zone, on its Workflows tab', async ({ page }) => {
  await openAsAdmin(page)
  const name = `Live check ${Date.now()}`
  try {
    await page
      .getByRole('region', { name: 'Workspaces', exact: true })
      .getByRole('button', { name: 'Add workspace' })
      .click()
    await page.getByRole('textbox', { name: 'Workspace name' }).fill(name)
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click()
    await expect(page).toHaveURL(/\/workspace\/[^/]+\/workflows/)
  } finally {
    // Every later check reads the seeded organization's workspaces, and a rerun would list two.
    await removeWorkspacesNamed(organizationId(), name)
  }
})

test('a chat renames and archives through the real API', async ({ page }) => {
  await openAsAdmin(page)
  const created = await page.request.post('/api/mothership/chats', {
    data: { organizationId: organizationId() },
  })
  expect(created.ok()).toBe(true)
  const { id } = (await created.json()) as { id: string }
  const title = `Live chat ${Date.now()}`
  try {
    await page.reload()
    const chats = page.getByRole('region', { name: 'Chats', exact: true })
    const row = chats.locator(`a[href$="/chat/${id}"]`)
    await row.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Rename' }).click()
    await page.getByRole('textbox', { name: 'Chat name' }).fill(title)
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(chats.getByRole('link', { name: title })).toBeVisible()

    await page.reload()
    await expect(chats.getByRole('link', { name: title })).toBeVisible()

    await chats.getByRole('link', { name: title }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Archive' }).click()
    await page
      .getByRole('dialog', { name: `Archive ${title}` })
      .getByRole('button', { name: 'Archive', exact: true })
      .click()
    await expect(chats.getByRole('link', { name: title })).toHaveCount(0)

    await page.reload()
    await expect(page.getByRole('button', { name: 'Organization menu' })).toBeVisible()
    await expect(chats.getByRole('link', { name: title })).toHaveCount(0)
  } finally {
    // Archiving soft-deletes it into Recently deleted, which other checks read.
    await withLiveDatabase((sql) => sql`delete from copilot_chats where id = ${id}`)
  }
})

test('sign out ends the session and the zone returns to login', async ({ page }) => {
  // A session of its own: signing out ends only it.
  await signIn(page, adminEmail(), liveRoute(''))
  // The bare organization URL redirects in the browser, which would close a menu opened first.
  await expect(page).toHaveURL(liveRoutePattern('', '/'))
  const footer = page.getByRole('complementary', { name: 'Platform sidebar' }).locator('footer')
  await footer.getByRole('button').first().click()
  await page
    .getByRole('dialog', { name: 'Account menu' })
    .getByRole('button', { name: 'Sign out' })
    .click()
  await expect(page).toHaveURL(/\/login/)
  await page.goto(liveRoute(''))
  await expect(page).toHaveURL(liveLoginPattern(''))
})
