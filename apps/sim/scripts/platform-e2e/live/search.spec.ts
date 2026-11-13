import { expect } from '@playwright/test'
import { adminEmail, signInAsAdmin } from '@/scripts/platform-e2e/live/session'
import { databaseNow, removeChatsStartedSince } from '@/scripts/platform-e2e/live/support/chats'
import { liveRoute, liveRoutePattern } from '@/scripts/platform-e2e/routes'
import { test } from '@/scripts/platform-e2e/test'

test('A query lands in the URL, searches under the viewer, and a filter narrows it', async ({
  page,
}) => {
  await signInAsAdmin(page, liveRoute('/search'))

  const searched = page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().includes('/api/knowledge/search')
  )
  const field = page.getByRole('textbox', { name: 'Search' })
  await field.fill('onboarding')
  await field.press('Enter')
  await expect(page).toHaveURL(/q=onboarding/)
  expect((await searched).postDataJSON().query).toBe('onboarding')

  const filters = page.getByRole('group', { name: 'Search filters' })
  await expect(filters).toBeVisible()
  await filters.getByRole('button', { name: /^Filter by date:/ }).click()
  await page.getByRole('menuitemradio', { name: 'Past week' }).click()
  await expect(page).toHaveURL(/updated=7d/)

  await page.reload()
  await expect(field).toHaveValue('onboarding')
})

test('Home’s Search segment opens Search with the query', async ({ page }) => {
  await signInAsAdmin(page, liveRoute('/home'))
  await page.getByRole('radio', { name: 'Search', exact: true }).click()
  await page.getByRole('textbox', { name: /Search your company/ }).fill('renewal')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page).toHaveURL(liveRoutePattern('/search', '\\?.*q=renewal'))
})

test('Home’s Research segment hands the message to a new Assistant chat', async ({ page }) => {
  await signInAsAdmin(page, liveRoute('/home'))
  await page.getByRole('radio', { name: 'Research', exact: true }).click()
  await page.getByRole('textbox', { name: /Ask about your company/ }).fill('renewal terms')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page).toHaveURL(liveRoutePattern('/search', '(?:\\?.*mode=assistant|/chat/)'))
  await expect(page.getByText('renewal terms', { exact: true }).first()).toBeVisible()
})

test('Summarize on a result switches to Assistant and asks about that document', async ({
  page,
}) => {
  await page.route('**/api/knowledge/search', (route) =>
    route.fulfill({
      json: {
        success: true,
        data: {
          query: 'renewal',
          retrieval: { status: 'complete', timedOutLegs: [] },
          results: [
            {
              documentId: 'doc-renewal',
              knowledgeBaseId: 'kb-1',
              knowledgeBaseName: 'Drive',
              documentName: 'Renewal plan',
              sourceUrl: 'https://example.com/renewal',
              connectorType: null,
              sourceModifiedAt: null,
              author: null,
              content: 'The renewal plan',
              chunkIndex: 0,
              similarity: 1,
            },
          ],
        },
      },
    })
  )
  const startedAt = await databaseNow()
  try {
    await signInAsAdmin(page, liveRoute('/search?mode=search&q=renewal'))
    await page.getByRole('button', { name: 'Actions for Renewal plan' }).click()
    const posted = page.waitForRequest(
      (request) => request.method() === 'POST' && request.url().includes('/api/mothership/chat')
    )
    await page.getByRole('menuitem', { name: 'Summarize' }).click()
    await expect(page).toHaveURL(/mode=assistant/)
    const body = (await posted).postDataJSON()
    expect(body.message).toBe('Summarize "Renewal plan"')
    expect(body.assistantSearch.documentIds).toEqual(['doc-renewal'])
    await expect(page.getByRole('radio', { name: 'Assistant' })).toBeChecked()
  } finally {
    // The turn starts an Assistant chat, which would list above the seeded ones in every later check.
    await removeChatsStartedSince(adminEmail(), startedAt)
  }
})
