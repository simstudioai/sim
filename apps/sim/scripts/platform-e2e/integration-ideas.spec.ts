import { expect } from '@playwright/test'
import { fixtureUrl } from '@/scripts/platform-e2e/routes'
import { test } from '@/scripts/platform-e2e/test'

test('an integration idea prepares an editable Home draft without sending or losing existing text', async ({
  page,
}) => {
  await page.goto(fixtureUrl('/home?state=full&theme=light'))
  const composer = page.getByRole('textbox', {
    name: 'Ask about your business, or give Sim something to do…',
  })
  await composer.fill('Keep my existing notes.')
  await page.getByRole('link', { name: 'Connect', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search apps', exact: true }).fill('Fireflies')
  await page.getByRole('link', { name: /^Fireflies / }).click()
  // An app's ideas are its agent templates, and choosing one only drafts it on Home (L409, L479).
  const idea = page
    .getByRole('main')
    .getByRole('region', { name: 'Agent templates', exact: true })
    .getByRole('button', { name: /^Fireflies customer-quote miner / })
  await expect(idea).toBeVisible()
  const prompt =
    'Create a workflow that processes Fireflies transcripts for customer interview calls, extracts notable quotes and themes, and writes them to a marketing research table.'
  await idea.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/home\?/)
  await expect(composer).toHaveValue(`Keep my existing notes.\n\n${prompt}`)
  await expect(composer).toBeFocused()
  await composer.fill(`${await composer.inputValue()}\nAsk me before sending gifts.`)
  await expect(composer).toHaveValue(/Ask me before sending gifts\.$/)
  await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeEnabled()
})
