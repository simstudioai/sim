import assert from 'node:assert/strict'
import type { Locator, Page, Request } from '@playwright/test'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { expect } from '@/scripts/org-redesign-e2e/harness'
import { waitUntilHydrated } from '@/scripts/platform-e2e/test'

declare global {
  interface Window {
    railWidths?: string[]
    sameDocumentMark?: boolean
  }
}

export const menuEntry = (page: Page, name: string | RegExp) =>
  page.getByRole('menuitem', { name, exact: typeof name === 'string' })

/** The one product sidebar every organization and workspace page shares. */
export const sidebar = (page: Page) => page.getByRole('complementary', { name: 'Platform sidebar' })
export const mainNav = (page: Page) => page.getByRole('navigation', { name: 'Main navigation' })
/**
 * The shared message composer on Home and in a chat. Its accessible name is its placeholder, which
 * changes with the mode and the turn, so it is found by the composer it sits in.
 */
export const composer = (page: Page) =>
  page.getByRole('main').locator('[data-elevation="composer"]').getByRole('textbox').first()
export const dialog = (page: Page, name: string | RegExp) => page.getByRole('dialog', { name })
export const orgChip = (page: Page) => page.getByRole('button', { name: 'Organization menu' })
export const orgCard = (page: Page) => dialog(page, 'Organization menu')
/** Opens a menu with one click once the page has hydrated: server-rendered markup has no handler. */
export async function openMenu(trigger: Locator, menu: Locator) {
  await hydrated(trigger.page())
  await trigger.click()
  await expect(menu).toBeVisible()
  return menu
}
export const openOrgCard = (page: Page) => openMenu(orgChip(page), orgCard(page))
/** Outside the sidebar, which has a section with the same name as Home's Workspaces. */
export const homeRegion = (page: Page, name: string) =>
  page.getByRole('main').getByRole('region', { name, exact: true })

/**
 * The destination rows, in order. The Workspaces and Chats sections share the Main navigation
 * landmark, each in its own region, so their rows are not destinations.
 */
export async function navLabels(page: Page) {
  const links = mainNav(page).getByRole('link')
  await expect(links.first()).toBeVisible()
  return links.evaluateAll((anchors) =>
    anchors
      .filter(
        (anchor): anchor is HTMLElement =>
          anchor instanceof HTMLElement && !anchor.closest('nav section')
      )
      .map((anchor) => anchor.innerText)
  )
}

export async function expectPageNotFound(page: Page) {
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible()
}

/** A rail row's link, named once: a workspace's avatar adds nothing to its name. */
export const railLink = (page: Page, label: string) =>
  sidebar(page).getByRole('link', { name: label, exact: true })

/** The footer's account control, named by the person it belongs to. */
export const accountChip = (page: Page, name: string) =>
  sidebar(page).locator('footer').getByRole('button', { name, exact: true })

/**
 * The frame around a rail row: it holds the link and, beside it, the options button and the state
 * glyph (Pinned, Unread) that sits in the button's place while neither pointer nor focus is on the row.
 */
export const railRow = (page: Page, label: string) =>
  sidebar(page)
    .locator('span')
    .filter({ has: page.getByRole('link', { name: label, exact: true }) })
    .filter({ has: page.getByRole('button', { name: `Actions for ${label}`, exact: true }) })

/**
 * Takes the pointer and focus off the rail. A row hides its state glyph under its options while
 * either is on it, and choosing a menu entry returns focus to the row's options button.
 */
export async function leaveRow(page: Page) {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  })
  await parkMouse(page)
}

/** A collapsible sidebar section: a region named for it, holding its disclosure. */
export const railRegion = (page: Page, name: string) =>
  sidebar(page).getByRole('region', { name, exact: true })
/** The section's header, which collapses and reopens it. */
export const railSection = (page: Page, name: string) =>
  railRegion(page, name).getByRole('button', { name, exact: true })

/** A chat's rail link, scrolled into view: the section lists every chat in one scrolling region. */
export async function revealRailChat(page: Page, title: string) {
  const link = railRegion(page, 'Chats').getByRole('link', { name: title, exact: true })
  await link.scrollIntoViewIfNeeded()
  await expect(link).toBeVisible()
  return link
}

