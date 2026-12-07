import assert from 'node:assert/strict'
import type { Page, Request } from '@playwright/test'
import { createDeferred } from '@sim/testing/helpers/deferred'
import {
  MEMBER,
  MEMBER_ADMIN_WORKSPACE,
  MEMBER_CHATS,
  MEMBER_WRITE_WORKSPACE,
  NAMED_LINKS,
  ORGANIZATION_ID,
} from '@/scripts/org-redesign-e2e/fixture'
import {
  captureRequests,
  check,
  expect,
  onHome,
  org,
  refused,
  section,
  sql,
  withRestore,
} from '@/scripts/org-redesign-e2e/harness'
import {
  clipboard,
  holdChatSend,
  openMenu,
  pageTurn,
  sidebar,
} from '@/scripts/org-redesign-e2e/locators'
import { searchResult, stubSearch } from '@/scripts/org-redesign-e2e/stubs'

/** Command K, where Sim Search lives: a dialog named Search around one field. */
const palette = (page: Page) => page.getByRole('dialog', { name: 'Search', exact: true })
const searchField = (page: Page) =>
  palette(page).getByRole('combobox', { name: 'Search the platform', exact: true })
const paletteFooter = (page: Page) => palette(page).getByRole('contentinfo')
const paletteOption = (page: Page, label: string) =>
  palette(page).getByRole('option').filter({ hasText: label })
const results = (page: Page) => palette(page).getByRole('group', { name: 'Results', exact: true })
/** A link the search found, titled by its document; its buttons sit at the row's end. */
const resultRow = (page: Page, title: string) =>
  results(page).getByRole('option').filter({ hasText: title })
const rowAction = (page: Page, title: string, action: 'Copy link' | 'Summarize') =>
  resultRow(page, title).getByRole('button', { name: action, exact: true })

/** Text no page, workspace or chat of the member's is named for, so Enter searches it. */
const QUERY = 'parts recall'
const isSearch = (request: Request) =>
  request.method() === 'POST' && new URL(request.url()).pathname === '/api/knowledge/search'
const isChatTurn = (request: Request) =>
  request.method() === 'POST' && new URL(request.url()).pathname === '/api/mothership/chat'

const openPalette = (page: Page) =>
  openMenu(sidebar(page).getByRole('button', { name: 'Search', exact: true }), palette(page))

/** Opens Command K and searches the query: Enter on text nothing matches. */
async function runSearch(page: Page) {
  await openPalette(page)
  await searchField(page).fill(QUERY)
  await searchField(page).press('Enter')
}

async function memberHistory() {
  const [row] =
    await sql`select sources, queries from organization_search_history where user_id = ${MEMBER.userId} and organization_id = ${ORGANIZATION_ID}`
  return row
}
const recordedQueries = async (): Promise<string[]> =>
  ((await memberHistory())?.queries ?? []).map((entry: { query: string }) => entry.query)
const recordedSources = async (): Promise<string[]> =>
  ((await memberHistory())?.sources ?? []).map((entry: { url: string }) => entry.url)

/** Runs a check that searches as the member, then puts back the history the seed gave them. */
async function restoringMemberHistory(run: () => Promise<void>) {
  const before = await memberHistory()
  await withRestore(
    () =>
      sql`update organization_search_history set sources = ${sql.json(before?.sources ?? [])}, queries = ${sql.json(before?.queries ?? [])} where user_id = ${MEMBER.userId} and organization_id = ${ORGANIZATION_ID}`,
    run
  )
}

/**
 * Sim Search is Command K: typing filters the platform's pages, workspaces and chats, Enter on text
 * that matches none of them or Tab on any text searches, and its links list with Copy link and
 * Summarize. The Search
 * page, its filters, history list and view switch are gone, and so are their checks.
 */
