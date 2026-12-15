import { expect } from '@playwright/test'
import { fixtureUrl } from '@/scripts/platform-e2e/routes'
import { test } from '@/scripts/platform-e2e/test'

for (const theme of ['light', 'dark']) {
  test(`date captions dismiss their calendar without reopening in ${theme}`, async ({ page }) => {
    await page.goto(fixtureUrl(`/settings/mothership?state=stress&tab=licenses&theme=${theme}`))
    const expiration = page.getByRole('button', { name: /^Expiration/ })
    const calendar = page.getByRole('dialog', { name: 'Expiration', exact: true })
    await expiration.click()
    await expect(calendar).toBeVisible()
    await page.getByText('Expiration (optional)', { exact: true }).click()
    await expect(expiration).toHaveAttribute('aria-expanded', 'false')
    await expect(calendar).toHaveCount(0)
    await expiration.focus()
    await page.keyboard.press('Enter')
    await expect(calendar).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(expiration).toBeFocused()
    await expect(expiration).toHaveAttribute('aria-expanded', 'false')
  })
}

test('a searchable workspace picker preserves its selection when dismissed through its caption', async ({
  page,
}) => {
  await page.goto(fixtureUrl('/settings/mothership?state=stress&tab=byok'))
  const workspace = page.getByRole('combobox', { name: 'Target workspace', exact: true })
  await workspace.click()
  await page.getByRole('option', { name: 'Workspace', exact: true }).click()
  await expect(workspace).toHaveAccessibleDescription('Workspace')
  await workspace.click()
  await page.getByText('Target workspace', { exact: true }).click()
  await expect(workspace).toHaveAttribute('aria-expanded', 'false')
  await expect(workspace).toBeFocused()
  await expect(workspace).toContainText('Workspace')
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('combobox', { name: 'Search workspaces', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(workspace).toBeFocused()
  await page.getByRole('button', { name: 'View workspace BYOK keys', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Workspace' })).toContainText(
    'Anthropic · Workspace key'
  )
})
