import { expect, type Locator, type Page, type Request } from '@playwright/test'
import type postgres from 'postgres'
import { adminEmail, organizationId, signInAsAdmin } from '@/scripts/platform-e2e/live/session'
import { databaseNow, removeChatsStartedSince } from '@/scripts/platform-e2e/live/support/chats'
import { withLiveDatabase } from '@/scripts/platform-e2e/live/support/database'
import { firstHopFrom } from '@/scripts/platform-e2e/live/support/navigation'
import { liveRoute, liveRoutePattern } from '@/scripts/platform-e2e/routes'
import { test } from '@/scripts/platform-e2e/test'

/**
 * Sim Search, which is Command K: typing filters the palette's pages, workspaces and chats, and
 * Enter on text none of them match, or Tab on any text, searches every source the viewer can reach. A search records its
 * query, and an opened link its source, in the viewer's history, which Home reads. Each check puts
 * the seeded administrator's search history and chats back as it found them.
 */

/** Text no seeded page, workspace or chat matches, so Enter searches it. */
const QUERY = 'zq renewal plan for the northwind account'

const SEEDED_ASSISTANT_CHAT = '22222222-2222-4222-8222-222222222222'

/**
 * One linked result. The seeded organization holds no source a search could return it from, so
 * the checks that act on a result serve it at the browser's network boundary.
 */
const RENEWAL_PLAN = {
  documentId: 'doc-renewal',
  title: 'Renewal plan',
  url: 'https://example.com/renewal',
}

const pathOf = (request: Request) => new URL(request.url()).pathname

const isSearch = (request: Request) =>
  request.method() === 'POST' && pathOf(request) === '/api/knowledge/search'

const isHistoryWrite = (request: Request, kind: 'query' | 'source') =>
  request.method() === 'POST' &&
  pathOf(request) === `/api/organizations/${organizationId()}/search/history` &&
  request.postDataJSON()?.kind === kind

const isChatTurn = (request: Request) =>
  request.method() === 'POST' && pathOf(request) === '/api/mothership/chat'

interface SearchHistoryRow {
  sources: postgres.JSONValue
  queries: postgres.JSONValue
}

let history: SearchHistoryRow | undefined
let startedAt: Date

test.beforeEach(async () => {
  startedAt = await databaseNow()
  const [row] = await withLiveDatabase(
    (sql) => sql<SearchHistoryRow[]>`select sources, queries from organization_search_history
      where organization_id = ${organizationId()}
        and user_id = (select id from "user" where email = ${adminEmail()})`
  )
  history = row
})

test.afterEach(async () => {
  await removeChatsStartedSince(adminEmail(), startedAt)
  await withLiveDatabase(async (sql) => {
    if (history) {
      await sql`update organization_search_history
        set sources = ${sql.json(history.sources)}, queries = ${sql.json(history.queries)}
        where organization_id = ${organizationId()}
          and user_id = (select id from "user" where email = ${adminEmail()})`
    } else {
      await sql`delete from organization_search_history
        where organization_id = ${organizationId()}
          and user_id = (select id from "user" where email = ${adminEmail()})`
    }
  })
})

