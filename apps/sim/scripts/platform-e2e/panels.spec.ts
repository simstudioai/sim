import { expect } from '@playwright/test'
import { fixtureUrl } from '@/scripts/platform-e2e/routes'
import { test } from '@/scripts/platform-e2e/test'

test('a chat panel preserves its file, tabs and focus across resize, collapse and restore', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 })
  await page.goto(fixtureUrl('/chat/weekly-review?theme=light&state=full'))
  const open = page.getByRole('button', { name: 'Open chat panel' })
  const title = page.getByRole('heading', { level: 1, name: 'Review the renewal brief' })
  const titleBefore = await title.boundingBox()
  await open.focus()
  await page.keyboard.press('Enter')
  const titleAfter = await title.boundingBox()
  if (!titleBefore || !titleAfter) throw new Error('The title must remain visible in split view')
  expect(titleAfter.x).toBe(titleBefore.x)
  expect(titleAfter.y).toBe(titleBefore.y)
  const panel = page.getByRole('complementary', { name: 'Chat panel' })
  // Tabs are wrap buttons, the current one pressed, each closed from the × at its right (L535).
  const tabs = panel.getByRole('region', { name: 'Chat panel tabs' })
  const currentTab = tabs.getByRole('button', { pressed: true })
  await expect(currentTab).toBeFocused()
  await expect(currentTab).toHaveAccessibleName('Workspaces')
  await page.keyboard.press('Tab')
  await expect(panel.getByRole('button', { name: 'Remove Workspaces', exact: true })).toBeFocused()
  await panel.getByRole('button', { name: 'Renewal brief', exact: true }).click()
  await expect(panel.getByRole('heading', { name: 'Aster Labs renewal brief' })).toBeVisible()
  await panel.getByRole('button', { name: 'New panel tab' }).click()
  await expect(currentTab).toHaveAccessibleName('Workspaces')
  await tabs.getByRole('button', { name: 'Renewal brief', exact: true }).click()
  await panel.getByRole('button', { name: 'Expand panel' }).click()
  await expect(
    page.getByRole('heading', { level: 1, name: 'Review the renewal brief' })
  ).toBeHidden()
  await panel.getByRole('button', { name: 'Restore split panel' }).click()
  await expect(
    page.getByRole('heading', { level: 1, name: 'Review the renewal brief' })
  ).toBeVisible()
  await panel.getByRole('button', { name: 'New panel tab' }).click()
  const lastClose = panel.getByRole('button', { name: 'Remove Workspaces', exact: true }).last()
  await lastClose.focus()
  await page.keyboard.press('Enter')
  await expect(currentTab).toBeFocused()
  await tabs.getByRole('button', { name: 'Renewal brief', exact: true }).click()
  await page.setViewportSize({ width: 673, height: 823 })
  const opener = await page.getByRole('button', { name: 'Expand sidebar' }).boundingBox()
  const firstTab = await tabs.getByRole('button').first().boundingBox()
  if (!opener || !firstTab) throw new Error('Both mobile navigation controls must be visible')
  expect(firstTab.x).toBeGreaterThanOrEqual(opener.x + opener.width)
  await expect(
    page.getByRole('heading', { level: 1, name: 'Review the renewal brief' })
  ).toBeHidden()
  await expect(panel.getByRole('heading', { name: 'Aster Labs renewal brief' })).toBeVisible()
  await panel.getByRole('button', { name: 'Close chat panel' }).click()
  await expect(open).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(currentTab).toBeFocused()
  await expect(currentTab).toHaveAccessibleName('Renewal brief')
  // On the web a new tab offers a workspace's pages, the workspace picked on the left (L553–559):
  // picking another scopes every page to it.
  await panel.getByRole('button', { name: 'New panel tab' }).click()
  const workspaces = panel.getByRole('region', { name: 'Workspaces', exact: true })
  await workspaces.getByRole('button', { name: 'Workspace: Workspace', exact: true }).click()
  await page.getByRole('menuitemradio', { name: 'Finance', exact: true }).click()
  await workspaces.getByRole('link', { name: 'Logs', exact: true }).click()
  await expect(page).toHaveURL(/\/workspace\/finance\/logs\?.*state=full/)
})
