import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  type Browser,
  type BrowserContext,
  chromium,
  expect as browserExpect,
  type Locator,
  type Page,
  type Request,
  request as playwrightRequest,
} from '@playwright/test'
import { assertDisposableTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId, generateShortId } from '@sim/utils/id'
import { toRecord } from '@sim/utils/object'
import { truncate } from '@sim/utils/string'
import { makeSignature } from 'better-auth/crypto'
import postgres from 'postgres'
import { searchWorkspaceKnowledgeContract } from '@/lib/api/contracts/knowledge/search'
import { configureSecretSourceContract } from '@/lib/api/contracts/organization-secrets'
import {
  v2ApplyWorkflowOperationsContract,
  v2CreateWorkflowContract,
} from '@/lib/api/contracts/v2/workflows'
import { requestOnOwnConnection } from '@/scripts/e2e-api-request'

/**
 * A screenshot tour of every major surface, in light and dark, for visual review, and a smoke test
 * that each one renders: no error boundary, no 5xx response and no uncaught page error. It seeds one
 * organization with a workspace whose lists are not empty, signs in as its owner (also a workspace
 * admin and a platform admin, so Admin shows), and writes `<area>-<page>-<theme>-<width>.png` beside
 * the report. A page the deployment does not offer is recorded as skipped, with the reason.
 *
 * Every capture waits for the loaded page: the app shell mounted with no full-screen splash, no
 * loading line, skeleton or busy region left, the network quiet, fonts loaded and the DOM still.
 * A page that never gets there fails with what it was still showing, without failing the run.
 *
 *   VISUAL_TOUR_E2E_BASE_URL=http://127.0.0.1:3034 \
 *   VISUAL_TOUR_E2E_DATABASE_URL=postgres://…/sim_test \
 *   VISUAL_TOUR_E2E_AUTH_SECRET=… \
 *   VISUAL_TOUR_E2E_REPORT_PATH=/tmp/visual-tour-ui-report.json \
 *   bun --no-env-file scripts/test-visual-tour-e2e.ts
 *
 * VISUAL_TOUR_E2E_BUDGET_MS (default 8 minutes) bounds the tour; pages past it are skipped.
 *
 * VISUAL_TOUR_E2E_SUITE=stress runs the stress tour instead: the core pages at 320 to 2560 px, at
 * 200% zoom and in forced colors; seeded long lists and awkward names (an 80-character word, emoji,
 * Arabic and Hebrew, HTML-like text, an empty name), an empty organization, a huge answer and a
 * 40-turn chat; a read-only workspace member and a plain organization member; every dialog, a toast
 * stack, menus, a long searchable dropdown, a date picker, a tooltip, a failed and a slow list load,
 * and keyboard focus in the settings card frame. Captures are named with the variant after the width.
 */
const logger = createLogger('VisualTourE2E')
const expect = browserExpect.configure({ timeout: 30_000 })
const startedAt = new Date().toISOString()

function requiredEnvironment(name: string): string {
  const value = process.env[name]
  assert(value, `${name} must be explicitly provided`)
  return value
}

const baseUrl = new URL(requiredEnvironment('VISUAL_TOUR_E2E_BASE_URL'))
assert(['localhost', '127.0.0.1', '[::1]'].includes(baseUrl.hostname), 'Use a local app')
assert.equal(baseUrl.protocol, 'http:')
assert.equal(baseUrl.pathname, '/')
assert(!baseUrl.username && !baseUrl.password, 'The app URL must not contain credentials')
const databaseUrl = assertDisposableTestDatabaseUrl(
  requiredEnvironment('VISUAL_TOUR_E2E_DATABASE_URL')
)
const authSecret = requiredEnvironment('VISUAL_TOUR_E2E_AUTH_SECRET')
assert(authSecret.length >= 32, 'Use a local auth secret of at least 32 characters')
const reportPath = resolve(requiredEnvironment('VISUAL_TOUR_E2E_REPORT_PATH'))
const artifactDirectory = `${reportPath}.artifacts`
const budgetMs = Number(process.env.VISUAL_TOUR_E2E_BUDGET_MS ?? 8 * 60_000)
assert(Number.isFinite(budgetMs) && budgetMs > 0, 'VISUAL_TOUR_E2E_BUDGET_MS must be positive')
const deadline = Date.now() + budgetMs
const suite = process.env.VISUAL_TOUR_E2E_SUITE ?? 'pages'
assert(suite === 'pages' || suite === 'stress', 'VISUAL_TOUR_E2E_SUITE must be pages or stress')

const sql = postgres(databaseUrl.toString(), { max: 4 })
const ownerId = generateId()
const teammateIds = [generateId(), generateId()]
const organizationId = generateId()
const workspaceId = generateId()
const workflowIds = [generateId(), generateId(), generateId()]
const snapshotId = generateId()
const tableIds = [generateId(), generateId()]
const knowledgeBaseId = generateId()
const workspaceChatId = generateId()
const organizationAgentChatId = generateId()
const organizationAssistantChatId = generateId()
const sessionToken = generateShortId()
/** Keeps the organization slug and fixture emails unique per run, in the domain only. */
const organizationSlug = `northwind-${generateShortId(6, 'abcdefghijklmnopqrstuvwxyz0123456789')}`
const fixtureDomain = `${organizationSlug}.test`
const personalKey = `sk-sim-visual-tour-${generateId()}`
const workspaceKeyName = 'Production deploys'
const LONG_NAME =
  'Quarterly revenue reconciliation across every regional subsidiary and its intercompany ledgers, with a deliberately long name'
const ws = `/workspace/${workspaceId}`
const org = `/o/${organizationId}`

const LONG_ANSWER = [
  '## Launch readiness summary',
  '',
  'Here is where each workstream stands, with owners and the next step for each.',
  '',
  '### Engineering',
  '',
  '- **API**: load tests passed at 3x expected peak; the p99 stays under 180 ms.',
  '- **Web**: the new onboarding flow is behind a flag and rolls out to 10% on Monday.',
  '- **Mobile**: the release candidate is in review with both app stores.',
  '',
  '### Go to market',
  '',
  '1. Pricing page copy is final and approved by legal.',
  '2. The launch email is scheduled for Tuesday at 9:00 AM Pacific.',
  '3. Sales enablement sessions are booked for every region.',
  '',
  '| Workstream | Owner | Status | Next milestone |',
  '| --- | --- | --- | --- |',
  '| Engineering | Priya Raman | On track | Flag rollout to 10% |',
  '| Marketing | Jordan Lee | On track | Launch email |',
  '| Support | Sam Okafor | At risk | Help center articles |',
  '',
  '```ts',
  "export const rollout = { flag: 'new-onboarding', percent: 10, regions: ['us', 'eu'] }",
  '```',
  '',
  `A deliberately long reference to check wrapping: https://example.test/${'reference-'.repeat(20)}end`,
  '',
  '> Support is the one risk: three help center articles still need review before launch.',
  '',
  ...Array.from(
    { length: 8 },
    (_, index) =>
      `Paragraph ${index + 1}. The team reviewed the checklist again and confirmed the owners, dates and dependencies for every remaining item, so nothing is waiting on an unassigned decision.`
  ),
].join('\n')

/** One 80-character word, no spaces: it can only wrap by breaking. */
const ONE_WORD = 'Antidisestablishmentarianism'.repeat(3).slice(0, 80)
/** Names that stress wrapping, emoji, right-to-left text and escaping. */
const AWKWARD_NAMES = [
  ONE_WORD,
  '🚀 Launch crew 🎉🧪',
  'فريق العمليات والفوترة',
  'צוות התפעול והחיובים',
  '<b>x</b>',
]

const readerId = generateId()
const memberId = generateId()
const namelessId = generateId()
const emptyOwnerId = generateId()
const emptyOrganizationId = generateId()
const crowdIds = Array.from({ length: 120 }, () => generateId())
const stressWorkflowIds = Array.from({ length: 60 }, () => generateId())
const hugeChatId = generateId()
const longChatId = generateId()
const stressTokens = {
  reader: generateShortId(),
  member: generateShortId(),
  nameless: generateShortId(),
  emptyOwner: generateShortId(),
}
type StressPerson = keyof typeof stressTokens

/** About 4,000 characters of prose, a 300-row table and one 200-character line of code. */
const HUGE_ANSWER = [
  '## Account review',
  '',
  ...Array.from(
    { length: 16 },
    (_, index) =>
      `Finding ${index + 1}. Renewal risk concentrates in accounts whose usage fell for two months in a row, so each owner confirms the next step, the date and the decision maker before Friday's review.`
  ),
  '',
  '| # | Account | Region | ARR | Owner | Status |',
  '| --- | --- | --- | --- | --- | --- |',
  ...Array.from(
    { length: 300 },
    (_, index) =>
      `| ${index + 1} | ACCT-${String(index + 1).padStart(4, '0')} | ${['North America', 'Europe', 'Asia Pacific'][index % 3]} | $${(index + 1) * 1250} | ${['Priya Raman', 'Jordan Lee', 'Sam Okafor'][index % 3]} | ${index % 7 === 0 ? 'At risk' : 'On track'} |`
  ),
  '',
  '```ts',
  `export const accounts = [${Array.from({ length: 60 }, (_, index) => `'a${index}'`).join(', ')}]`.slice(
    0,
    200
  ),
  '```',
].join('\n')

type Theme = 'light' | 'dark'
type ShotStatus = 'captured' | 'skipped' | 'failed'

interface PageEvents {
  consoleErrors: string[]
  pageErrors: string[]
  serverErrors: string[]
  failedRequests: string[]
}

interface ShotResult extends PageEvents {
  name: string
  area: string
  page: string
  optional: boolean
  theme: Theme
  width: number
  /** The lane's variant beyond theme and width, such as `zoom200` or `forced-colors`. */
  variant?: string
  path: string
  finalPath?: string
  status: ShotStatus
  reason?: string
  /** A failure that means the page broke, rather than that the tour could not reach a state. */
  breakage?: boolean
  file?: string
  durationMs: number
}