/** Opens a chat row's options menu, scrolling the chat into view first. */
export async function openRailChatMenu(page: Page, title: string) {
  await revealRailChat(page, title)
  return openRowMenu(page, title)
}

/** Opens a section row's options menu: the button appears on hover, and answers once hydrated. */
export async function openRowMenu(page: Page, label: string) {
  const link = railLink(page, label)
  await hydrated(page)
  await link.hover()
  await sidebar(page)
    .getByRole('button', { name: `Actions for ${label}`, exact: true })
    .click()
  return page.getByRole('menu', { name: `Actions for ${label}` })
}

/**
 * Resolves once the route's prefetch has landed: a response arrived and none is outstanding. The
 * router can only show a loading boundary a prefetch already delivered, and it fetches a route in
 * several requests whose order and timing are its own.
 */
export function routePrefetched(page: Page, isPayload: (address: URL) => boolean) {
  let outstanding = 0
  let landed = 0
  const matches = (request: Request) =>
    isPayload(new URL(request.url())) && request.headers()['next-router-prefetch'] !== undefined
  page.on('request', (request) => {
    if (matches(request)) outstanding += 1
  })
  const finish = (request: Request) => {
    if (!matches(request)) return
    outstanding -= 1
    landed += 1
  }
  page.on('requestfinished', finish)
  page.on('requestfailed', finish)
  return () => expect.poll(() => landed > 0 && outstanding === 0).toBe(true)
}

/**
 * Holds the page's next chat send at the network, so a check can read the address it was sent from
 * before the reply moves the page on to the new chat's own. `release` lets it, and every later send,
 * through.
 */
export async function holdChatSend(page: Page) {
  const held = createDeferred<void>()
  const isSend = (request: Request) =>
    request.method() === 'POST' && new URL(request.url()).pathname === '/api/mothership/chat'
  const sent = page.waitForRequest(isSend, { timeout: 30_000 })
  // A check that fails before it reads the send must not leave its rejection unhandled.
  sent.catch(() => {})
  await page.route('**/api/mothership/chat', async (route) => {
    if (isSend(route.request())) await held.promise
    await route.continue()
  })
  return { sent, release: () => held.resolve() }
}

export async function clipboard(page: Page) {
  return page.evaluate(() => navigator.clipboard.readText())
}

/**
 * Lets everything the last input scheduled run, so a request it caused has left by the time this
 * returns. How a check proves something did not happen, without guessing at a delay.
 */
export async function pageTurn(page: Page) {
  await page.evaluate(
    () => new Promise((settled) => requestAnimationFrame(() => setTimeout(settled)))
  )
}

/**
 * Waits until React has hydrated the whole document, then lets the effects that commit scheduled
 * run, so a press or click reaches the listener they attach.
 */
export async function hydrated(page: Page) {
  await waitUntilHydrated(page)
  await pageTurn(page)
}

/**
 * Runs a real navigation and returns a test that it stayed in the document: a full load drops the
 * mark, and these checks are about what a client navigation carries over.
 */
export async function navigateWithinDocument(page: Page, navigate: () => Promise<unknown>) {
  await page.evaluate(() => {
    window.sameDocumentMark = true
  })
  await navigate()
  return () => page.evaluate(() => window.sameDocumentMark)
}

/**
 * Rests the pointer on the page's far corner and lets any hover transition it ended finish, so two
 * captures of computed styles compare the same pointer state.
 */
export async function parkMouse(page: Page) {
  const size = page.viewportSize()
  assert(size, 'The page has a viewport')
  await page.mouse.move(size.width - 1, size.height - 1)
  await pageTurn(page)
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation instanceof CSSTransition)
        .map((animation) => animation.finished.catch(() => {}))
    )
  )
}

export async function assertNoHorizontalOverflow(page: Page, label: string) {
  const { scrollWidth, width } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    width: innerWidth,
  }))
  assert(scrollWidth <= width + 1, `${label} overflows: ${scrollWidth}px in ${width}px`)
}