export async function commandMenuChecks() {
  section('3 Search: Command K')
  await check(
    'the Search button and Mod+K open it, and typing filters pages, workspaces and chats without searching',
    async () => {
      await onHome(MEMBER, async ({ page }) => {
        const searches = captureRequests(page, isSearch)
        await openPalette(page)
        await page.keyboard.press('ControlOrMeta+k')
        await expect(palette(page)).toHaveCount(0)
        await page.keyboard.press('ControlOrMeta+k')
        await expect(searchField(page)).toBeVisible()
        await searchField(page).fill(MEMBER_ADMIN_WORKSPACE.name)
        await expect(paletteOption(page, MEMBER_ADMIN_WORKSPACE.name)).toBeVisible()
        await expect(paletteOption(page, MEMBER_WRITE_WORKSPACE.name)).toHaveCount(0)
        await expect(paletteFooter(page)).toContainText('Select')
        const { id, title } = MEMBER_CHATS.assistant
        await searchField(page).fill(title)
        await expect(paletteOption(page, title)).toHaveCount(1)
        await pageTurn(page)
        assert.deepEqual(searches, [], 'Typing sent a search')
        // An Assistant chat opens at its chat address, as every chat does.
        await searchField(page).press('Enter')
        await expect(page).toHaveURL((address) => address.pathname === org.chat(id))
        await expect(palette(page)).toHaveCount(0)
        await expect(page.getByText(`Here is what I found about ${title}.`)).toBeVisible()
        assert.deepEqual(searches, [], 'Opening a chat sent a search')
      })
    }
  )
  await check(
    'Enter on text nothing matches searches the organization, lists its links, and records the query',
    () =>
      restoringMemberHistory(() =>
        onHome(MEMBER, async ({ page }) => {
          const answer = createDeferred<void>()
          const sent: Request[] = []
          await page.route('**/api/knowledge/search', async (route) => {
            sent.push(route.request())
            await answer.promise
            await route.fulfill({ json: searchResult(route.request().postDataJSON().query) })
          })
          await openPalette(page)
          await searchField(page).fill(QUERY)
          await expect(paletteFooter(page)).toContainText('↵ Search')
          await expect(paletteFooter(page)).not.toContainText('Select')
          await searchField(page).press('Enter')
          try {
            await expect(palette(page).getByText('Searching…', { exact: true })).toBeVisible()
          } finally {
            answer.resolve()
          }
          for (const title of ['Service bulletin', 'Recall playbook']) {
            await expect(rowAction(page, title, 'Copy link')).toBeVisible()
            await expect(rowAction(page, title, 'Summarize')).toBeVisible()
          }
          assert.equal(sent.length, 1, 'One Enter sends one search')
          const body = sent[0].postDataJSON()
          assert.equal(body.query, QUERY)
          assert.equal(body.organizationId, ORGANIZATION_ID)
          await expect.poll(recordedQueries).toContain(QUERY)
        })
      )
  )
  await check(
    'a result opens in a new tab by click, or by arrow keys and Enter, and joins the history',
    () =>
      restoringMemberHistory(() =>
        onHome(MEMBER, async ({ page, context }) => {
          await context.route(/^https:\/\/(wiki\.)?example\.com\//, (route) =>
            route.fulfill({ status: 200, contentType: 'text/html', body: 'stand-in' })
          )
          await stubSearch(page)
          await runSearch(page)
          const [bulletin] = await Promise.all([
            context.waitForEvent('page'),
            resultRow(page, 'Service bulletin').click(),
          ])
          await expect(bulletin).toHaveURL(NAMED_LINKS.handbook.url)
          await bulletin.close()
          await searchField(page).press('ArrowDown')
          const [playbook] = await Promise.all([
            context.waitForEvent('page'),
            searchField(page).press('Enter'),
          ])
          await expect(playbook).toHaveURL('https://wiki.example.com/recall')
          await playbook.close()
          await expect.poll(recordedSources).toContain(NAMED_LINKS.handbook.url)
          await expect.poll(recordedSources).toContain('https://wiki.example.com/recall')
        })
      )
  )
  await check(
    'Copy link copies a result’s address without opening it, and a refused copy says so',
    () =>
      restoringMemberHistory(() =>
        onHome(MEMBER, async ({ page, context }) => {
          await stubSearch(page)
          await runSearch(page)
          await rowAction(page, 'Recall playbook', 'Copy link').click()
          await expect.poll(() => clipboard(page)).toBe('https://wiki.example.com/recall')
          await pageTurn(page)
          assert.equal(context.pages().length, 1, 'Copy link opened the result')
          await page.evaluate(() => {
            navigator.clipboard.writeText = () => Promise.reject(new Error('Not allowed'))
          })
          await rowAction(page, 'Service bulletin', 'Copy link').click()
          await expect(page.getByText('Unable to copy link', { exact: true })).toBeVisible()
          await expect(resultRow(page, 'Service bulletin')).toBeVisible()
        })
      )
  )
  await check('Summarize starts a new Assistant chat that asks about that one document', () =>
    restoringMemberHistory(() =>
      onHome(MEMBER, async ({ page }) => {
        await stubSearch(page)
        await runSearch(page)
        const send = await holdChatSend(page)
        await rowAction(page, 'Service bulletin', 'Summarize').click()
        let body: Record<string, unknown>
        try {
          await expect(palette(page)).toHaveCount(0)
          await expect(page).toHaveURL(
            (address) =>
              address.pathname === org.newChat && address.searchParams.get('mode') === 'assistant'
          )
          body = (await send.sent).postDataJSON()
        } finally {
          send.release()
        }
        assert.equal(body.mode, 'assistant')
        assert.equal(body.organizationId, ORGANIZATION_ID)
        assert.equal(body.createNewChat, true)
        assert.equal(body.message, 'Summarize "Service bulletin"')
        assert.deepEqual(body.assistantSearch, { documentIds: ['bulletin-1'] })
        await expect(page).toHaveURL((address) => address.pathname.startsWith(`${org.newChat}/`), {
          timeout: 30_000,
        })
        await expect(page.getByText('Hello from the scripted agent.')).toBeVisible({
          timeout: 30_000,
        })
      })
    )
  )
  await check(
    'a search that fails says it couldn’t run, and Enter again runs it',
    () =>
      restoringMemberHistory(() =>
        onHome(MEMBER, async ({ page }) => {
          let failing = true
          await page.route('**/api/knowledge/search', (route) =>
            failing
              ? route.fulfill({ status: 503, json: { error: 'Unavailable' } })
              : route.fulfill({ json: searchResult(route.request().postDataJSON().query) })
          )
          await runSearch(page)
          const failure = palette(page).getByText('Search couldn’t run', { exact: true })
          await expect(failure).toBeVisible()
          failing = false
          await searchField(page).press('Enter')
          await expect(resultRow(page, 'Service bulletin')).toBeVisible()
          await expect(failure).toHaveCount(0)
        })
      ),
    // The search this check fails on purpose.
    { allow: [refused(503, 'POST', '/api/knowledge/search')] }
  )
  await check(
    'a search that finds nothing says so, and one with no connected apps says that instead',
    () =>
      restoringMemberHistory(() =>
        onHome(MEMBER, async ({ page }) => {
          const empty = palette(page).getByText('No matching results', { exact: true })
          const searching = palette(page).getByText('Searching…', { exact: true })
          await page.route('**/api/knowledge/search', (route) =>
            route.fulfill({
              json: {
                success: true,
                data: {
                  query: route.request().postDataJSON().query,
                  results: [],
                  retrieval: { status: 'complete', timedOutLegs: [] },
                },
              },
            })
          )
          // The same words show while typed text matches nothing, so each search is waited out.
          const search = (query: string) =>
            Promise.all([
              page.waitForResponse((response) => isSearch(response.request())),
              searchField(page)
                .fill(query)
                .then(() => searchField(page).press('Enter')),
            ])
          await openPalette(page)
          await search(QUERY)
          await expect(searching).toHaveCount(0)
          await expect(empty).toBeVisible()
          // The member is connected to nothing, which the live backend reports as no accounts.
          await page.unroute('**/api/knowledge/search')
          await search('renewal terms')
          await expect(palette(page).getByText('No connected apps to search')).toBeVisible()
          await expect(empty).toHaveCount(0)
        })
      )
  )
  await check(
    'Tab searches the typed text at once, even text an entry matches, and Tab again goes back',
    () =>
      restoringMemberHistory(() =>
        onHome(MEMBER, async ({ page }) => {
          const chats = captureRequests(page, isChatTurn)
          await stubSearch(page)
          const { title } = MEMBER_CHATS.assistant
          await openPalette(page)
          await searchField(page).fill(title)
          await expect(paletteOption(page, title)).toHaveCount(1)
          await expect(paletteFooter(page)).toContainText('tab Search')
          const [searched] = await Promise.all([
            page.waitForRequest(isSearch),
            searchField(page).press('Tab'),
          ])
          assert.equal(searched.postDataJSON().query, title)
          await expect(searchField(page)).toHaveValue(title)
          await expect(searchField(page)).toHaveAttribute(
            'placeholder',
            'Search your company’s knowledge…'
          )
          await expect(rowAction(page, 'Service bulletin', 'Copy link')).toBeVisible()
          await expect(paletteOption(page, title)).toHaveCount(0)
          await expect(paletteFooter(page)).toContainText('tab Go to')
          await expect.poll(recordedQueries).toContain(title)
          await searchField(page).press('Tab')
          await expect(paletteOption(page, title)).toHaveCount(1)
          await expect(searchField(page)).toHaveAttribute('placeholder', 'Search the platform…')
          assert.deepEqual(chats, [], 'Tab started a chat')
        })
      )
  )
}