interface Step {
  area: string
  page: string
  path: string
  /** A page the deployment may not offer: a 404 or a redirect away is a skip, not a failure. */
  optional?: boolean
  /** Signed out: the auth pages. */
  signedOut?: boolean
  /** The step expects the not-found page. */
  notFound?: boolean
  /** Why the CI deployment cannot offer this optional page, reported when it redirects away. */
  unavailableReason?: string
  /** Waits for the page's own content before the step acts or captures. */
  ready?: (page: Page) => Promise<void>
  /** Puts the page into the state under review. */
  act?: (page: Page) => Promise<void>
  /** Runs before navigation, to route the page's requests (a failing or a slow list load). */
  setup?: (page: Page) => Promise<unknown>
  /** The capture is of the loading state, so the step does not wait for it to finish. */
  loading?: boolean
  /** 5xx responses the step causes on purpose, by path. */
  expectedServerErrors?: RegExp
  /** Captures wherever the signed-in person lands, a redirect or the not-found page included. */
  landAnywhere?: boolean
}

/** One browser context: a theme, a viewport and the media it emulates, signed in or out. */
interface Lane {
  theme: Theme
  width: number
  cookie: string | null
  variant?: string
  height?: number
  deviceScaleFactor?: number
  /** Defaults to a width under 768. */
  mobile?: boolean
  forcedColors?: 'active' | 'none'
}

class SkipError extends Error {}
class BreakageError extends Error {}

const results: ShotResult[] = []
const seedingNotes: string[] = []
const discovered: { workspaceSettings: string[]; organizationSettings: string[] } = {
  workspaceSettings: [],
  organizationSettings: [],
}
let browser: Browser | undefined

/**
 * Routes that proxy a service CI does not run (the Mothership operations API), so their 5xx is the
 * missing service, not the page. The page must still render its own error state around it.
 */
const EXTERNAL_SERVICE_PATHS = ['/api/admin/mothership']

/** A client-side redirect landed mid-step; the step is retried once on the settled page. */
const NAVIGATION_RACE = /Execution context was destroyed/

/** Messages Next.js raises on purpose for redirects and not-found pages, not breakage. */
const HANDLED_PAGE_ERROR = /NEXT_REDIRECT|NEXT_HTTP_ERROR_FALLBACK|NEXT_NOT_FOUND|#419/
/** Console errors that mean the page broke, as opposed to a logged 4xx. */
const BREAKING_CONSOLE_ERROR =
  /hydration|did not match|ChunkLoadError|Loading chunk .* failed|Uncaught|Maximum update depth/i
const ERROR_BOUNDARY_TEXT = /^(Something went wrong|Failed to load settings|Application error.*)$/

function emptyEvents(): PageEvents {
  return { consoleErrors: [], pageErrors: [], serverErrors: [], failedRequests: [] }
}

/** The events of the step under way, its number, and the app requests still in flight. */
interface StepObserver {
  events: PageEvents
  step: number
  inflight: Set<Request>
}

/** Long-lived streams that never finish, so they never count against a quiet network. */
const STREAMING_RESOURCE_TYPES = new Set(['websocket', 'eventsource'])

/**
 * Collects each page's console errors, uncaught errors, 5xx responses and failed requests. A
 * response or failure counts only against the step its request started in, so a slow request
 * from the previous page cannot fail the next one.
 */
function observe(page: Page): StepObserver {
  const holder: StepObserver = { events: emptyEvents(), step: 0, inflight: new Set() }
  const requestSteps = new WeakMap<Request, number>()
  const startedThisStep = (request: Request) => requestSteps.get(request) === holder.step
  page.on('request', (request) => {
    requestSteps.set(request, holder.step)
    if (
      new URL(request.url()).origin === baseUrl.origin &&
      !STREAMING_RESOURCE_TYPES.has(request.resourceType())
    ) {
      holder.inflight.add(request)
    }
  })
  page.on('requestfinished', (request) => {
    holder.inflight.delete(request)
  })
  page.on('console', (message) => {
    if (message.type() === 'error' && holder.events.consoleErrors.length < 20) {
      holder.events.consoleErrors.push(truncate(message.text(), 500))
    }
  })
  page.on('pageerror', (error) => {
    if (holder.events.pageErrors.length < 20) {
      holder.events.pageErrors.push(truncate(`${error.name}: ${error.message}`, 500))
    }
  })
  page.on('response', (response) => {
    const url = new URL(response.url())
    if (
      url.origin === baseUrl.origin &&
      startedThisStep(response.request()) &&
      response.status() >= 500 &&
      !EXTERNAL_SERVICE_PATHS.some((path) => url.pathname.startsWith(path))
    ) {
      holder.events.serverErrors.push(`${response.status()} ${url.pathname}`)
    }
  })
  page.on('requestfailed', (failed) => {
    holder.inflight.delete(failed)
    const url = new URL(failed.url())
    const reason = failed.failure()?.errorText ?? ''
    if (
      url.origin === baseUrl.origin &&
      startedThisStep(failed) &&
      !reason.includes('ERR_ABORTED')
    ) {
      holder.events.failedRequests.push(`${reason} ${url.pathname}`)
    }
  })
  return holder
}

/** The full-screen "sim" splash (`ApplicationLoading`) shown while the app shell loads. */
const SPLASH = '[role="status"][aria-label="Loading Sim"]'
/** The sidebar every signed-in workspace and organization page mounts beside its content. */
const SIDEBAR = 'aside[aria-label="Workspace sidebar"], aside[aria-label="Organization sidebar"]'

/** The app shell mounted: content pane and sidebar present, and the splash gone. */
async function appShellReady(page: Page, mobile: boolean) {
  await expect(
    page.locator('.workspace-content-shell').filter({ visible: true }).first()
  ).toBeVisible({ timeout: 60_000 })
  if (!mobile) await expect(page.locator(SIDEBAR).first()).toBeAttached()
  await expect(page.locator(SPLASH)).toHaveCount(0, { timeout: 60_000 })
}

/**
 * Names what the page still shows as loading: the splash, a `[role="status"]` loading line (a
 * spinner or "Loading…" text), a skeleton or an `aria-busy` region, each only while visible.
 */
function busyIndicators(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const shown = (element: Element) => {
      const box = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      return box.width > 2 && box.height > 2 && style.visibility !== 'hidden'
    }
    const found: string[] = []
    for (const status of document.querySelectorAll('[role="status"]')) {
      if (!shown(status)) continue
      const label = status.getAttribute('aria-label') ?? ''
      const text = (status.textContent ?? '').trim()
      if (/^loading/i.test(label) || /^(loading|checking|searching)\b/i.test(text)) {
        found.push(`loading line "${label || text.slice(0, 60)}"`)
      } else if (status.querySelector('.animate-spin')) {
        found.push(`spinner "${text.slice(0, 60)}"`)
      }
    }
    for (const busy of document.querySelectorAll('[aria-busy="true"]')) {
      if (shown(busy)) found.push('aria-busy region')
    }
    const skeletons = [...document.querySelectorAll('.animate-pulse')].filter(shown).length
    if (skeletons) found.push(`${skeletons} skeleton(s)`)
    return found
  })
}

/** Waits until nothing reads as loading; returns what still does when `timeoutMs` runs out. */
async function waitForNoBusyIndicators(page: Page, timeoutMs: number): Promise<string[]> {
  const until = Date.now() + timeoutMs
  let busy = await busyIndicators(page)
  while (busy.length && Date.now() < until) {
    await sleep(200)
    busy = await busyIndicators(page)
  }
  return busy
}

/**
 * Waits until no app request has been in flight for `quietMs`, or `timeoutMs` passes: a page
 * holding a stream open still gets its capture, once everything else has answered.
 */
async function waitForQuietNetwork(holder: StepObserver, quietMs = 500, timeoutMs = 8_000) {
  const until = Date.now() + timeoutMs
  let quietSince = 0
  while (Date.now() < until) {
    if (holder.inflight.size > 0) quietSince = 0
    else if (!quietSince) quietSince = Date.now()
    else if (Date.now() - quietSince >= quietMs) return
    await sleep(50)
  }
}

/** Waits until the page's text and element count hold still for `stableMs`. */
async function waitForStableDom(page: Page, stableMs = 400, timeoutMs = 5_000) {
  const until = Date.now() + timeoutMs
  let last = ''
  let stableSince = Date.now()
  while (Date.now() < until) {
    const signature = await page.evaluate(
      () => `${document.body.innerText.length}:${document.getElementsByTagName('*').length}`
    )
    if (signature !== last) {
      last = signature
      stableSince = Date.now()
    } else if (Date.now() - stableSince >= stableMs) {
      return
    }
    await sleep(100)
  }
}

/**
 * Holds Home's typing placeholder ("Ask Sim to …") on a whole suggestion. The hook cycles it on
 * timers that ignore reduced motion, so this waits for a finished suggestion and pins it there.
 */
async function freezeAnimatedPlaceholders(page: Page) {
  await page.evaluate(async () => {
    const typing = [...document.querySelectorAll('textarea')].filter((area) =>
      area.placeholder.startsWith('Ask Sim to ')
    )
    for (const area of typing) {
      const until = performance.now() + 12_000
      while (!/(\.\.\.|…)$/.test(area.placeholder) && performance.now() < until) {
        await new Promise((done) => setTimeout(done, 50))
      }
      const frozen = area.placeholder
      Object.defineProperty(area, 'placeholder', {
        configurable: true,
        get: () => frozen,
        set: () => {},
      })
      const setAttribute = area.setAttribute.bind(area)
      area.setAttribute = (name: string, value: string) => {
        if (name !== 'placeholder') setAttribute(name, value)
      }
    }
  })
}

/** Fonts loaded and two frames painted, so the capture shows settled layout. */
async function paintSettled(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done()))
    )
  })
}

/** Lets streamed content, fonts and transitions finish. */
async function settle(page: Page, holder?: StepObserver) {
  if (holder) await waitForQuietNetwork(holder)
  else await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => {})
  await paintSettled(page)
}