async function serveRenewalPlan(page: Page) {
  await page.route('**/api/knowledge/search', (route) =>
    route.fulfill({
      json: {
        success: true,
        data: {
          query: QUERY,
          retrieval: { status: 'complete', timedOutLegs: [] },
          results: [
            {
              documentId: RENEWAL_PLAN.documentId,
              knowledgeBaseId: 'kb-1',
              knowledgeBaseName: 'Drive',
              documentName: RENEWAL_PLAN.title,
              sourceUrl: RENEWAL_PLAN.url,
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
}

async function openPalette(page: Page) {
  await page
    .getByRole('complementary', { name: 'Platform sidebar' })
    .getByRole('button', { name: 'Search', exact: true })
    .click()
  const palette = page.getByRole('dialog', { name: 'Search' })
  await expect(palette).toBeVisible()
  return palette
}

/**
 * Types {@link QUERY} and presses Enter, which searches it. Returns once the search has answered
 * and its query is recorded, so no history write lands after the check puts the history back.
 */
async function searchFor(page: Page, palette: Locator) {
  const field = palette.getByRole('combobox', { name: 'Search the platform' })
  await field.fill(QUERY)
  await expect(palette.getByRole('contentinfo')).toContainText('↵ Search')
  const [searched, recorded] = await Promise.all([
    page.waitForResponse((response) => isSearch(response.request())),
    page.waitForResponse((response) => isHistoryWrite(response.request(), 'query')),
    field.press('Enter'),
  ])
  expect(searched.ok(), 'the search was refused').toBe(true)
  expect(recorded.ok(), 'the query was not recorded').toBe(true)
  expect(recorded.request().postDataJSON()).toEqual({ kind: 'query', query: QUERY })
  await expect(palette.getByText('Searching…')).toHaveCount(0)
  return searched.request()
}

const renewalPlanRow = (palette: Locator) =>
  palette
    .getByRole('group', { name: 'Results' })
    .getByRole('option')
    .filter({ hasText: RENEWAL_PLAN.title })

test('Command K filters as the viewer types, and Enter on text nothing matches searches the organization', async ({
  page,
}) => {
  await signInAsAdmin(page, liveRoute('/home'))
  const searches: Request[] = []
  page.on('request', (request) => {
    if (isSearch(request)) searches.push(request)
  })
  const palette = await openPalette(page)
  await palette.getByRole('combobox', { name: 'Search the platform' }).fill('Vendor')
  await expect(palette.getByRole('option', { name: 'Vendor renewals', exact: true })).toBeVisible()
  const searched = await searchFor(page, palette)
  // Typing filtered the palette's own entries; only the Enter searched.
  expect(searches.map((request) => request.postDataJSON().query)).toEqual([QUERY])
  expect(searched.postDataJSON()).toMatchObject({ query: QUERY, organizationId: organizationId() })
  // The search ends in its links or in an empty state that says why, never in a failure.
  await expect(
    palette
      .getByRole('group', { name: 'Results' })
      .or(palette.getByText(/^(No matching results|No connected apps to search)$/))
  ).toBeVisible()
  await expect(palette.getByText('Search couldn’t run')).toHaveCount(0)
})

test('a result opens its link in a new tab and joins the viewer’s Recents on Home', async ({
  page,
  context,
}) => {
  await serveRenewalPlan(page)
  await context.route('https://example.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: 'Renewal plan stand-in' })
  )
  await signInAsAdmin(page, liveRoute('/home'))
  const palette = await openPalette(page)
  await searchFor(page, palette)
  const row = renewalPlanRow(palette)
  await expect(row.getByRole('button', { name: 'Copy link', exact: true })).toBeVisible()
  await expect(row.getByRole('button', { name: 'Summarize', exact: true })).toBeVisible()
  const [opened, recorded] = await Promise.all([
    context.waitForEvent('page'),
    page.waitForResponse((response) => isHistoryWrite(response.request(), 'source')),
    row.getByText(RENEWAL_PLAN.title, { exact: true }).click(),
  ])
  await expect(opened).toHaveURL(RENEWAL_PLAN.url)
  expect(recorded.ok(), 'the opened link was not recorded').toBe(true)
  expect(recorded.request().postDataJSON()).toMatchObject({
    kind: 'source',
    source: { url: RENEWAL_PLAN.url, title: RENEWAL_PLAN.title },
  })
  await page.goto(liveRoute('/home'))
  await expect(
    page
      .getByRole('region', { name: 'Recents', exact: true })
      .getByRole('link', { name: RENEWAL_PLAN.title })
  ).toBeVisible()
})

test('Summarize on a result starts a new Assistant chat that asks about that document', async ({
  page,
}) => {
  await serveRenewalPlan(page)
  await signInAsAdmin(page, liveRoute('/home'))
  const palette = await openPalette(page)
  await searchFor(page, palette)
  const [posted] = await Promise.all([
    page.waitForRequest(isChatTurn),
    renewalPlanRow(palette).getByRole('button', { name: 'Summarize', exact: true }).click(),
  ])
  await expect(palette).toBeHidden()
  expect(posted.postDataJSON()).toMatchObject({
    message: `Summarize "${RENEWAL_PLAN.title}"`,
    mode: 'assistant',
    assistantSearch: { documentIds: [RENEWAL_PLAN.documentId] },
  })
  await expect(page).toHaveURL(liveRoutePattern('/chat', '(?:\\?mode=assistant|/[\\w-]+)'))
  await expect(
    page.getByText(`Summarize "${RENEWAL_PLAN.title}"`, { exact: true }).first()
  ).toBeVisible()
})

test('Tab switches Command K to Sim Search and searches the typed text at once, never a chat', async ({
  page,
}) => {
  await serveRenewalPlan(page)
  await signInAsAdmin(page, liveRoute('/home'))
  const chats: Request[] = []
  page.on('request', (request) => {
    if (isChatTurn(request)) chats.push(request)
  })
  const palette = await openPalette(page)
  const field = palette.getByRole('combobox', { name: 'Search the platform' })
  // Text a palette entry matches, where Enter would open the entry: Tab searches it instead.
  await field.fill('Vendor')
  const vendorRenewals = palette.getByRole('option', { name: 'Vendor renewals', exact: true })
  await expect(vendorRenewals).toBeVisible()
  const [searched, recorded] = await Promise.all([
    page.waitForResponse((response) => isSearch(response.request())),
    page.waitForResponse((response) => isHistoryWrite(response.request(), 'query')),
    field.press('Tab'),
  ])
  expect(searched.request().postDataJSON()).toMatchObject({ query: 'Vendor' })
  expect(recorded.ok(), 'the query was not recorded').toBe(true)
  await expect(field).toHaveValue('Vendor')
  await expect(field).toHaveAttribute('placeholder', 'Search your company’s knowledge…')
  // Searching lists the links alone; the page entries the text matched are gone.
  await expect(renewalPlanRow(palette)).toBeVisible()
  await expect(vendorRenewals).toHaveCount(0)
  await expect(palette.getByRole('contentinfo')).toContainText('tab Go to')
  // Tab again goes back to the palette's own entries, filtered by the same text.
  await field.press('Tab')
  await expect(vendorRenewals).toBeVisible()
  expect(chats, 'Tab started a chat').toHaveLength(0)
})

test('a saved Search conversation link reaches its chat in one hop', async ({ page }) => {
  await signInAsAdmin(page, liveRoute('/home'))
  expect(await firstHopFrom(page, liveRoute(`/search/chat/${SEEDED_ASSISTANT_CHAT}`))).toBe(
    liveRoute(`/chat/${SEEDED_ASSISTANT_CHAT}`)
  )
  await expect(page.getByText('Here is what I found about Vendor renewals.')).toBeVisible()
})
