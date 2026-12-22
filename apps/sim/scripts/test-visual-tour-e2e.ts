import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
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
 *   VISUAL_TOUR_E2E_BASE_URL=http://127.0.0.1:3034 \
 *   VISUAL_TOUR_E2E_DATABASE_URL=postgres://…/sim_test \
 *   VISUAL_TOUR_E2E_AUTH_SECRET=… \
 *   VISUAL_TOUR_E2E_REPORT_PATH=/tmp/visual-tour-ui-report.json \
 *   bun --no-env-file scripts/test-visual-tour-e2e.ts
 *
 * VISUAL_TOUR_E2E_BUDGET_MS (default 8 minutes) bounds the tour; pages past it are skipped.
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
  /** Waits for the page's own content before the step acts or captures. */
  ready?: (page: Page) => Promise<void>
  /** Puts the page into the state under review. */
  act?: (page: Page) => Promise<void>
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

/** The events of the step under way, and its number. */
interface StepObserver {
  events: PageEvents
  step: number
}

/**
 * Collects each page's console errors, uncaught errors, 5xx responses and failed requests. A
 * response or failure counts only against the step its request started in, so a slow request
 * from the previous page cannot fail the next one.
 */
function observe(page: Page): StepObserver {
  const holder: StepObserver = { events: emptyEvents(), step: 0 }
  const requestSteps = new WeakMap<Request, number>()
  const startedThisStep = (request: Request) => requestSteps.get(request) === holder.step
  page.on('request', (request) => {
    requestSteps.set(request, holder.step)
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

/** Lets streamed content, fonts and transitions finish before a capture. */
async function settle(page: Page) {
  await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => {})
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done()))
    )
  })
}

function contentShell(page: Page) {
  return page.locator('.workspace-content-shell').filter({ visible: true })
}