/** Every first message of a seeded chat, user turn and the end of the answer, has rendered. */
async function chatReady(page: Page) {
  await expect(
    page.getByText('Where does the launch stand, and what is still at risk?').first()
  ).toBeAttached({ timeout: 60_000 })
  await expect(page.getByText(/Paragraph 8\./).first()).toBeAttached()
}

/** A page whose list must show `text`, as rendered text or a field's value, before capture. */
function shows(text: string) {
  return async (page: Page) => {
    await expect
      .poll(
        () =>
          page.evaluate(
            (wanted) =>
              document.body.innerText.includes(wanted) ||
              [...document.querySelectorAll('input, textarea')].some(
                (field) => (field as HTMLInputElement).value === wanted
              ),
            text
          ),
        { timeout: 60_000, message: `the page never showed "${text}"` }
      )
      .toBe(true)
  }
}

function sessionCookie(value: string) {
  return [
    {
      name: 'better-auth.session_token',
      value,
      domain: baseUrl.hostname,
      path: '/',
      expires: -1,
      httpOnly: true,
      secure: false,
      sameSite: 'Lax' as const,
    },
    {
      name: 'sidebar_collapsed',
      value: '0',
      domain: baseUrl.hostname,
      path: '/',
      expires: -1,
      httpOnly: false,
      secure: false,
      sameSite: 'Lax' as const,
    },
  ]
}

function isMobile(lane: Lane) {
  return lane.mobile ?? lane.width < 768
}

async function newContext(lane: Lane) {
  assert(browser, 'The browser must be launched first')
  const { theme, width, cookie } = lane
  const mobile = isMobile(lane)
  const context = await browser.newContext({
    baseURL: baseUrl.origin,
    viewport: { width, height: lane.height ?? (mobile ? 844 : 900) },
    deviceScaleFactor: lane.deviceScaleFactor,
    isMobile: mobile,
    hasTouch: mobile,
    colorScheme: theme,
    reducedMotion: 'reduce',
    forcedColors: lane.forcedColors,
    storageState: {
      cookies: cookie ? sessionCookie(cookie) : [],
      origins: [{ origin: baseUrl.origin, localStorage: [{ name: 'sim-theme', value: 'system' }] }],
    },
  })
  context.setDefaultTimeout(30_000)
  await routeSearch(context)
  return context
}

/**
 * Org Search reads connected apps the fixture cannot connect, so its results come from this
 * stand-in: a query with "Launch" finds two documents, any other finds none.
 */
async function routeSearch(context: BrowserContext) {
  await context.route('**/api/knowledge/search', async (route) => {
    const body = toRecord(route.request().postDataJSON())
    const query = String(body.query ?? '')
    const results = query.includes('Launch')
      ? [
          {
            documentId: 'launch-brief',
            documentName: 'Launch brief',
            connectorType: 'google_drive',
            knowledgeBaseName: 'Google Drive',
            sourceUrl: 'https://docs.example.test/launch',
            content: 'The launch checklist is complete. Final owner sign-off is due Friday.',
          },
          {
            documentId: 'launch-readiness',
            documentName: 'Launch readiness',
            connectorType: 'confluence',
            knowledgeBaseName: 'Confluence',
            sourceUrl: 'https://wiki.example.test/launch',
            content: 'Engineering validation is complete. The support handoff is in progress.',
          },
        ].map((sample) => ({
          ...sample,
          knowledgeBaseId: 'visual-tour-source',
          author: 'Priya Raman',
          sourceModifiedAt: '2026-11-28T18:30:00.000Z',
          chunkIndex: 0,
          similarity: 0.9,
        }))
      : []
    await route.fulfill({
      json: searchWorkspaceKnowledgeContract.response.schema.parse({
        success: true,
        data: { query, results, retrieval: { status: 'complete', timedOutLegs: [] } },
      }),
    })
  })
}

async function shoot(page: Page, holder: StepObserver, lane: Lane, step: Step) {
  const { theme, width, variant } = lane
  const name = `${step.area}-${step.page}-${theme}-${width}${variant ? `-${variant}` : ''}`
  const started = performance.now()
  holder.events = emptyEvents()
  holder.inflight.clear()
  holder.step += 1
  const result: ShotResult = {
    name,
    area: step.area,
    page: step.page,
    optional: Boolean(step.optional),
    theme,
    width,
    variant,
    path: step.path,
    status: 'captured',
    durationMs: 0,
    ...holder.events,
  }
  try {
    if (Date.now() > deadline) throw new SkipError('time budget reached')
    if (step.setup) await step.setup(page)
    const response = await page.goto(step.path, { waitUntil: 'domcontentloaded', timeout: 90_000 })
    const status = response?.status() ?? 0
    const finalPath = new URL(page.url()).pathname
    result.finalPath = finalPath
    if (!step.signedOut && finalPath.startsWith('/login')) {
      throw new BreakageError('The session was rejected: redirected to sign-in')
    }
    if (step.notFound) {
      await expect(page.getByText('Page not found', { exact: true }).first()).toBeVisible()
    } else if (step.landAnywhere) {
      if (status === 404) {
        await expect(page.getByText('Page not found', { exact: true }).first()).toBeVisible()
      }
    } else if (status === 404) {
      if (step.optional) throw new SkipError('not offered here: 404')
      throw new BreakageError(`${step.path} answered 404`)
    } else {
      assertOffered(step, finalPath)
    }
    const notFound = step.notFound || (step.landAnywhere && status === 404)
    if (!step.signedOut && !notFound) await appShellReady(page, isMobile(lane))
    if (step.ready) {
      await step.ready(page).catch((error: unknown) => {
        assertOffered(step, new URL(page.url()).pathname)
        throw error
      })
    }
    if (!step.loading) {
      const busy = await waitForNoBusyIndicators(page, 30_000)
      if (busy.length) throw new Error(`The page never finished loading: ${busy.join(', ')}`)
      await waitForQuietNetwork(holder)
    }
    await waitForStableDom(page)
    // A section the server turns away redirects on the client, after the first response.
    result.finalPath = new URL(page.url()).pathname
    if (!notFound && !step.landAnywhere) assertOffered(step, result.finalPath)
    if (step.act) await step.act(page)
    if (step.loading) await paintSettled(page)
    else await settle(page, holder)
    await freezeAnimatedPlaceholders(page)
    await paintSettled(page)
    if ((await page.getByText(ERROR_BOUNDARY_TEXT).count()) > 0) {
      throw new BreakageError('An error boundary rendered')
    }
    const { events } = holder
    const serverErrors = events.serverErrors.filter(
      (error) => !step.expectedServerErrors?.test(error)
    )
    if (serverErrors.length) {
      throw new BreakageError(`Server errors: ${serverErrors.join(', ')}`)
    }
    const breaking = [
      ...(notFound ? [] : events.pageErrors.filter((e) => !HANDLED_PAGE_ERROR.test(e))),
      ...events.consoleErrors.filter((e) => BREAKING_CONSOLE_ERROR.test(e)),
    ]
    if (breaking.length) throw new BreakageError(`Page errors: ${breaking.join(' | ')}`)
    const file = resolve(artifactDirectory, `${name}.png`)
    await page.screenshot({
      path: file,
      animations: 'disabled',
      caret: 'hide',
      style: 'nextjs-portal { display: none; }',
      timeout: 15_000,
    })
    result.file = file
    logger.info(`Captured ${name}`)
  } catch (error) {
    if (error instanceof SkipError) {
      result.status = 'skipped'
      result.reason = error.message
      logger.info(`Skipped ${name}`, { reason: error.message })
    } else {
      result.status = 'failed'
      result.breakage = error instanceof BreakageError
      result.reason = truncate(getErrorMessage(error), 2000)
      const file = resolve(artifactDirectory, `${name}-failure.png`)
      await page.screenshot({ path: file, timeout: 10_000 }).catch(() => {})
      result.file = file
      logger.error(`Failed ${name}`, { reason: result.reason })
    }
  } finally {
    if (step.setup) await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {})
    Object.assign(result, holder.events, {
      durationMs: Math.round(performance.now() - started),
    })
    results.push(result)
  }
}

/** An optional step that landed somewhere else is a skip, with the gate's reason when known. */
function assertOffered(step: Step, finalPath: string) {
  if (!step.optional || finalPath === new URL(step.path, baseUrl).pathname) return
  const reason = step.unavailableReason ? `; ${step.unavailableReason}` : ''
  throw new SkipError(`not offered here: redirected to ${finalPath}${reason}`)
}

async function runSteps(lane: Lane, steps: Step[]) {
  const context = await newContext(lane)
  try {
    const page = await context.newPage()
    const holder = observe(page)
    for (const step of steps) {
      await shoot(page, holder, lane, step)
      const last = results[results.length - 1]
      if (last?.status === 'failed' && !last.breakage && NAVIGATION_RACE.test(last.reason ?? '')) {
        results.pop()
        await shoot(page, holder, lane, step)
      }
    }
  } finally {
    await context.close()
  }
}

/**
 * Gives `target` keyboard focus, so its `:focus-visible` ring shows: focus it, step back with
 * Shift+Tab and forward again with Tab. Falls back to tabbing from the top of the page.
 */
async function tabTo(page: Page, target: Locator) {
  const focused = () => target.evaluate((element) => element === document.activeElement)
  await target.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  if (await focused()) return
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  })
  for (let presses = 0; presses < 60; presses++) {
    await page.keyboard.press('Tab')
    if (await focused()) return
  }
  throw new Error('Keyboard focus never reached the target')
}

