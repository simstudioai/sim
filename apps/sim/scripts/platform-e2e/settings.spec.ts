import { expect, type Locator } from '@playwright/test'
import { fixtureUrl } from '@/scripts/platform-e2e/routes'
import { test } from '@/scripts/platform-e2e/test'

test('Back to app holds an unsaved Settings draft and restores the full entry URL after discard', async ({
  page,
}) => {
  const entry = fixtureUrl('/connect?state=full&theme=dark&source=all')
  await page.goto(entry)
  await page.getByRole('button', { name: 'Emir Karabeg', exact: true }).click()
  await page
    .getByRole('navigation', { name: 'Settings', exact: true })
    .getByRole('link', { name: 'Sources', exact: true })
    .click()
  await page.getByRole('link', { name: 'Secrets', exact: true }).click()
  // The name field is read-only until focused, so no password manager fills it.
  const blank = page.getByRole('textbox', { name: 'New secret name', exact: true })
  await blank.click()
  await blank.fill('UNSAVED_KEY')
  const name = page.getByRole('textbox', { name: 'Name of UNSAVED_KEY', exact: true })
  const back = page.getByRole('button', { name: 'Back to app' })
  await back.click()
  const dialog = page.getByRole('dialog', { name: 'Unsaved changes' })
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(name).toHaveValue('UNSAVED_KEY')
  await back.click()
  await dialog.getByRole('button', { name: 'Discard', exact: true }).click()
  await expect(page).toHaveURL(entry)
})