async function workspaceReady(page: Page) {
  await expect(contentShell(page)).toBeVisible({ timeout: 60_000 })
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

async function newContext(theme: Theme, width: number, cookie: string | null) {
  assert(browser, 'The browser must be launched first')
  const mobile = width < 768
  const context = await browser.newContext({
    baseURL: baseUrl.origin,
    viewport: { width, height: mobile ? 844 : 900 },
    isMobile: mobile,
    hasTouch: mobile,
    colorScheme: theme,
    reducedMotion: 'reduce',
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

async function shoot(page: Page, holder: StepObserver, theme: Theme, width: number, step: Step) {
  const name = `${step.area}-${step.page}-${theme}-${width}`
  const started = performance.now()
  holder.events = emptyEvents()
  holder.step += 1
  const result: ShotResult = {
    name,
    area: step.area,
    page: step.page,
    optional: Boolean(step.optional),
    theme,
    width,
    path: step.path,
    status: 'captured',
    durationMs: 0,
    ...holder.events,
  }
  try {
    if (Date.now() > deadline) throw new SkipError('time budget reached')
    const response = await page.goto(step.path, { waitUntil: 'domcontentloaded', timeout: 90_000 })
    const status = response?.status() ?? 0
    const finalPath = new URL(page.url()).pathname
    result.finalPath = finalPath
    if (!step.signedOut && finalPath.startsWith('/login')) {
      throw new BreakageError('The session was rejected: redirected to sign-in')
    }
    if (step.notFound) {
      await expect(page.getByText('Page not found', { exact: true }).first()).toBeVisible()
    } else if (status === 404) {
      if (step.optional) throw new SkipError('not offered here: 404')
      throw new BreakageError(`${step.path} answered 404`)
    } else if (step.optional && finalPath !== new URL(step.path, baseUrl).pathname) {
      throw new SkipError(`not offered here: redirected to ${finalPath}`)
    }
    if (step.ready) await step.ready(page)
    if (step.act) await step.act(page)
    await settle(page)
    if ((await page.getByText(ERROR_BOUNDARY_TEXT).count()) > 0) {
      throw new BreakageError('An error boundary rendered')
    }
    const { events } = holder
    if (events.serverErrors.length) {
      throw new BreakageError(`Server errors: ${events.serverErrors.join(', ')}`)
    }
    const breaking = [
      ...(step.notFound ? [] : events.pageErrors.filter((e) => !HANDLED_PAGE_ERROR.test(e))),
      ...events.consoleErrors.filter((e) => BREAKING_CONSOLE_ERROR.test(e)),
    ]
    if (breaking.length) throw new BreakageError(`Page errors: ${breaking.join(' | ')}`)
    const file = resolve(artifactDirectory, `${name}.png`)
    await page.screenshot({
      path: file,
      animations: 'disabled',
      caret: 'initial',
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
    Object.assign(result, holder.events, {
      durationMs: Math.round(performance.now() - started),
    })
    results.push(result)
  }
}

async function runSteps(theme: Theme, width: number, cookie: string | null, steps: Step[]) {
  const context = await newContext(theme, width, cookie)
  try {
    const page = await context.newPage()
    const holder = observe(page)
    for (const step of steps) {
      await shoot(page, holder, theme, width, step)
      const last = results[results.length - 1]
      if (last?.status === 'failed' && !last.breakage && NAVIGATION_RACE.test(last.reason ?? '')) {
        results.pop()
        await shoot(page, holder, theme, width, step)
      }
    }
  } finally {
    await context.close()
  }
}

/** Tabs from the top of the page until `target` holds keyboard focus. */
async function tabTo(page: Page, target: Locator) {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  })
  for (let presses = 0; presses < 60; presses++) {
    await page.keyboard.press('Tab')
    if (await target.evaluate((element) => element === document.activeElement)) return
  }
  throw new Error('Keyboard focus never reached the target')
}

async function openCreateApiKey(page: Page) {
  await page.getByRole('button', { name: 'Create API key', exact: true }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
}

async function seedDatabase(): Promise<string> {
  const ownerEmail = `${ownerId}@visual-tour-e2e.test`
  await sql.begin(async (tx) => {
    await tx`insert into "user" (id, name, email, normalized_email, email_verified, role, created_at, updated_at)
      values (${ownerId}, 'Avery Chen', ${ownerEmail}, ${ownerEmail}, true, 'admin', now(), now())`
    await tx`insert into user_stats (id, user_id) values (${generateId()}, ${ownerId})`
    await tx`insert into settings (id, user_id, theme, super_user_mode_enabled)
      values (${ownerId}, ${ownerId}, 'system', true)`
    await tx`insert into organization (id, name, slug, created_at)
      values (${organizationId}, 'Northwind Labs', ${organizationId}, now())`
    await tx`insert into member (id, user_id, organization_id, role)
      values (${generateId()}, ${ownerId}, ${organizationId}, 'owner')`
    for (const [index, id] of teammateIds.entries()) {
      const email = `${id}@visual-tour-e2e.test`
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
  })
  return encodeURIComponent(`${sessionToken}.${await makeSignature(sessionToken, authSecret)}`)
}

/** Data the app stores encrypted or builds itself goes through its own routes. */
async function seedThroughApp(cookie: string): Promise<string | undefined> {
  const context = await newContext('light', 1440, cookie)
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
    for (const [path, prefix, into] of [
      [`${ws}/settings/general`, `${ws}/settings/`, discovered.workspaceSettings],
      [`${org}/settings`, `${org}/settings/`, discovered.organizationSettings],
    ] as const) {
      try {
        await page.goto(path, { waitUntil: 'domcontentloaded', timeout: 90_000 })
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

function slug(path: string, prefix: string) {
  return (
    path
      .slice(prefix.length)
      .replace(/[^a-z0-9]+/gi, '-')
      .replace(/^-|-$/g, '') || 'index'
  )
}

function buildSteps(editorWorkflowId: string | undefined, personPath: string | undefined) {
  const workspace: Step[] = [
    {
      area: 'workspace',
      page: 'home',
      path: `${ws}/home`,
      ready: async (page) => {
        await workspaceReady(page)
        await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible()
      },
    },
    {
      area: 'workspace',
      page: 'chat',
      path: `${ws}/chat/${workspaceChatId}`,
      ready: async (page) => {
        await workspaceReady(page)
        await expect(page.getByText('Launch readiness summary').first()).toBeAttached()
      },
    },
    editorWorkflowId
      ? {
          area: 'workspace',
          page: 'workflow-editor',
          path: `${ws}/w/${editorWorkflowId}`,
          ready: async (page) => {
            await expect(
              page.getByRole('complementary', { name: 'Workflow panel', exact: true })
            ).toBeVisible({ timeout: 90_000 })
            await expect(page.locator('.react-flow__node').first()).toBeVisible()
          },
        }
      : {
          area: 'workspace',
          page: 'workflow-editor',
          path: `${ws}/w/${workflowIds[0]}`,
          ready: async (page) => {
            await expect(
              page.getByRole('complementary', { name: 'Workflow panel', exact: true })
            ).toBeVisible({ timeout: 90_000 })
          },
        },
    ...(
      [
        ['logs', 'logs'],
        ['tables', 'tables'],
        ['table', `tables/${tableIds[0]}`],
        ['knowledge', 'knowledge'],
        ['files', 'files'],
        ['integrations', 'integrations'],
        ['skills', 'skills'],
      ] as const
    ).map(([page, route]): Step => ({
      area: 'workspace',
      page,
      path: `${ws}/${route}`,
      optional: page === 'skills',
      ready: workspaceReady,
    })),
  ]

  const workspaceSettingsPaths = [
    ...discovered.workspaceSettings,
    ...WORKSPACE_SECTIONS.map((section) => `${ws}/settings/${section}`).filter(
      (path) => !discovered.workspaceSettings.includes(path)
    ),
  ]
  const settings: Step[] = workspaceSettingsPaths.map((path) => ({
    area: 'settings',
    page: slug(path, `${ws}/settings/`),
    path,
    optional: true,
    ready: workspaceReady,
  }))

  const organization: Step[] = [
    { area: 'org', page: 'home-agent', path: `${org}/home` },
    { area: 'org', page: 'home-assistant', path: `${org}/home?mode=assistant` },
    { area: 'org', page: 'home-search', path: `${org}/home?mode=search` },
    {
      area: 'org',
      page: 'search-results',
      path: `${org}/home?q=Launch%20readiness`,
      ready: async (page) => {
        await expect(page.getByText('Launch brief', { exact: true }).first()).toBeVisible()
      },
    },
    { area: 'org', page: 'agent-chat', path: `${org}/chat/${organizationAgentChatId}` },
    {
      area: 'org',
      page: 'assistant-chat',
      path: `${org}/search/chat/${organizationAssistantChatId}`,
    },
    { area: 'org', page: 'connections', path: `${org}/integrations` },
    { area: 'org', page: 'secrets', path: `${org}/integrations/secrets`, optional: true },
    { area: 'org', page: 'people', path: `${org}/people`, optional: true },
    ...(personPath ? [{ area: 'org', page: 'person', path: personPath, optional: true }] : []),
    { area: 'org', page: 'meetings', path: `${org}/meetings`, optional: true },
    { area: 'org', page: 'links', path: `${org}/links`, optional: true },
    { area: 'org', page: 'skills', path: `${org}/skills`, optional: true },
  ]

  const organizationSettings: Step[] = [
    ...discovered.organizationSettings,
    `${org}/settings/members/${teammateIds[0]}`,
    `${org}/settings/workspaces/${workspaceId}`,
  ]
    .filter((path, index, all) => all.indexOf(path) === index)
    .map((path) => ({
      area: 'orgsettings',
      page: slug(path, `${org}/settings/`),
      path,
      optional: true,
    }))

  const states: Step[] = [
    {
      area: 'state',
      page: 'empty-list',
      path: `${ws}/knowledge/${knowledgeBaseId}`,
      ready: workspaceReady,
    },
    {
      area: 'state',
      page: 'search-no-results',
      path: `${ws}/integrations`,
      ready: workspaceReady,
      act: async (page) => {
        await page.getByPlaceholder('Search integrations...', { exact: true }).fill('zzqx no match')
      },
    },
    {
      area: 'state',
      page: 'org-search-no-results',
      path: `${org}/home?q=zzqx%20no%20match`,
    },
    {
      area: 'state',
      page: 'dropdown-open',
      path: `${ws}/settings/general`,
      ready: workspaceReady,
      act: async (page) => {
        await page.getByRole('button', { name: 'Theme', exact: true }).click()
        await expect(page.getByRole('menu').filter({ visible: true }).first()).toBeVisible()
      },
    },
    {
      area: 'state',
      page: 'disabled-button',
      path: `${ws}/settings/apikeys`,
      ready: workspaceReady,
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
      ready: workspaceReady,
      act: async (page) => {
        await openCreateApiKey(page)
        await page.getByPlaceholder('e.g., Development, Production').fill('Staging deploys')
      },
    },
    {
      area: 'state',
      page: 'confirm-dialog',
      path: `${ws}/settings/apikeys`,
      ready: workspaceReady,
      act: async (page) => {
        await page.getByRole('button', { name: `Delete ${workspaceKeyName}`, exact: true }).click()
        await expect(page.getByRole('dialog')).toBeVisible()
      },
    },
    {
      area: 'state',
      page: 'focus-ring',
      path: `${ws}/settings/apikeys`,
      ready: workspaceReady,
      act: (page) => tabTo(page, page.getByPlaceholder('Search API keys...')),
    },
    {
      area: 'state',
      page: 'long-name-tables',
      path: `${ws}/tables`,
      ready: workspaceReady,
    },
    {
      area: 'state',
      page: 'long-name-teammates',
      path: `${ws}/settings/teammates`,
      optional: true,
      ready: workspaceReady,
    },
  ]

  const errors: Step[] = [
    { area: 'error', page: 'workspace-404', path: `${ws}/visual-tour-missing`, notFound: true },
    { area: 'error', page: 'root-404', path: '/visual-tour-missing', notFound: true },
  ]

  const mobile: Step[] = [
    workspace[0],
    workspace[1],
    { area: 'settings', page: 'general', path: `${ws}/settings/general`, ready: workspaceReady },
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

async function discoverPersonPath(cookie: string): Promise<string | undefined> {
  const context = await newContext('light', 1440, cookie)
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

let fatal: string | undefined
try {
  await mkdir(artifactDirectory, { recursive: true })
  const cookie = await seedDatabase()
  browser = await chromium.launch()
  const editorWorkflowId = await seedThroughApp(cookie)
  const personPath = await discoverPersonPath(cookie)
  const steps = buildSteps(editorWorkflowId, personPath)
  // Each theme runs two lanes at once, so the tour fits its budget.
  await Promise.all(
    (['light', 'dark'] as const).flatMap((theme) => [
      (async () => {
        await runSteps(theme, 1440, cookie, steps.pages)
        await runSteps(theme, 390, cookie, steps.mobile)
        await runSteps(theme, 1440, null, steps.signedOut)
      })(),
      runSteps(theme, 1440, cookie, steps.settings),
    ])
  )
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
          await tx`delete from organization where id = ${organizationId}`
          await tx`delete from "user" where id in ${tx([ownerId, ...teammateIds])}`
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