async function openCreateApiKey(page: Page) {
  await page.getByRole('button', { name: 'Create API key', exact: true }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
}

/** Opens ⌘K, as the keyboard does everywhere, and waits for its first row to be highlighted. */
async function openCommandPalette(page: Page) {
  await page.keyboard.press('ControlOrMeta+k')
  const palette = page.getByRole('dialog', { name: 'Search' })
  await expect(palette.getByRole('combobox')).toBeFocused()
  await expect(palette.getByRole('option').first()).toHaveAttribute('aria-selected', 'true')
}

async function seedDatabase(): Promise<string> {
  const ownerEmail = `avery.chen@${fixtureDomain}`
  await sql.begin(async (tx) => {
    await tx`insert into "user" (id, name, email, normalized_email, email_verified, role, created_at, updated_at)
      values (${ownerId}, 'Avery Chen', ${ownerEmail}, ${ownerEmail}, true, 'admin', now(), now())`
    await tx`insert into user_stats (id, user_id) values (${generateId()}, ${ownerId})`
    await tx`insert into settings (id, user_id, theme, super_user_mode_enabled)
      values (${ownerId}, ${ownerId}, 'system', true)`
    await tx`insert into organization (id, name, slug, created_at)
      values (${organizationId}, 'Northwind Labs', ${organizationSlug}, now())`
    await tx`insert into member (id, user_id, organization_id, role)
      values (${generateId()}, ${ownerId}, ${organizationId}, 'owner')`
    for (const [index, id] of teammateIds.entries()) {
      const email = `${index === 0 ? 'jordan.lee' : 'maximiliana.theodora'}@${fixtureDomain}`
      const name = index === 0 ? 'Jordan Lee' : `Maximiliana Theodora ${LONG_NAME}`
      await tx`insert into "user" (id, name, email, normalized_email, email_verified, created_at, updated_at)
        values (${id}, ${name}, ${email}, ${email}, true, now(), now())`
      await tx`insert into member (id, user_id, organization_id, role)
        values (${generateId()}, ${id}, ${organizationId}, ${index === 0 ? 'admin' : 'member'})`
    }
    await tx`insert into project (id, name, owner_id, organization_id)
      values (${workspaceId}, 'Northwind operations', ${ownerId}, ${organizationId})`
    await tx`insert into workspace (id, project_id, name, owner_id, billed_account_user_id, organization_id)
      values (${workspaceId}, ${workspaceId}, 'Northwind operations', ${ownerId}, ${ownerId}, ${organizationId})`
    await tx`insert into permissions (id, user_id, entity_type, entity_id, permission_type)
      values (${generateId()}, ${ownerId}, 'workspace', ${workspaceId}, 'admin'),
             (${generateId()}, ${teammateIds[0]}, 'workspace', ${workspaceId}, 'write'),
             (${generateId()}, ${teammateIds[1]}, 'workspace', ${workspaceId}, 'read')`
    await tx`insert into session (id, token, user_id, expires_at, created_at, updated_at)
      values (${generateId()}, ${sessionToken}, ${ownerId}, now() + interval '1 day', now(), now())`
    await tx`insert into api_key (id, user_id, name, key, key_hash, type)
      values (${generateId()}, ${ownerId}, 'Visual tour fixture', ${personalKey}, ${sha256Hex(personalKey)}, 'personal')`
    for (const [index, name] of ['Customer onboarding', 'Weekly report', LONG_NAME].entries()) {
      await tx`insert into workflow (id, user_id, workspace_id, name, last_synced, created_at, updated_at)
        values (${workflowIds[index]}, ${ownerId}, ${workspaceId}, ${name}, now(), now(), now())`
    }
    await tx`insert into workflow_execution_snapshots (id, workflow_id, state_hash, state_data)
      values (${snapshotId}, ${workflowIds[0]}, ${snapshotId}, ${tx.json({ blocks: {}, edges: [], loops: {}, parallels: {}, variables: {} })})`
    for (const [index, [status, level, trigger]] of (
      [
        ['completed', 'info', 'manual'],
        ['failed', 'error', 'api'],
        ['completed', 'info', 'schedule'],
        ['completed', 'info', 'webhook'],
      ] as const
    ).entries()) {
      await tx`insert into workflow_execution_logs
        (id, workflow_id, workspace_id, execution_id, state_snapshot_id, level, status, trigger, started_at, ended_at, total_duration_ms, execution_data)
        values (${generateId()}, ${workflowIds[index % 2]}, ${workspaceId}, ${generateId()}, ${snapshotId}, ${level}, ${status}, ${trigger},
          now() - ${`${index + 1} hours`}::interval, now() - ${`${index + 1} hours`}::interval + interval '2 seconds', 2000,
          ${tx.json({ finalOutput: { result: 'Visual tour run' }, workflowInput: {}, traceSpans: [] })})`
    }
    for (const [index, name] of ['Customer accounts', LONG_NAME].entries()) {
      await tx`insert into user_table_definitions (id, workspace_id, name, schema, created_by)
        values (${tableIds[index]}, ${workspaceId}, ${name},
          ${tx.json({
            columns: [
              { id: 'col_company', name: 'Company', type: 'string' },
              { id: 'col_seats', name: 'Seats', type: 'number' },
            ],
          })}, ${ownerId})`
    }
    for (const [company, seats] of [
      ['Acme Corporation', 120],
      ['Globex', 45],
      ['Initech', 8],
    ] as const) {
      await tx`insert into user_table_rows (id, table_id, workspace_id, data, created_by)
        values (${generateId()}, ${tableIds[0]}, ${workspaceId}, ${tx.json({ col_company: company, col_seats: seats })}, ${ownerId})`
    }
    await tx`insert into knowledge_base (id, user_id, workspace_id, name, description)
      values (${knowledgeBaseId}, ${ownerId}, ${workspaceId}, 'Product handbook', 'Policies, pricing and onboarding guides')`
    await tx`insert into copilot_chats (id, user_id, workspace_id, type, title)
      values (${workspaceChatId}, ${ownerId}, ${workspaceId}, 'mothership', 'Launch readiness summary')`
    await tx`insert into copilot_chats (id, user_id, organization_id, type, title, config)
      values (${organizationAgentChatId}, ${ownerId}, ${organizationId}, 'mothership', 'Prepare launch checklist', ${tx.json({ conversationMode: 'agent' })}),
             (${organizationAssistantChatId}, ${ownerId}, ${organizationId}, 'mothership', 'Launch readiness', ${tx.json({ conversationMode: 'assistant' })})`
    for (const chatId of [workspaceChatId, organizationAgentChatId, organizationAssistantChatId]) {
      for (const [seq, role, content] of [
        [1, 'user', 'Where does the launch stand, and what is still at risk?'],
        [2, 'assistant', LONG_ANSWER],
      ] as const) {
        const messageId = generateId()
        await tx`insert into copilot_messages (id, chat_id, message_id, role, content, seq)
          values (${generateId()}, ${chatId}, ${messageId}, ${role},
            ${tx.json({ id: messageId, role, content, timestamp: new Date().toISOString() })}, ${seq})`
      }
    }
    if (suite === 'stress') await seedStress(tx)
  })
  return signedCookie(sessionToken)
}

async function signedCookie(token: string) {
  return encodeURIComponent(`${token}.${await makeSignature(token, authSecret)}`)
}

/**
 * The stress fixture: 250 logs over 60 more workflows, 150 tables and 120 more teammates, with
 * awkward names among each; a huge answer and a 40-turn chat; a read-only workspace member, a plain
 * organization member and a person with no name, each signed in; and an organization with nothing
 * in it but its owner.
 */
async function seedStress(tx: postgres.TransactionSql) {
  const now = new Date()
  const person = (id: string, name: string, email: string) => ({
    id,
    name,
    email,
    normalized_email: email,
    email_verified: true,
    created_at: now,
    updated_at: now,
  })
  const people = [
    ...crowdIds.map((id, index) =>
      person(
        id,
        AWKWARD_NAMES[index] ?? `Teammate ${String(index + 1).padStart(3, '0')}`,
        `crowd-${index + 1}@${fixtureDomain}`
      )
    ),
    person(readerId, 'Riley Reader', `riley.reader@${fixtureDomain}`),
    person(memberId, 'Morgan Member', `morgan.member@${fixtureDomain}`),
    person(namelessId, '', `nameless@${fixtureDomain}`),
    person(emptyOwnerId, 'Emery Empty', `emery@empty-${fixtureDomain}`),
  ]
  await tx`insert into "user" ${tx(people)}`
  await tx`insert into organization (id, name, slug, created_at)
    values (${emptyOrganizationId}, 'Empty Co', ${`empty-${organizationSlug}`}, now())`
  const members: [string, string, string][] = [
    ...crowdIds.map((id): [string, string, string] => [id, organizationId, 'member']),
    [readerId, organizationId, 'member'],
    [memberId, organizationId, 'member'],
    [namelessId, organizationId, 'member'],
    [emptyOwnerId, emptyOrganizationId, 'owner'],
  ]
  await tx`insert into member ${tx(
    members.map(([user_id, organization_id, role]) => ({
      id: generateId(),
      user_id,
      organization_id,
      role,
    }))
  )}`
  const grants: [string, string][] = [
    ...crowdIds.map((id, index): [string, string] => [id, index % 3 === 0 ? 'read' : 'write']),
    [readerId, 'read'],
    [memberId, 'write'],
    [namelessId, 'write'],
  ]
  await tx`insert into permissions ${tx(
    grants.map(([user_id, permission_type]) => ({
      id: generateId(),
      user_id,
      entity_type: 'workspace',
      entity_id: workspaceId,
      permission_type,
    }))
  )}`
  const sessionUsers: Record<StressPerson, string> = {
    reader: readerId,
    member: memberId,
    nameless: namelessId,
    emptyOwner: emptyOwnerId,
  }
  await tx`insert into session ${tx(
    (Object.keys(stressTokens) as StressPerson[]).map((who) => ({
      id: generateId(),
      token: stressTokens[who],
      user_id: sessionUsers[who],
      expires_at: new Date(now.getTime() + 86_400_000),
      created_at: now,
      updated_at: now,
    }))
  )}`

  await tx`insert into workflow ${tx(
    stressWorkflowIds.map((id, index) => ({
      id,
      user_id: ownerId,
      workspace_id: workspaceId,
      name: AWKWARD_NAMES[index] ?? `Pipeline ${String(index + 1).padStart(2, '0')}`,
      last_synced: now,
      created_at: now,
      updated_at: now,
    }))
  )}`
  const outcomes = [
    ['completed', 'info', 'manual'],
    ['failed', 'error', 'api'],
    ['completed', 'info', 'schedule'],
    ['running', 'info', 'webhook'],
    ['completed', 'info', 'chat'],
  ] as const
  await tx`insert into workflow_execution_logs ${tx(
    Array.from({ length: 250 }, (_, index) => {
      const [status, level, trigger] = outcomes[index % outcomes.length]
      const started = new Date(now.getTime() - (index + 5) * 17 * 60_000)
      const durationMs = status === 'running' ? null : (index % 9) * 1_300
      return {
        id: generateId(),
        workflow_id: stressWorkflowIds[index % stressWorkflowIds.length],
        workspace_id: workspaceId,
        execution_id: generateId(),
        state_snapshot_id: snapshotId,
        level,
        status,
        trigger,
        started_at: started,
        ended_at: durationMs === null ? null : new Date(started.getTime() + durationMs),
        total_duration_ms: durationMs,
        execution_data: tx.json({ finalOutput: {}, workflowInput: {}, traceSpans: [] }),
      }
    })
  )}`
  await tx`insert into user_table_definitions ${tx(
    Array.from({ length: 150 }, (_, index) => ({
      id: generateId(),
      workspace_id: workspaceId,
      name: AWKWARD_NAMES[index] ?? `Ledger ${String(index + 1).padStart(3, '0')}`,
      schema: tx.json({ columns: [{ id: 'col_name', name: 'Name', type: 'string' }] }),
      created_by: ownerId,
    }))
  )}`

  await tx`insert into copilot_chats (id, user_id, workspace_id, type, title)
    values (${hugeChatId}, ${ownerId}, ${workspaceId}, 'mothership', 'Account review'),
           (${longChatId}, ${ownerId}, ${workspaceId}, 'mothership', ${ONE_WORD})`
  const turns: [string, 'user' | 'assistant', string][] = [
    [hugeChatId, 'user', 'Review every account and flag the renewal risks.'],
    [hugeChatId, 'assistant', HUGE_ANSWER],
    ...Array.from({ length: 40 }, (_, index): [string, 'user' | 'assistant', string][] => [
      [longChatId, 'user', `Question ${index + 1}: what changed since the last update?`],
      [longChatId, 'assistant', `Answer ${index + 1}. Two owners confirmed their dates.`],
    ]).flat(),
  ]
  await tx`insert into copilot_messages ${tx(
    turns.map(([chat_id, role, content], index) => {
      const messageId = generateId()
      return {
        id: generateId(),
        chat_id,
        message_id: messageId,
        role,
        seq: chat_id === hugeChatId ? index + 1 : index - 1,
        content: tx.json({ id: messageId, role, content, timestamp: now.toISOString() }),
      }
    })
  )}`
}

/** Data the app stores encrypted or builds itself goes through its own routes. */
async function seedThroughApp(cookie: string): Promise<string | undefined> {
  const context = await newContext({ theme: 'light', width: 1440, cookie })
  const api = await playwrightRequest.newContext({
    baseURL: baseUrl.origin,
    extraHTTPHeaders: { 'x-api-key': personalKey, 'x-forwarded-for': '127.0.0.1' },
  })
  let editorWorkflowId: string | undefined
  try {
    const page = await context.newPage()
    const headers = { origin: baseUrl.origin }
    for (const [label, url, method, data] of [
      [
        'workspace secrets',
        `/api/workspaces/${workspaceId}/environment`,
        'PUT',
        { variables: { OPENAI_API_KEY: 'sk-visual-tour', SLACK_BOT_TOKEN: 'xoxb-visual-tour' } },
      ],
      [
        'personal secrets',
        '/api/environment',
        'POST',
        { variables: { GITHUB_TOKEN: 'ghp-visual-tour' } },
      ],
      [
        'workspace API key',
        `/api/workspaces/${workspaceId}/api-keys`,
        'POST',
        { name: workspaceKeyName, source: 'settings' },
      ],
      ['personal API key', '/api/users/me/api-keys', 'POST', { name: 'Local development' }],
      [
        'custom tools',
        '/api/tools/custom',
        'POST',
        {
          workspaceId,
          source: 'settings',
          tools: [
            ['Look up customer', 'lookupCustomer', 'Find a customer account by company name.'],
            ['Create invoice', 'createInvoice', 'Draft an invoice for a customer account.'],
          ].map(([title, name, description]) => ({
            title,
            schema: {
              type: 'function',
              function: {
                name,
                description,
                parameters: {
                  type: 'object',
                  properties: { company: { type: 'string', description: 'Company name' } },
                  required: ['company'],
                },
              },
            },
            code: 'return { company }',
          })),
        },
      ],
    ] as const) {
      try {
        const response = await requestOnOwnConnection(page.request, `${baseUrl.origin}${url}`, {
          method,
          data,
          headers,
        })
        if (!response.ok()) seedingNotes.push(`${label}: ${response.status()}`)
      } catch (error) {
        seedingNotes.push(`${label}: ${getErrorMessage(error)}`)
      }
    }
    try {
      const secretSourceUrl = `${baseUrl.origin}/api/organizations/${organizationId}/secret-source`
      const configured = await requestOnOwnConnection(page.request, secretSourceUrl, {
        method: 'PUT',
        data: { sourceId: null, mode: 'member' },
        headers,
      })
      assert(configured.ok(), `${configured.status()} ${await configured.text()}`)
      const { source } = configureSecretSourceContract.response.schema.parse(
        await configured.json()
      )
      const saved = await requestOnOwnConnection(page.request, `${secretSourceUrl}/secrets`, {
        method: 'PATCH',
        data: {
          sourceId: source.id,
          mode: 'member',
          upsert: { NOTION_TOKEN: 'secret-visual-tour', LINEAR_API_KEY: 'lin-visual-tour' },
          remove: [],
        },
        headers,
      })
      assert(saved.ok(), `${saved.status()} ${await saved.text()}`)
    } catch (error) {
      seedingNotes.push(`organization secrets: ${truncate(getErrorMessage(error), 500)}`)
    }
    try {
      const createResponse = await api.post('/api/v2/workflows', {
        data: { workspaceId, name: 'Support triage' },
        headers: { connection: 'close' },
      })
      assert.equal(createResponse.status(), 201, await createResponse.text())
      const created = v2CreateWorkflowContract.response.schema.parse(
        await createResponse.json()
      ).data
      const start = created.blocks[0]
      assert(start, 'The new workflow starts with a start block')
      const scoreId = generateId()
      const formatId = generateId()
      const operationsResponse = await api.post(`/api/v2/workflows/${created.id}/operations`, {
        data: {
          operations: [
            {
              operation_type: 'add',
              block_id: scoreId,
              params: { type: 'function', name: 'Score ticket', inputs: { code: 'return 40 + 2' } },
            },
            {
              operation_type: 'add',
              block_id: formatId,
              params: { type: 'function', name: 'Format reply', inputs: { code: 'return "ok"' } },
            },
            {
              operation_type: 'edit',
              block_id: start.id,
              params: { connections: { success: scoreId } },
            },
            {
              operation_type: 'edit',
              block_id: scoreId,
              params: { connections: { success: formatId } },
            },
          ],
          atomic: true,
        },
        headers: { connection: 'close' },
      })
      assert.equal(operationsResponse.status(), 200, await operationsResponse.text())
      v2ApplyWorkflowOperationsContract.response.schema.parse(await operationsResponse.json())
      editorWorkflowId = created.id
    } catch (error) {
      seedingNotes.push(`editor workflow: ${truncate(getErrorMessage(error), 500)}`)
    }

    // Every settings section the signed-in owner can open, as their sidebars link them.
    for (const [path, prefix, into] of suite === 'stress'
      ? []
      : ([
          [`${ws}/settings/general`, `${ws}/settings/`, discovered.workspaceSettings],
          [`${org}/settings`, `${org}/settings/`, discovered.organizationSettings],
        ] as const)) {
      try {
        await page.goto(path, { waitUntil: 'domcontentloaded', timeout: 90_000 })
        await appShellReady(page, false)
        await waitForNoBusyIndicators(page, 30_000)
        await settle(page)
        const hrefs = await page
          .locator(`a[href^="${prefix}"]`)
          .evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''))
        for (const href of hrefs) {
          const clean = href.split(/[?#]/)[0]
          if (clean && !into.includes(clean)) into.push(clean)
        }
      } catch (error) {
        seedingNotes.push(`discover ${path}: ${getErrorMessage(error)}`)
      }
    }
  } finally {
    await api.dispose()
    await context.close()
  }
  return editorWorkflowId
}

/** Settings sections from the catalog, so one the sidebar hides is still tried and reported. */
const WORKSPACE_SECTIONS = [
  'general',
  'desktop',
  'browser',
  'requests',
  'access-control',
  'audit-logs',
  'forks',
  'billing',
  'teammates',
  'organization',
  'usage',
  'secrets',
  'connected-accounts',
  'custom-tools',
  'mcp',
  'apikeys',
  'workflow-mcp-servers',
  'byok',
  'sandboxes',
  'inbox',
  'recently-deleted',
  'self-host',
  'sso',
  'security',
  'data-retention',
  'data-drains',
  'custom-blocks',
  'admin',
]

/**
 * Sections CI cannot offer, with the reason: http-e2e.sh turns on every other gated section.
 * Billing needs BILLING_ENABLED and Stripe, and with billing on every enterprise section would
 * need a paid plan instead of its flag; Desktop and Browser exist only in the desktop app.
 */
const UNAVAILABLE_SECTIONS: Record<string, string> = {
  billing: 'billing needs BILLING_ENABLED and Stripe, which CI does not run',
  desktop: 'only offered in the desktop app',
  browser: 'only offered in the desktop app',
}

/** What a settings page's list must show before its capture, by its path after `settings/`. */
const SETTINGS_CONTENT: Record<string, string> = {
  teammates: 'Jordan Lee',
  secrets: 'OPENAI_API_KEY',
  apikeys: workspaceKeyName,
  'custom-tools': 'Look up customer',
  members: 'Jordan Lee',
  [`members/${teammateIds[0]}`]: 'Jordan Lee',
  [`workspaces/${workspaceId}`]: 'Jordan Lee',
}

function slug(path: string, prefix: string) {
  return (
    path
      .slice(prefix.length)
      .replace(/[^a-z0-9]+/gi, '-')
      .replace(/^-|-$/g, '') || 'index'
  )
}

function settingsStep(area: string, path: string, prefix: string): Step {
  const section = path.slice(prefix.length)
  const content = SETTINGS_CONTENT[section]
  return {
    area,
    page: slug(path, prefix),
    path,
    optional: true,
    unavailableReason: UNAVAILABLE_SECTIONS[section],
    ready: content ? shows(content) : undefined,
  }
}

async function composerReady(page: Page) {
  await expect(page.getByRole('textbox').filter({ visible: true }).first()).toBeVisible()
}

function buildSteps(editorWorkflowId: string | undefined, personPath: string | undefined) {
  const workspace: Step[] = [
    {
      area: 'workspace',
      page: 'home',
      path: `${ws}/home`,
      ready: async (page) => {
        await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible()
      },
    },
    { area: 'workspace', page: 'chat', path: `${ws}/chat/${workspaceChatId}`, ready: chatReady },
    {
      area: 'workspace',
      page: 'workflow-editor',
      path: `${ws}/w/${editorWorkflowId ?? workflowIds[0]}`,
      ready: async (page) => {
        await expect(
          page.getByRole('complementary', { name: 'Workflow panel', exact: true })
        ).toBeVisible({ timeout: 90_000 })
        if (editorWorkflowId) await expect(page.locator('.react-flow__node').first()).toBeVisible()
      },
    },
    { area: 'workspace', page: 'logs', path: `${ws}/logs`, ready: shows('Customer onboarding') },
    { area: 'workspace', page: 'tables', path: `${ws}/tables`, ready: shows('Customer accounts') },
    {
      area: 'workspace',
      page: 'table',
      path: `${ws}/tables/${tableIds[0]}`,
      ready: shows('Acme Corporation'),
    },
    {
      area: 'workspace',
      page: 'knowledge',
      path: `${ws}/knowledge`,
      ready: shows('Product handbook'),
    },
    { area: 'workspace', page: 'files', path: `${ws}/files` },
    { area: 'workspace', page: 'integrations', path: `${ws}/integrations` },
    { area: 'workspace', page: 'skills', path: `${ws}/skills`, optional: true },
  ]

  const settings: Step[] = [
    ...discovered.workspaceSettings,
    ...WORKSPACE_SECTIONS.map((section) => `${ws}/settings/${section}`).filter(
      (path) => !discovered.workspaceSettings.includes(path)
    ),
  ].map((path) => settingsStep('settings', path, `${ws}/settings/`))

  const organization: Step[] = [
    { area: 'org', page: 'home-agent', path: `${org}/home`, ready: composerReady },
    {
      area: 'org',
      page: 'home-assistant',
      path: `${org}/home?mode=assistant`,
      ready: composerReady,
    },
    { area: 'org', page: 'home-search', path: `${org}/home?mode=search`, ready: composerReady },
    {
      area: 'org',
      page: 'search-results',
      path: `${org}/home?q=Launch%20readiness`,
      ready: async (page) => {
        await expect(page.getByText('Launch brief', { exact: true }).first()).toBeVisible()
      },
    },
    {
      area: 'org',
      page: 'agent-chat',
      path: `${org}/chat/${organizationAgentChatId}`,
      ready: chatReady,
    },
    {
      area: 'org',
      page: 'assistant-chat',
      path: `${org}/search/chat/${organizationAssistantChatId}`,
      ready: chatReady,
    },
    { area: 'org', page: 'connections', path: `${org}/integrations` },
    {
      area: 'org',
      page: 'secrets',
      path: `${org}/integrations/secrets`,
      optional: true,
      unavailableReason: 'Generic Secrets were not seeded in member mode; see seedingNotes',
      ready: shows('NOTION_TOKEN'),
    },
    { area: 'org', page: 'people', path: `${org}/people`, optional: true },
    ...(personPath ? [{ area: 'org', page: 'person', path: personPath, optional: true }] : []),
    { area: 'org', page: 'meetings', path: `${org}/meetings`, optional: true },
    { area: 'org', page: 'links', path: `${org}/links`, optional: true },
  ]

  const organizationSettings: Step[] = [
    ...discovered.organizationSettings,
    `${org}/settings/members/${teammateIds[0]}`,
    `${org}/settings/workspaces/${workspaceId}`,
  ]
    .filter((path, index, all) => all.indexOf(path) === index)
    .map((path) => settingsStep('orgsettings', path, `${org}/settings/`))

  const states: Step[] = [
    { area: 'state', page: 'empty-list', path: `${ws}/knowledge/${knowledgeBaseId}` },
    {
      area: 'state',
      page: 'search-no-results',
      path: `${ws}/integrations`,
      act: async (page) => {
        await page.getByPlaceholder(/^Search integrations/).fill('zzqx no match')
      },
    },
    {
      area: 'state',
      page: 'org-search-no-results',
      path: `${org}/home?q=zzqx%20no%20match`,
    },
    {
      area: 'state',
      page: 'command-palette-workspace',
      path: `${ws}/tables`,
      ready: shows('Customer accounts'),
      act: openCommandPalette,
    },
    {
      area: 'state',
      page: 'command-palette-org',
      path: `${org}/home`,
      ready: composerReady,
      act: openCommandPalette,
    },
    {
      area: 'state',
      page: 'dropdown-open',
      path: `${ws}/settings/general`,
      act: async (page) => {
        await page.getByRole('button', { name: 'Theme', exact: true }).click()
        await expect(page.getByRole('menu').filter({ visible: true }).first()).toBeVisible()
      },
    },
    {
      area: 'state',
      page: 'disabled-button',
      path: `${ws}/settings/apikeys`,
      ready: shows(workspaceKeyName),
      act: async (page) => {
        await openCreateApiKey(page)
        await expect(
          page.getByRole('dialog').getByRole('button', { name: 'Create', exact: true })
        ).toBeDisabled()
      },
    },
    {
      area: 'state',
      page: 'modal-create-api-key',
      path: `${ws}/settings/apikeys`,
      ready: shows(workspaceKeyName),
      act: async (page) => {
        await openCreateApiKey(page)
        await page.getByPlaceholder(/^e\.g\., Development/).fill('Staging deploys')
      },
    },
    {
      area: 'state',
      page: 'confirm-dialog',
      path: `${ws}/settings/apikeys`,
      ready: shows(workspaceKeyName),
      act: async (page) => {
        await page.getByRole('button', { name: `Delete ${workspaceKeyName}`, exact: true }).click()
        await expect(page.getByRole('dialog')).toBeVisible()
      },
    },
    {
      area: 'state',
      page: 'focus-ring-input',
      path: `${ws}/settings/apikeys`,
      ready: shows(workspaceKeyName),
      act: (page) => tabTo(page, page.getByPlaceholder(/^Search API keys/)),
    },
    {
      area: 'state',
      page: 'focus-ring-row',
      path: `${ws}/settings/custom-tools`,
      ready: shows('Look up customer'),
      act: (page) =>
        tabTo(
          page,
          page.getByRole('listitem').filter({ hasText: 'Look up customer' }).getByRole('button')
        ),
    },
    {
      area: 'state',
      page: 'long-name-tables',
      path: `${ws}/tables`,
      ready: shows('Customer accounts'),
    },
    {
      area: 'state',
      page: 'long-name-teammates',
      path: `${ws}/settings/teammates`,
      optional: true,
      ready: shows('Jordan Lee'),
    },
  ]

  const errors: Step[] = [
    { area: 'error', page: 'workspace-404', path: `${ws}/visual-tour-missing`, notFound: true },
    { area: 'error', page: 'root-404', path: '/visual-tour-missing', notFound: true },
  ]

  const mobile: Step[] = [
    workspace[0],
    workspace[1],
    { area: 'settings', page: 'general', path: `${ws}/settings/general` },
    organization[0],
  ]

  const signedOut: Step[] = [
    { area: 'auth', page: 'sign-in', path: '/login', signedOut: true },
    { area: 'auth', page: 'sign-up', path: '/signup', signedOut: true },
    {
      area: 'state',
      page: 'focus-ring-sign-in',
      path: '/login',
      signedOut: true,
      act: (page) => tabTo(page, page.locator('#email')),
    },
  ]

  return {
    pages: [...workspace, ...organization, ...states, ...errors],
    settings: [...settings, ...organizationSettings],
    mobile,
    signedOut,
  }
}

/** Scrolls the page's tallest scrolling region `fraction` of the way down, to show its fades. */
async function scrollLongestList(page: Page, fraction = 0.5) {
  const scrolled = await page.evaluate((share) => {
    const scrollers = [...document.querySelectorAll<HTMLElement>('*')].filter((element) => {
      const { overflowY } = getComputedStyle(element)
      return (
        (overflowY === 'auto' || overflowY === 'scroll') &&
        element.scrollHeight > element.clientHeight + 40
      )
    })
    const longest = scrollers.sort((a, b) => b.scrollHeight - a.scrollHeight)[0]
    if (!longest) return false
    longest.scrollTop = (longest.scrollHeight - longest.clientHeight) * share
    return true
  }, fraction)
  assert(scrolled, 'The page has no list long enough to scroll')
}

/** Matches app requests whose path passes `test`. */
function appPath(test: RegExp) {
  return (url: URL) => url.origin === baseUrl.origin && test.test(url.pathname)
}

/** Answers matching requests with a 500, so the page shows its load error. */
function failing(path: RegExp, method = 'GET') {
  return (page: Page) =>
    page.route(appPath(path), (route) =>
      route.request().method() === method
        ? route.fulfill({ status: 500, json: { error: 'Visual tour forced failure' } })
        : route.fallback()
    )
}

/** Holds matching requests unanswered, so the page stays on its loading state. */
function stalled(path: RegExp) {
  return (page: Page) => page.route(appPath(path), () => new Promise<void>(() => {}))
}

async function rightClickFirstRow(page: Page) {
  await page.getByRole('row').nth(1).click({ button: 'right' })
  await expect(page.getByRole('menu').filter({ visible: true }).first()).toBeVisible()
}

async function chooseMenuItem(page: Page, name: string) {
  await page.getByRole('menuitem', { name, exact: true }).filter({ visible: true }).click()
}

async function openLogsFilter(page: Page, label: string) {
  await page.getByRole('button', { name: 'Filter', exact: true }).click()
  await page.getByRole('combobox').filter({ hasText: label }).first().click()
  await expect(page.getByRole('listbox').filter({ visible: true }).first()).toBeVisible()
}

interface LaneRun {
  lane: Lane
  steps: Step[]
}

/**
 * The stress tour as queues: each runs its lanes in order, and the queues run at once, three per
 * theme. `cookies` signs in the owner and each seeded person.
 */
function buildStressQueues(
  editorWorkflowId: string | undefined,
  cookies: Record<'owner' | StressPerson, string>
): LaneRun[][] {
  const homeReady = async (page: Page) => {
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible()
  }
  const logsReady = shows('Pipeline 06')
  /** The tables list virtualizes its rows, so this waits for rows rather than one name. */
  const tablesReady = async (page: Page) => {
    await expect.poll(() => page.getByRole('row').count(), { timeout: 60_000 }).toBeGreaterThan(5)
  }
  const core: Step[] = [
    { area: 'width', page: 'home', path: `${ws}/home`, ready: homeReady },
    { area: 'width', page: 'chat', path: `${ws}/chat/${workspaceChatId}`, ready: chatReady },
    { area: 'width', page: 'settings-general', path: `${ws}/settings/general` },
    { area: 'width', page: 'logs', path: `${ws}/logs`, ready: logsReady },
    { area: 'width', page: 'org-home', path: `${org}/home`, ready: composerReady },
    {
      area: 'width',
      page: 'command-palette',
      path: `${ws}/home`,
      ready: homeReady,
      act: openCommandPalette,
    },
  ]
  const settingsMenu: Step = {
    area: 'media',
    page: 'menu-theme',
    path: `${ws}/settings/general`,
    act: async (page) => {
      await page.getByRole('button', { name: 'Theme', exact: true }).click()
      await expect(page.getByRole('menu').filter({ visible: true }).first()).toBeVisible()
    },
  }
  const media: Step[] = [
    { area: 'media', page: 'home', path: `${ws}/home`, ready: homeReady },
    { area: 'media', page: 'settings-general', path: `${ws}/settings/general` },
  ]

  const listStep = (page: string, path: string, ready: Step['ready'], scrolled = false): Step => ({
    area: 'data',
    page: scrolled ? `${page}-scrolled` : page,
    path,
    ready,
    act: scrolled ? (shown) => scrollLongestList(shown) : undefined,
  })
  const data: Step[] = [
    listStep('logs-250', `${ws}/logs`, logsReady),
    listStep('logs-250', `${ws}/logs`, logsReady, true),
    listStep('tables-150', `${ws}/tables`, tablesReady),
    listStep('tables-150', `${ws}/tables`, tablesReady, true),
    listStep('teammates-120', `${ws}/settings/teammates`, shows('Jordan Lee')),
    listStep('teammates-120', `${ws}/settings/teammates`, shows('Jordan Lee'), true),
    {
      ...listStep('org-members-120', `${org}/settings/members`, shows('Jordan Lee')),
      optional: true,
    },
    { ...listStep('org-people', `${org}/people`, undefined), optional: true },
    {
      area: 'data',
      page: 'workflow-html-name',
      path: `${ws}/w/${stressWorkflowIds[4]}`,
      ready: shows('<b>x</b>'),
    },
    {
      area: 'data',
      page: 'workflow-one-word-name',
      path: `${ws}/w/${stressWorkflowIds[0]}`,
      ready: shows(ONE_WORD),
    },
    {
      area: 'data',
      page: 'chat-huge-answer',
      path: `${ws}/chat/${hugeChatId}`,
      ready: shows('ACCT-0300'),
    },
    {
      area: 'data',
      page: 'chat-huge-answer-table',
      path: `${ws}/chat/${hugeChatId}`,
      ready: shows('ACCT-0300'),
      act: async (page) => {
        await page.getByText('ACCT-0150', { exact: true }).first().scrollIntoViewIfNeeded()
      },
    },
    {
      area: 'data',
      page: 'chat-40-turns',
      path: `${ws}/chat/${longChatId}`,
      ready: shows('Answer 40.'),
    },
  ]
  const nameless: Step[] = [
    { area: 'data', page: 'nameless-home', path: `${ws}/home`, ready: homeReady },
    { area: 'data', page: 'nameless-settings', path: `${ws}/settings/general` },
  ]
  const emptyOrg = `/o/${emptyOrganizationId}`
  const empty: Step[] = ['home', 'people', 'integrations', 'settings'].map((section) => ({
    area: 'empty-org',
    page: section,
    path: `${emptyOrg}/${section}`,
    landAnywhere: true,
  }))

  const reader: Step[] = [
    { area: 'read-only', page: 'home', path: `${ws}/home`, ready: composerReady },
    { area: 'read-only', page: 'settings-general', path: `${ws}/settings/general` },
    {
      area: 'read-only',
      page: 'settings-teammates',
      path: `${ws}/settings/teammates`,
      landAnywhere: true,
    },
    {
      area: 'read-only',
      page: 'workflow',
      path: `${ws}/w/${editorWorkflowId ?? workflowIds[0]}`,
      ready: async (page) => {
        await expect(
          page.getByRole('complementary', { name: 'Workflow panel', exact: true })
        ).toBeVisible({ timeout: 90_000 })
      },
    },
    { area: 'read-only', page: 'tables', path: `${ws}/tables`, ready: tablesReady },
  ]
  const member: Step[] = [
    { area: 'org-member', page: 'home', path: `${org}/home`, ready: composerReady },
    ...['settings', 'settings/members', 'people', 'integrations'].map((section) => ({
      area: 'org-member',
      page: section.replace('/', '-'),
      path: `${org}/${section}`,
      landAnywhere: true,
    })),
    { area: 'org-member', page: 'workspace-settings', path: `${ws}/settings/general` },
  ]

  const states: Step[] = [
    {
      area: 'state',
      page: 'dialog-create-api-key',
      path: `${ws}/settings/apikeys`,
      ready: shows(workspaceKeyName),
      act: openCreateApiKey,
    },
    {
      area: 'state',
      page: 'dialog-invite-teammate',
      path: `${ws}/settings/teammates`,
      ready: shows('Jordan Lee'),
      act: async (page) => {
        await page.getByRole('button', { name: 'Invite', exact: true }).click()
        await expect(page.getByRole('dialog', { name: /^Invite teammates/ })).toBeVisible()
        await page.getByPlaceholder('Enter emails').fill(`new.teammate@${fixtureDomain}`)
      },
    },
    {
      area: 'state',
      page: 'dialog-delete-table',
      path: `${ws}/tables`,
      ready: tablesReady,
      act: async (page) => {
        await rightClickFirstRow(page)
        await chooseMenuItem(page, 'Delete')
        await expect(page.getByRole('dialog')).toBeVisible()
      },
    },
    {
      area: 'state',
      page: 'rename-table-inline',
      path: `${ws}/tables`,
      ready: tablesReady,
      act: async (page) => {
        await rightClickFirstRow(page)
        await chooseMenuItem(page, 'Rename')
        await expect(page.locator('input[maxlength="100"]:focus')).toBeVisible()
      },
    },
    {
      area: 'state',
      page: 'dialog-edit-knowledge-base',
      path: `${ws}/knowledge`,
      ready: shows('Product handbook'),
      act: async (page) => {
        await rightClickFirstRow(page)
        await chooseMenuItem(page, 'Edit')
        await expect(page.getByRole('dialog', { name: 'Edit knowledge base' })).toBeVisible()
      },
    },
    {
      area: 'state',
      page: 'dialog-create-knowledge-base',
      path: `${ws}/knowledge`,
      ready: shows('Product handbook'),
      act: async (page) => {
        await page.getByRole('button', { name: 'New base', exact: true }).click()
        await expect(page.getByRole('dialog', { name: 'Create knowledge base' })).toBeVisible()
      },
    },
    {
      area: 'state',
      page: 'menu-workflow-section',
      path: `${ws}/home`,
      ready: homeReady,
      act: async (page) => {
        await page.getByRole('button', { name: 'More actions', exact: true }).first().click()
        await expect(page.getByRole('menu').filter({ visible: true }).first()).toBeVisible()
      },
    },
    {
      area: 'state',
      page: 'context-menu-table',
      path: `${ws}/tables`,
      ready: tablesReady,
      act: rightClickFirstRow,
    },
    {
      area: 'state',
      page: 'toast-stack',
      path: `${ws}/tables`,
      ready: tablesReady,
      setup: failing(/^\/api\/folders$/, 'POST'),
      expectedServerErrors: /\/api\/folders$/,
      act: async (page) => {
        const toasts = page.getByRole('list', { name: 'Notifications' }).getByRole('listitem')
        for (let count = 1; count <= 3; count++) {
          await page.getByRole('button', { name: 'New folder', exact: true }).click()
          await expect(toasts).toHaveCount(count)
        }
      },
    },
    {
      area: 'state',
      page: 'dropdown-60-workflows',
      path: `${ws}/logs`,
      ready: logsReady,
      act: (page) => openLogsFilter(page, 'Workflow'),
    },
    {
      area: 'state',
      page: 'dropdown-60-workflows-search',
      path: `${ws}/logs`,
      ready: logsReady,
      act: async (page) => {
        await openLogsFilter(page, 'Workflow')
        await page.getByPlaceholder('Search workflows…').fill('Pipeline 1')
      },
    },
    {
      area: 'state',
      page: 'date-picker',
      path: `${ws}/logs`,
      ready: logsReady,
      act: async (page) => {
        await openLogsFilter(page, 'Time')
        await page.getByRole('option', { name: 'Custom range' }).click()
        await expect(page.getByRole('button', { name: 'Previous month' })).toBeVisible()
      },
    },
    {
      area: 'state',
      page: 'tooltip',
      path: `${ws}/home`,
      ready: homeReady,
      act: async (page) => {
        await page.getByRole('button', { name: 'Search', exact: true }).first().hover()
        await expect(page.getByRole('tooltip')).toBeVisible()
      },
    },
    {
      area: 'state',
      page: 'error-tables-list',
      path: `${ws}/tables`,
      setup: failing(/^\/api\/table$/),
      expectedServerErrors: /\/api\/table$/,
    },
    {
      area: 'state',
      page: 'error-file',
      path: `${ws}/files/visual-tour-missing-file`,
      setup: failing(/^\/api\/workspaces\/[^/]+\/files\/.+/),
      expectedServerErrors: /\/api\/workspaces\/[^/]+\/files\//,
      ready: async (page) => {
        await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible({
          timeout: 60_000,
        })
      },
    },
    {
      area: 'state',
      page: 'slow-chat',
      path: `${ws}/chat/${hugeChatId}`,
      setup: stalled(new RegExp(`^/api/mothership/chats/${hugeChatId}`)),
      loading: true,
      ready: async (page) => {
        await expect
          .poll(async () => (await busyIndicators(page)).length, {
            message: 'the stalled chat never showed a loading state',
          })
          .toBeGreaterThan(0)
      },
    },
    {
      area: 'state',
      page: 'slow-tables-list',
      path: `${ws}/tables`,
      setup: stalled(/^\/api\/table$/),
      loading: true,
      ready: () => sleep(1_500),
    },
    {
      area: 'state',
      page: 'command-palette-no-results',
      path: `${ws}/home`,
      ready: homeReady,
      act: async (page) => {
        await openCommandPalette(page)
        await page.getByRole('combobox', { name: 'Search anything' }).fill('zzqx no match')
        await expect(page.getByText('No results found', { exact: true })).toBeVisible()
      },
    },
    {
      area: 'state',
      page: 'command-palette-ask-mode',
      path: `${ws}/home`,
      ready: homeReady,
      act: async (page) => {
        await openCommandPalette(page)
        await page.keyboard.press('Tab')
        await expect(page.getByPlaceholder('Ask Sim anything…')).toBeVisible()
      },
    },
    {
      area: 'state',
      page: 'command-palette-org-search-mode',
      path: `${org}/home`,
      ready: composerReady,
      act: async (page) => {
        await openCommandPalette(page)
        await page.keyboard.press('Tab')
        await expect(page.getByPlaceholder(/^Search your company/)).toBeVisible()
      },
    },
  ]
  const keyboard: Step[] = [
    {
      area: 'keyboard',
      page: 'focus-switch',
      path: `${ws}/settings/general`,
      act: (page) => tabTo(page, page.getByRole('switch', { name: 'Show canvas controls' })),
    },
    {
      area: 'keyboard',
      page: 'focus-button',
      path: `${ws}/settings/general`,
      act: (page) => tabTo(page, page.getByRole('button', { name: 'Edit name', exact: true })),
    },
    {
      area: 'keyboard',
      page: 'focus-row',
      path: `${ws}/settings/custom-tools`,
      ready: shows('Look up customer'),
      act: (page) =>
        tabTo(
          page,
          page.getByRole('listitem').filter({ hasText: 'Look up customer' }).getByRole('button')
        ),
    },
  ]

  const WIDE_HEIGHT: Record<number, number> = { 1920: 1080, 2560: 1440 }
  return (['light', 'dark'] as const).flatMap((theme): LaneRun[][] => {
    const owner = cookies.owner
    return [
      [320, 768, 1024, 1920, 2560].map((width) => ({
        lane: { theme, width, height: WIDE_HEIGHT[width], cookie: owner },
        steps: core,
      })),
      [
        {
          lane: {
            theme,
            width: 720,
            height: 450,
            deviceScaleFactor: 2,
            mobile: false,
            cookie: owner,
            variant: 'zoom200',
          },
          steps: media.map((step) => ({ ...step, area: 'zoom' })),
        },
        {
          lane: {
            theme,
            width: 1440,
            cookie: owner,
            forcedColors: 'active',
            variant: 'forced-colors',
          },
          steps: [...media, settingsMenu],
        },
        { lane: { theme, width: 1440, cookie: owner }, steps: [...data, ...keyboard] },
        { lane: { theme, width: 1440, cookie: cookies.nameless }, steps: nameless },
        { lane: { theme, width: 1440, cookie: cookies.emptyOwner }, steps: empty },
      ],
      [
        { lane: { theme, width: 1440, cookie: cookies.reader }, steps: reader },
        { lane: { theme, width: 1440, cookie: cookies.member }, steps: member },
        { lane: { theme, width: 1440, cookie: owner }, steps: states },
      ],
    ]
  })
}

async function discoverPersonPath(cookie: string): Promise<string | undefined> {
  const context = await newContext({ theme: 'light', width: 1440, cookie })
  try {
    const page = await context.newPage()
    const response = await page.goto(`${org}/people`, { waitUntil: 'domcontentloaded' })
    if (!response || response.status() >= 400) return undefined
    await settle(page)
    const href = await page
      .locator(`a[href^="${org}/people/"]`)
      .first()
      .getAttribute('href', { timeout: 5_000 })
      .catch(() => null)
    return href ?? undefined
  } catch (error) {
    seedingNotes.push(`discover person: ${getErrorMessage(error)}`)
    return undefined
  } finally {
    await context.close()
  }
}

/** The page tour: every surface, in light and dark, at desktop and phone widths. */
async function runPagesTour(cookie: string, editorWorkflowId: string | undefined) {
  const personPath = await discoverPersonPath(cookie)
  const steps = buildSteps(editorWorkflowId, personPath)
  // Each theme runs two lanes at once, so the tour fits its budget.
  await Promise.all(
    (['light', 'dark'] as const).flatMap((theme) => [
      (async () => {
        await runSteps({ theme, width: 1440, cookie }, steps.pages)
        await runSteps({ theme, width: 390, cookie }, steps.mobile)
        await runSteps({ theme, width: 1440, cookie: null }, steps.signedOut)
      })(),
      runSteps({ theme, width: 1440, cookie }, steps.settings),
    ])
  )
}

let fatal: string | undefined
try {
  await mkdir(artifactDirectory, { recursive: true })
  const cookie = await seedDatabase()
  browser = await chromium.launch()
  const editorWorkflowId = await seedThroughApp(cookie)
  if (suite === 'stress') {
    const cookies = {
      owner: cookie,
      reader: await signedCookie(stressTokens.reader),
      member: await signedCookie(stressTokens.member),
      nameless: await signedCookie(stressTokens.nameless),
      emptyOwner: await signedCookie(stressTokens.emptyOwner),
    }
    await Promise.all(
      buildStressQueues(editorWorkflowId, cookies).map(async (queue) => {
        for (const { lane, steps } of queue) await runSteps(lane, steps)
      })
    )
  } else {
    await runPagesTour(cookie, editorWorkflowId)
  }
} catch (error) {
  fatal = getErrorMessage(error)
  logger.error('Visual tour crashed', { error: fatal })
} finally {
  for (const [label, cleanup] of [
    ['browser', async () => browser?.close()],
    [
      'fixtures',
      () =>
        sql.begin(async (tx) => {
          await tx`delete from workspace where id = ${workspaceId}`
          await tx`delete from project where id = ${workspaceId}`
          await tx`delete from organization where id in ${tx([organizationId, emptyOrganizationId])}`
          await tx`delete from "user" where id in ${tx([
            ownerId,
            ...teammateIds,
            ...crowdIds,
            readerId,
            memberId,
            namelessId,
            emptyOwnerId,
          ])}`
        }),
    ],
    ['database connection', () => sql.end({ timeout: 5 })],
  ] as const) {
    try {
      await cleanup()
    } catch (error) {
      seedingNotes.push(`cleanup ${label}: ${getErrorMessage(error)}`)
    }
  }
  const summary = {
    captured: results.filter((result) => result.status === 'captured').length,
    skipped: results.filter((result) => result.status === 'skipped').length,
    failed: results.filter((result) => result.status === 'failed').length,
    broken: results.filter((result) => result.breakage).length,
    failedPages: results
      .filter((result) => result.status === 'failed')
      .map((result) => `${result.name}: ${truncate(result.reason ?? '', 300)}`),
    skippedRequiredPages: results
      .filter((result) => result.status === 'skipped' && !result.optional)
      .map((result) => `${result.name}: ${result.reason ?? ''}`),
  }
  await mkdir(dirname(reportPath), { recursive: true })
  await writeFile(
    reportPath,
    JSON.stringify(
      {
        startedAt,
        finishedAt: new Date().toISOString(),
        fatal,
        summary,
        seedingNotes,
        discovered,
        artifactDirectory,
        results,
      },
      null,
      2
    )
  )
  logger.info('Visual tour finished', {
    captured: summary.captured,
    skipped: summary.skipped,
    failed: summary.failed,
    broken: summary.broken,
  })
  if (summary.failedPages.length) {
    logger.warn('Failed pages', { count: summary.failedPages.length, pages: summary.failedPages })
  }
  if (summary.skippedRequiredPages.length) {
    logger.warn('Skipped required pages', {
      count: summary.skippedRequiredPages.length,
      pages: summary.skippedRequiredPages,
    })
  }
  if (fatal || summary.broken) process.exitCode = 1
}