test('preferences apply to the interface and survive settings navigation in this session', async ({
  page,
}) => {
  await page.goto(fixtureUrl('/settings?theme=unrecognized&state=full'))
  const theme = page.getByRole('combobox', { name: 'Theme', exact: true })
  await expect(theme).toHaveText('System')
  await theme.click()
  await page.getByRole('option', { name: 'Dark', exact: true }).click()
  await expect(page.locator('[data-platform-ui]')).toHaveAttribute('data-theme', 'dark')
  const canvasErrors = page.getByRole('switch', { name: 'Canvas error notifications' })
  await expect(canvasErrors).toBeChecked()
  await canvasErrors.focus()
  await page.keyboard.press('Space')
  await expect(canvasErrors).not.toBeChecked()
  const navigation = page.getByRole('navigation', { name: 'Settings', exact: true })
  await navigation.getByRole('link', { name: 'Members', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Members', level: 1 })).toBeVisible()
  await navigation.getByRole('link', { name: 'Preferences', exact: true }).click()
  await expect(canvasErrors).not.toBeChecked()
  await expect(page.locator('[data-platform-ui]')).toHaveAttribute('data-theme', 'dark')
})

/**
 * Rendering only: the fixture viewer's platform role decides it here. That a real non-administrator
 * is refused is proved live by "a member who is not a platform administrator gets not found from
 * the platform-admin sections" (`live/concealment.spec.ts`).
 */
test('the Admin link and page render only for a fixture platform administrator', async ({
  page,
}) => {
  await page.goto(fixtureUrl('/settings?state=full'))
  const nav = page.getByRole('navigation', { name: 'Settings', exact: true })
  await expect(nav.getByRole('link', { name: 'Admin', exact: true })).toHaveCount(0)
  await page.goto(fixtureUrl('/settings/admin?state=full'))
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible()
  await page.goto(fixtureUrl('/settings?state=stress'))
  await nav.getByRole('link', { name: 'Admin', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Admin', exact: true, level: 1 })).toBeVisible()
})

test('the small Settings drawer filters destinations, restores navigation and closes on selection', async ({
  page,
}) => {
  await page.setViewportSize({ width: 356, height: 740 })
  await page.goto(fixtureUrl('/settings?state=full'))
  await page.getByRole('button', { name: 'Expand sidebar' }).click()
  const drawer = page.getByRole('dialog', { name: 'Navigation drawer' })
  const field = drawer.getByRole('searchbox', { name: 'Search settings' })
  await field.fill('nonexistent')
  await expect(drawer.getByText('No matching settings')).toBeVisible()
  await expect(drawer.getByRole('link', { name: 'Preferences' })).toHaveCount(0)
  await drawer.getByRole('button', { name: 'Clear search' }).click()
  await expect(field).toBeFocused()
  await field.fill('members')
  await drawer.getByRole('link', { name: 'Members', exact: true }).click()
  await expect(drawer).toBeHidden()
  await expect(page.getByRole('heading', { name: 'Members', level: 1 })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(356)
})

test('cancelled profile edits reset and saved name and picture survive Settings navigation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 356, height: 740 })
  await page.goto(fixtureUrl('/settings?state=full'))
  await page.getByRole('button', { name: 'Emir Karabeg', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Edit display name' })
  await dialog.getByRole('textbox', { name: 'Display name' }).fill('Unsaved draft')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Emir Karabeg', exact: true }).click()
  await expect(dialog.getByRole('textbox', { name: 'Display name' })).toHaveValue('Emir Karabeg')
  const replacement = 'International operations and customer onboarding specialist'
  await dialog.getByRole('textbox', { name: 'Display name' }).fill(replacement)
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
  const button = page.getByRole('button', { name: replacement })
  await expect(button).toBeInViewport({ ratio: 1 })
  await expect(page.getByRole('img', { name: replacement })).toBeVisible()
  await page.getByLabel('Set your profile picture').setInputFiles({
    name: 'photo.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="17" height="13"/>'),
  })
  const picture = page.getByRole('region', { name: 'Profile' }).locator('img')
  await expect(picture).toHaveJSProperty('naturalWidth', 17)
  const open = page.getByRole('button', { name: 'Expand sidebar' })
  const drawer = page.getByRole('dialog', { name: 'Navigation drawer' })
  await open.click()
  await drawer.getByRole('link', { name: 'Members', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Members', level: 1 })).toBeVisible()
  await open.click()
  await drawer.getByRole('link', { name: 'Preferences', exact: true }).click()
  await expect(button).toBeInViewport({ ratio: 1 })
  await expect(picture).toHaveJSProperty('naturalWidth', 17)
  await open.click()
  await drawer.getByRole('button', { name: 'Back to app' }).click()
  await expect(page.getByRole('heading', { name: 'Good morning, International' })).toBeVisible()
  await open.click()
  // The profile row's photo is decorative beside the name it leads (L119).
  const profile = drawer.getByRole('button', { name: replacement })
  await expect(profile.locator('img')).toHaveJSProperty('naturalWidth', 17)
  await profile.click()
  await expect(button).toBeVisible()
  await page.reload()
  await expect(page.getByRole('button', { name: 'Emir Karabeg', exact: true })).toBeVisible()
  await expect(picture).toHaveCount(0)
})

test('form titles start at their content edge and Cancel is consistent across routes', async ({
  page,
}) => {
  function cancelPaint(dialog: Locator) {
    return dialog.getByRole('button', { name: 'Cancel', exact: true }).evaluate((button) => {
      const css = getComputedStyle(button)
      return [css.borderWidth, css.backgroundColor, css.borderRadius, css.paddingInline]
    })
  }
  async function expectTitleAtStart(dialog: Locator) {
    const offset = await dialog.getByRole('heading').evaluate((heading) => {
      const ink = new Range()
      ink.selectNodeContents(heading)
      return ink.getBoundingClientRect().left - heading.getBoundingClientRect().left
    })
    expect(Math.abs(offset)).toBeLessThan(1)
  }
  await page.goto(fixtureUrl('/chat/weekly-review?state=full'))
  await page.getByRole('button', { name: 'Rate response' }).first().click()
  await page.getByRole('menuitem', { name: 'Bad response' }).click()
  const feedback = page.getByRole('dialog', { name: 'Share feedback' })
  await expectTitleAtStart(feedback)
  const cancel = await cancelPaint(feedback)
  await page.goto(fixtureUrl('/settings?state=full'))
  await page.getByRole('button', { name: 'Emir Karabeg', exact: true }).last().click()
  const edit = page.getByRole('dialog', { name: 'Edit display name' })
  await expect(edit.getByRole('textbox', { name: 'Display name' })).toBeFocused()
  await expectTitleAtStart(edit)
  expect(await cancelPaint(edit)).toEqual(cancel)
  await edit.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(edit).toBeHidden()
})

