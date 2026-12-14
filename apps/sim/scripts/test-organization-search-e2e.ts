import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import {
  type BrowserContext,
  type Request as BrowserRequest,
  chromium,
  expect,
  type Locator,
  type Page,
  type Route,
} from '@playwright/test'
import { assertDisposableTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { createLogger } from '@sim/logger'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { toStringOrNull } from '@sim/utils/coerce'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId, generateShortId } from '@sim/utils/id'
import { toRecord } from '@sim/utils/object'
import { truncate } from '@sim/utils/string'
import { makeSignature } from 'better-auth/crypto'
import postgres from 'postgres'
import { searchWorkspaceKnowledgeContract } from '@/lib/api/contracts/knowledge/search'
import { listSearchHistoryContract } from '@/lib/api/contracts/knowledge/search-history'
import { getOrganizationSurfaceContract } from '@/lib/api/contracts/organization'
import { type CreateEventInput, createEvent } from '@/lib/mothership/request/session/event'
import { organizationRoutes, WORKSPACES_PATH } from '@/lib/navigation/paths'
import { waitUntilHydrated } from '@/scripts/platform-e2e/test'

/**
 * Runs against a local app and disposable PostgreSQL with member Search and Access Control enabled.
 * Requires ORGANIZATION_SEARCH_E2E_BASE_URL, ORGANIZATION_SEARCH_E2E_DATABASE_URL,
 * ORGANIZATION_SEARCH_E2E_AUTH_SECRET, and ORGANIZATION_SEARCH_E2E_REPORT_PATH.
 * Verifies Sim Search in Command K, Assistant chats at their own chat address, draft persistence,
 * authorized history and the no-chat route table, without invoking an LLM. Every check runs and
 * reports; any failure fails the run.
 */
const logger = createLogger('OrganizationSearchE2E')
function requiredEnvironment(name: string): string {
  const value = process.env[name]
  assert(value, `${name} must be explicitly provided`)
  return value
}

const baseUrl = new URL(requiredEnvironment('ORGANIZATION_SEARCH_E2E_BASE_URL'))
assert(['localhost', '127.0.0.1', '[::1]'].includes(baseUrl.hostname), 'Use a local app')
assert.equal(baseUrl.protocol, 'http:')
assert.equal(baseUrl.pathname, '/')
assert(!baseUrl.username && !baseUrl.password, 'The app URL must not contain credentials')
const databaseUrl = assertDisposableTestDatabaseUrl(
  requiredEnvironment('ORGANIZATION_SEARCH_E2E_DATABASE_URL')
)
const authSecret = requiredEnvironment('ORGANIZATION_SEARCH_E2E_AUTH_SECRET')
assert(authSecret.length >= 32, 'Use a local auth secret of at least 32 characters')
const reportPath = resolve(requiredEnvironment('ORGANIZATION_SEARCH_E2E_REPORT_PATH'))
const artifactDirectory = `${reportPath}.artifacts`
const sql = postgres(databaseUrl.toString(), { max: 2 })
const userId = generateId()
const organizationId = generateId()
const otherOrganizationId = generateId()
const assistantId = generateId()
const emptyAssistantId = generateId()
const agentId = generateId()
const deniedChatId = generateId()
const token = generateShortId()
const routes = organizationRoutes(organizationId)
const question = 'What is the latest on the product launch?'
const answer = 'The launch checklist is complete and ready for approval.'
/** The Assistant composer is labelled by its placeholder, which follows the conversation's state. */
const ASSISTANT_COMPOSER = /^(Ask about your company’s knowledge|Ask a follow-up|Add a follow-up)…$/
/** A conversation with no turns yet names its mode in its placeholder: Assistant, or Build. */
const NEW_ASSISTANT_COMPOSER = 'Ask about your company’s knowledge…'
const HOME_COMPOSER = 'Ask about your business, or give Sim something to do…'
const SEARCH_HISTORY_PATH = `/api/organizations/${organizationId}/search/history`
/** Home and the chat pages, which send a member without chat to their workspace. */
const CHATLESS_PATHS = [
  routes.home,
  `${routes.newChat}?mode=assistant`,
  routes.chat(agentId),
  routes.chat(assistantId),
]
const STAGES = {
  bookmark: 'Saved Search addresses redirect permanently to Home and to the chat itself',
  denied: 'A chat from another organization is not found at its chat address',
  streamedDenied: 'A streamed denied chat remains navigable after hydration',
  noWorkspaceCreation:
    'A member who may not create workspaces keeps Home, agent chat and Assistant history',
  noChat:
    'A member whose permission group withholds chat lands by the route table, and Home and chat URLs send them to their workspace',
} as const
const checks: { name: string; status: 'passed' | 'failed'; durationMs: number; error?: string }[] =
  []
const DIAGNOSTIC_LIMITS = { samples: 40, text: 2000, stack: 8000, templates: 8 } as const
interface BrowserErrorSample {
  stage: string
  url: string
  message: string
  stack: string
  digest: string | null
  templates: { digest: string | null; message: string | null }[]
  count: number
}
const browserErrors: string[] = []
const browserErrorSamples: BrowserErrorSample[] = []
const browserErrorEvents: BrowserErrorSample[] = []
const documentResponses: {
  stage: string
  url: string
  status: number
  headers: Record<string, string>
}[] = []
let deniedDocument: {
  url: string
  status: number
  bytes: number
  suspenseTemplates: string[]
  suspenseMarkers: string[]
  suspenseInstructions: string[]
  robots: string[]
} | null = null
let browserErrorCount = 0
let browserErrorEventCount = 0
let currentCheck = 'Setup'
/** Where the organization root sends the member once chat is withheld, read from their surface. */
let noChatLanding: string | undefined

function appUrl(path: string): string {
  return `${baseUrl.origin}${path}`
}

function assistantComposer(target: Page) {
  return target.getByRole('textbox', { name: ASSISTANT_COMPOSER })
}

function newAssistantComposer(target: Page) {
  return target.getByRole('textbox', { name: NEW_ASSISTANT_COMPOSER, exact: true })
}

function homeComposer(target: Page) {
  return target.getByRole('textbox', { name: HOME_COMPOSER, exact: true })
}

function sidebar(target: Page) {
  return target.getByRole('complementary', { name: 'Platform sidebar' })
}

/** Opens Command K from the sidebar's Search button, once the page can take the click. */
async function openCommandK(target: Page) {
  await waitUntilHydrated(target)
  await sidebar(target).getByRole('button', { name: 'Search', exact: true }).click()
  const palette = target.getByRole('dialog', { name: 'Search' })
  const field = palette.getByRole('combobox', { name: 'Search the platform' })
  await expect(field).toBeVisible()
  return { palette, field }
}

function searchResult(palette: Locator, title: string) {
  return palette
    .getByRole('group', { name: 'Results' })
    .getByRole('option')
    .filter({ hasText: title })
}

function isAssistantChat(url: URL, chatId: string | undefined): boolean {
  return chatId !== undefined && url.href === appUrl(routes.chat(chatId))
}

/** Resolves with the response to the next search history write of `kind`. */
function historyRecorded(kind: 'query' | 'source') {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === SEARCH_HISTORY_PATH &&
      response.request().method() === 'POST' &&
      toRecord(response.request().postDataJSON()).kind === kind
  )
}

async function readSearchHistory() {
  const response = await page.request.get(appUrl(SEARCH_HISTORY_PATH))
  assert.equal(response.status(), 200, await response.text())
  return listSearchHistoryContract.response.schema.parse(await response.json())
}

function recordErrorSample(
  samples: BrowserErrorSample[],
  sample: Omit<BrowserErrorSample, 'count'>
) {
  const previous = samples.find(
    (entry) =>
      entry.stage === sample.stage &&
      entry.url === sample.url &&
      entry.message === sample.message &&
      entry.stack === sample.stack &&
      entry.digest === sample.digest
  )
  if (previous) previous.count += 1
  else if (samples.length < DIAGNOSTIC_LIMITS.samples) samples.push({ ...sample, count: 1 })
}

async function observeBrowserContext(observedContext: BrowserContext) {
  await observedContext.exposeBinding(
    'recordOrganizationSearchError',
    (_source, payload: unknown) => {
      const event = toRecord(payload)
      browserErrorEventCount += 1
      recordErrorSample(browserErrorEvents, {
        stage: currentCheck,
        url: truncate(toStringOrNull(event.url) ?? '', DIAGNOSTIC_LIMITS.text),
        message: truncate(toStringOrNull(event.message) ?? '', DIAGNOSTIC_LIMITS.text),
        stack: truncate(toStringOrNull(event.stack) ?? '', DIAGNOSTIC_LIMITS.stack),
        digest: toStringOrNull(event.digest)?.slice(0, DIAGNOSTIC_LIMITS.text) ?? null,
        templates: Array.isArray(event.templates)
          ? event.templates.slice(0, DIAGNOSTIC_LIMITS.templates).map((value: unknown) => {
              const template = toRecord(value)
              return {
                digest: toStringOrNull(template.digest)?.slice(0, DIAGNOSTIC_LIMITS.text) ?? null,
                message: toStringOrNull(template.message)?.slice(0, DIAGNOSTIC_LIMITS.text) ?? null,
              }
            })
          : [],
      })
    }
  )
  await observedContext.addInitScript((limits) => {
    const report = (
      window as typeof window & {
        recordOrganizationSearchError: (sample: unknown) => Promise<void>
      }
    ).recordOrganizationSearchError
    window.addEventListener('error', (event) => {
      const message: unknown = event.error?.message
      const stack: unknown = event.error?.stack
      const digest: unknown = event.error?.digest
      void report({
        url: location.href.slice(0, limits.text),
        message: (typeof message === 'string' ? message : event.message).slice(0, limits.text),
        stack: typeof stack === 'string' ? stack.slice(0, limits.stack) : '',
        digest: typeof digest === 'string' ? digest.slice(0, limits.text) : null,
        templates: Array.from(document.querySelectorAll('template[data-dgst], template[data-msg]'))
          .slice(0, limits.templates)
          .map((template) => ({
            digest: template.getAttribute('data-dgst')?.slice(0, limits.text) ?? null,
            message: template.getAttribute('data-msg')?.slice(0, limits.text) ?? null,
          })),
      }).catch(() => {})
    })
  }, DIAGNOSTIC_LIMITS)
  observedContext.on('page', (observedPage) => {
    observedPage.on('pageerror', (error) => {
      browserErrorCount += 1
      const message = truncate(error.message, DIAGNOSTIC_LIMITS.text)
      if (!browserErrors.includes(message) && browserErrors.length < DIAGNOSTIC_LIMITS.samples) {
        browserErrors.push(message)
      }
      recordErrorSample(browserErrorSamples, {
        stage: currentCheck,
        url: truncate(observedPage.url(), DIAGNOSTIC_LIMITS.text),
        message,
        stack: truncate(error.stack ?? '', DIAGNOSTIC_LIMITS.stack),
        digest: null,
        templates: [],
      })
    })
    observedPage.on('response', (response) => {
      if (
        response.request().resourceType() !== 'document' ||
        response.frame() !== observedPage.mainFrame() ||
        documentResponses.length >= DIAGNOSTIC_LIMITS.samples
      ) {
        return
      }
      const headers: Record<string, string> = {}
      for (const name of [
        'content-type',
        'cache-control',
        'x-nextjs-cache',
        'x-nextjs-prerender',
        'x-nextjs-stale-time',
        'x-nextjs-postponed',
        'x-matched-path',
      ]) {
        const value = response.headers()[name]
        if (value) headers[name] = truncate(value, DIAGNOSTIC_LIMITS.text)
      }
      documentResponses.push({
        stage: currentCheck,
        url: truncate(response.url(), DIAGNOSTIC_LIMITS.text),
        status: response.status(),
        headers,
      })
    })
  })
}

const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
await observeBrowserContext(context)
const page = await context.newPage()

async function capture(name: string, timeout = 10_000) {
  await page.screenshot({
    path: resolve(artifactDirectory, `${name}.png`),
    style: 'nextjs-portal { display: none; }',
    timeout,
  })
}

/** Runs one check and records it; a failure fails the run without hiding the checks after it. */
async function check(name: string, run: () => Promise<void>) {
  currentCheck = name
  const started = performance.now()
  try {
    await run()
    checks.push({ name, status: 'passed', durationMs: Math.round(performance.now() - started) })
    logger.info(`PASS ${name}`)
  } catch (error) {
    checks.push({
      name,
      status: 'failed',
      durationMs: Math.round(performance.now() - started),
      error: getErrorMessage(error),
    })
    process.exitCode = 1
    logger.error(`FAIL ${name}`, { error: getErrorMessage(error) })
    await capture(`failure-${checks.length}`, 5000).catch(() => {})
  }
}

const searchSamples = [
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
    content: 'Engineering validation is complete. The support handoff is still in progress.',
  },
].map((sample) => ({
  ...sample,
  knowledgeBaseId: 'preview-source',
  author: 'Taylor',
  sourceModifiedAt: '2026-10-28T18:30:00.000Z',
  chunkIndex: 0,
  similarity: 0.9,
}))

interface SearchFixture {
  requests: Record<string, unknown>[]
  /** While set, each search waits for it before it answers. */
  held: Promise<void> | undefined
  /** While true, each search answers 503. */
  unavailable: boolean
}

/**
 * Answers Sim Search with both sample documents from two connected accounts, recording what the
 * page sent. The member's real index holds nothing, so only this fixture can return results.
 */
async function withSearchFixture(run: (fixture: SearchFixture) => Promise<void>) {
  const fixture: SearchFixture = { requests: [], held: undefined, unavailable: false }
  const endpoint = appUrl('/api/knowledge/search')
  const searchBody = searchWorkspaceKnowledgeContract.body
  assert(searchBody)
  await page.route(endpoint, async (route) => {
    const body = searchBody.parse(route.request().postDataJSON())
    fixture.requests.push(body)
    await fixture.held
    if (fixture.unavailable) {
      await route.fulfill({ status: 503, json: { error: 'Search is temporarily unavailable' } })
      return
    }
    await route.fulfill({
      json: searchWorkspaceKnowledgeContract.response.schema.parse({
        success: true,
        data: {
          query: body.query,
          results: searchSamples,
          retrieval: { status: 'complete', timedOutLegs: [] },
          live: {
            backend: 'live',
            accounts: searchSamples.map((sample) => ({
              accountId: sample.documentId,
              provider: sample.connectorType,
              displayName: 'taylor@example.test',
              status: 'ok',
            })),
            guidance: '',
          },
        },
      }),
    })
  })
  try {
    await run(fixture)
  } finally {
    await page.unroute(endpoint)
  }
}

interface ScriptedAssistant {
  posts: Record<string, unknown>[]
  createdChatIds: string[]
  /** While set, each turn waits for it before it is admitted. */
  held: Promise<void> | undefined
  includeAdmissionHeader: boolean
}

/** Numbers every scripted turn across checks, so each response text is unique to its turn. */
let assistantTurnCount = 0
function assistantResponse(turn: number): string {
  return `Deterministic assistant response ${turn}.`
}

/**
 * Answers every chat turn with a persisted, deterministic response in the mode the page asked for,
 * recording what the page sent.
 */
async function withScriptedAssistant(run: (assistant: ScriptedAssistant) => Promise<void>) {
  const assistant: ScriptedAssistant = {
    posts: [],
    createdChatIds: [],
    held: undefined,
    includeAdmissionHeader: true,
  }
  const chatEndpoint = appUrl('/api/mothership/chat')
  await page.route(chatEndpoint, async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    const body = toRecord(route.request().postDataJSON())
    assistant.posts.push(body)
    assistantTurnCount += 1
    const turn = assistantTurnCount
    await assistant.held
    const chatId = toStringOrNull(body.chatId) ?? generateId()
    const streamId = toStringOrNull(body.userMessageId)
    assert(streamId)
    assistant.createdChatIds.push(chatId)
    const responseText = assistantResponse(turn)
    const requestId = generateId()
    await sql`insert into copilot_chats (id, user_id, organization_id, type, title, config)
      values (${chatId}, ${userId}, ${organizationId}, 'mothership', 'Navigation test', ${sql.json({ conversationMode: toStringOrNull(body.mode) })}) on conflict (id) do nothing`
    for (const message of [
      { id: streamId, role: 'user', content: String(body.message) },
      { id: generateId(), role: 'assistant', content: responseText },
    ]) {
      await sql`insert into copilot_messages (id, chat_id, message_id, role, stream_id, content, seq)
        values (${generateId()}, ${chatId}, ${message.id}, ${message.role}, ${streamId}, ${sql.json({ ...message, requestId, timestamp: new Date().toISOString() })}, (select coalesce(max(seq), 0) + 1 from copilot_messages where chat_id = ${chatId}))`
    }
    const base = { chatId, streamId, requestId }
    const events: CreateEventInput[] = [
      { ...base, cursor: '1', seq: 1, type: 'session', payload: { kind: 'chat', chatId } },
      {
        ...base,
        cursor: '2',
        seq: 2,
        type: 'text',
        payload: { channel: 'assistant', text: responseText, textOffset: 0 },
      },
      {
        ...base,
        cursor: '3',
        seq: 3,
        type: 'complete',
        payload: { status: 'complete', textLength: responseText.length },
      },
    ]
    await route.fulfill({
      status: 200,
      headers: {
        'content-type': 'text/event-stream',
        ...(assistant.includeAdmissionHeader ? { 'x-mothership-chat-id': chatId } : {}),
      },
      body: `${events.map((event) => `data: ${JSON.stringify(createEvent(event))}\n\n`).join('')}data: [DONE]\n\n`,
    })
  })
  try {
    await run(assistant)
  } finally {
    await page.unroute(chatEndpoint)
  }
}

async function verifyLegacyDraft(
  mode: 'agent' | 'assistant' | undefined,
  destination: 'agent' | 'assistant',
  existingDraft = false
) {
  const legacyContext = await browser.newContext()
  await observeBrowserContext(legacyContext)
  await legacyContext.addCookies(await context.cookies())
  const legacyPage = await legacyContext.newPage()
  const prefix = `${userId}:organization:${organizationId}:`
  const draftKey = `${prefix}${destination === 'assistant' ? 'search-assistant' : 'home'}`
  const attachment = {
    id: 'legacy-upload',
    key: `copilot/${userId}/legacy-note.txt`,
    filename: 'legacy-note.txt',
    media_type: 'text/plain',
    size: 68,
    path: `/api/files/serve/copilot/${userId}/legacy-note.txt`,
  }
  const expectedDraft = {
    text: existingDraft ? 'A newer destination draft' : 'An unsent question from before the move',
    fileAttachments: [
      existingDraft
        ? {
            ...attachment,
            id: 'new-upload',
            key: `copilot/${userId}/new-note.txt`,
            filename: 'new-note.txt',
            path: `/api/files/serve/copilot/${userId}/new-note.txt`,
          }
        : attachment,
    ],
  }
  await legacyPage.addInitScript(
    ({ prefix, draftKey, expectedDraft, attachment, existingDraft, mode, modeKey }) => {
      if (sessionStorage.getItem('legacy-draft-seeded')) return
      sessionStorage.setItem('legacy-draft-seeded', 'true')
      localStorage.setItem(
        'mothership-drafts:v1',
        JSON.stringify({
          version: 1,
          state: {
            drafts: {
              [`${prefix}new`]: {
                text: 'An unsent question from before the move',
                fileAttachments: [attachment],
              },
              ...(existingDraft ? { [draftKey]: expectedDraft } : {}),
            },
          },
        })
      )
      localStorage.setItem(
        'organization-chat-mode',
        JSON.stringify({ version: 2, state: { modes: mode ? { [modeKey]: mode } : {} } })
      )
    },
    {
      prefix,
      draftKey,
      expectedDraft,
      attachment,
      existingDraft,
      mode,
      modeKey: `${userId}:${organizationId}`,
    }
  )
  // A new Assistant conversation keeps its draft apart from Home's, which a new Build chat shares.
  const composerFor = (surface: 'agent' | 'assistant') =>
    surface === 'assistant' ? newAssistantComposer(legacyPage) : homeComposer(legacyPage)
  const urlFor = (surface: 'agent' | 'assistant') =>
    appUrl(surface === 'assistant' ? `${routes.newChat}?mode=assistant` : routes.home)
  try {
    await legacyPage.goto(urlFor(destination))
    const input = composerFor(destination)
    await expect(input).toHaveValue(expectedDraft.text)
    if (mode) {
      const other = destination === 'assistant' ? 'agent' : 'assistant'
      await legacyPage.goto(urlFor(other))
      await expect(composerFor(other)).toHaveValue('')
      await legacyPage.goto(urlFor(destination))
    }
    await expect(input).toHaveValue(expectedDraft.text)
    await input.fill('Continue the recovered draft')
    await legacyPage.reload()
    await expect(input).toHaveValue('Continue the recovered draft')
    const stored = await legacyPage.evaluate(() =>
      JSON.parse(localStorage.getItem('mothership-drafts:v1') ?? '{}')
    )
    const drafts = toRecord(toRecord(toRecord(stored).state).drafts)
    assert.deepEqual(toRecord(drafts[draftKey]).fileAttachments, expectedDraft.fileAttachments)
    assert.equal(drafts[`${prefix}new`], undefined)
  } finally {
    await legacyContext.close()
  }
}

/** The workspace entry stands in for where a member is sent: where it leads next is not this suite's. */
const isWorkspaceEntry = (url: URL) =>
  url.origin === baseUrl.origin && url.pathname === WORKSPACES_PATH
const stubWorkspaceEntry = (route: Route) =>
  route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><title>Workspace</title><p>Workspace entry</p>',
  })

/** The path a handled `redirect()` names in its digest, or null when the digest is no redirect. */
function redirectTarget(digest: string | null): string | null {
  const href = digest?.match(/^NEXT_REDIRECT;replace;([^;]+);307;$/)?.[1]
  return href ? new URL(href, baseUrl).pathname : null
}

try {
  await mkdir(artifactDirectory, { recursive: true })
  await sql.begin(async (tx) => {
    const email = `${userId}@organization-search-e2e.test`
    await tx`insert into "user" (id, name, email, normalized_email, email_verified, created_at, updated_at)
      values (${userId}, 'Taylor', ${email}, ${email}, true, now(), now())`
    await tx`insert into user_stats (id, user_id) values (${generateId()}, ${userId})`
    await tx`insert into organization (id, name, slug, created_at)
      values (${organizationId}, 'Acme', ${organizationId}, now()),
             (${otherOrganizationId}, 'Other organization', ${otherOrganizationId}, now())`
    await tx`insert into member (id, user_id, organization_id, role)
      values (${generateId()}, ${userId}, ${organizationId}, 'owner')`
    await tx`insert into session (id, token, user_id, expires_at, created_at, updated_at)
      values (${generateId()}, ${token}, ${userId}, now() + interval '1 day', now(), now())`
    for (const [id, mode, title, owner] of [
      [assistantId, 'assistant', 'Launch readiness', organizationId],
      [emptyAssistantId, 'assistant', 'Unanswered assistant question', organizationId],
      [agentId, 'agent', 'Prepare launch checklist', organizationId],
      [deniedChatId, 'assistant', 'Other organization history', otherOrganizationId],
    ] as const) {
      await tx`insert into copilot_chats (id, user_id, organization_id, type, title, config)
        values (${id}, ${userId}, ${owner}, 'mothership', ${title},
          ${tx.json({ conversationMode: mode })})`
    }
    for (const [seq, role, content] of [
      [1, 'user', question],
      [2, 'assistant', answer],
    ] as const) {
      const messageId = generateId()
      await tx`insert into copilot_messages (id, chat_id, message_id, role, content, seq)
        values (${generateId()}, ${assistantId}, ${messageId}, ${role},
          ${tx.json({ id: messageId, role, content, timestamp: new Date().toISOString() })}, ${seq})`
    }
  })
  await context.addCookies([
    {
      name: 'better-auth.session_token',
      value: encodeURIComponent(`${token}.${await makeSignature(token, authSecret)}`),
      url: baseUrl.origin,
      httpOnly: true,
      sameSite: 'Lax',
    },
  ])
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseUrl.origin })
  await check('Existing Assistant drafts move with their attachments and stay out of Home', () =>
    verifyLegacyDraft('assistant', 'assistant')
  )
  await check('Existing Home drafts and their attachments stay out of Assistant', () =>
    verifyLegacyDraft('agent', 'agent')
  )
  await check('A newer Assistant draft takes precedence over the legacy shared draft', () =>
    verifyLegacyDraft('assistant', 'assistant', true)
  )
  await check(
    'Home and a new Assistant chat keep separate drafts across navigation and reloads',
    async () => {
      const assistantUrl = appUrl(`${routes.newChat}?mode=assistant`)
      await page.goto(appUrl(routes.home))
      await waitUntilHydrated(page)
      await expect(homeComposer(page)).toHaveValue('')
      await homeComposer(page).fill('Prepare a launch checklist')
      await capture('home-desktop')
      await page.goto(assistantUrl)
      const assistantInput = newAssistantComposer(page)
      await expect(assistantInput).toHaveValue('')
      await assistantInput.fill('Summarize launch readiness')
      await page.goto(appUrl(routes.home))
      await expect(homeComposer(page)).toHaveValue('Prepare a launch checklist')
      await page.goto(assistantUrl)
      await expect(assistantInput).toHaveValue('Summarize launch readiness')
      await page.reload()
      await expect(assistantInput).toHaveValue('Summarize launch readiness')
      await page.goto(appUrl(routes.home))
      await expect(homeComposer(page)).toHaveValue('Prepare a launch checklist')
    }
  )
  await check(
    'Command K filters as the member types, and Enter searches only text nothing matches',
    async () => {
      const searches: Record<string, unknown>[] = []
      const recordSearch = (request: BrowserRequest) => {
        if (
          new URL(request.url()).pathname === '/api/knowledge/search' &&
          request.method() === 'POST'
        ) {
          searches.push(toRecord(request.postDataJSON()))
        }
      }
      page.on('request', recordSearch)
      try {
        await page.goto(appUrl(routes.home))
        const filtering = await openCommandK(page)
        await filtering.field.fill('readiness')
        await expect(
          filtering.palette
            .getByRole('group', { name: 'Chats' })
            .getByRole('option', { name: 'Launch readiness' })
        ).toBeVisible()
        // Enter on text an entry matches opens that entry; it never searches.
        await filtering.field.press('Enter')
        await expect(page).toHaveURL(appUrl(routes.chat(assistantId)))
        await expect(page.getByText(answer, { exact: true })).toBeVisible()
        assert.equal(searches.length, 0, 'Filtering the palette ran a search')

        await page.goto(appUrl(routes.home))
        const { palette, field } = await openCommandK(page)
        await field.fill('Launch notes')
        await expect(palette.getByText('No matching results', { exact: true })).toBeVisible()
        await expect(palette.getByRole('contentinfo')).toContainText('Search')
        assert.equal(searches.length, 0, 'Typing ran a search')
        const searched = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === '/api/knowledge/search' &&
            response.request().method() === 'POST'
        )
        const recorded = historyRecorded('query')
        await field.press('Enter')
        assert.equal((await searched).status(), 200)
        assert.deepEqual(
          searches.map((body) => [body.organizationId, body.workspaceId, body.query]),
          [[organizationId, undefined, 'Launch notes']]
        )
        assert.equal((await recorded).status(), 200)
        // The seeded member has connected no account, so nothing was searched.
        await expect(
          palette.getByText('No connected apps to search', { exact: true })
        ).toBeVisible()
        await capture('command-search-no-apps')
        const history = await readSearchHistory()
        assert(
          history.queries.some((entry) => entry.query === 'Launch notes'),
          'The search was not recorded in the member’s history'
        )
      } finally {
        page.off('request', recordSearch)
      }
    }
  )
  await check('Command K lists Sim Search results with Copy link, and opening one records it', () =>
    withSearchFixture(async (search) => {
      const releaseSearch = createDeferred<void>()
      search.held = releaseSearch.promise
      const sourcePages = 'https://*.example.test/**'
      await context.route(sourcePages, (route) =>
        route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Source</title>' })
      )
      try {
        await page.goto(appUrl(routes.home))
        const { palette, field } = await openCommandK(page)
        await field.fill('Launch status')
        const queryRecorded = historyRecorded('query')
        await field.press('Enter')
        await expect(palette.getByText('Searching…', { exact: true })).toBeVisible()
        releaseSearch.resolve()
        const results = palette.getByRole('group', { name: 'Results' })
        await expect(results.getByRole('option')).toHaveCount(2)
        assert.deepEqual(
          search.requests.map((body) => [body.organizationId, body.query]),
          [[organizationId, 'Launch status']]
        )
        assert.equal((await queryRecorded).status(), 200)
        await capture('command-search-results')

        await searchResult(palette, 'Launch readiness')
          .getByRole('button', { name: 'Copy link', exact: true })
          .click()
        await expect
          .poll(() => page.evaluate(() => navigator.clipboard.readText()))
          .toBe('https://wiki.example.test/launch')

        const opened = context.waitForEvent('page')
        const sourceRecorded = historyRecorded('source')
        await searchResult(palette, 'Launch brief').click()
        const sourcePage = await opened
        await sourcePage.waitForURL('https://docs.example.test/launch')
        await sourcePage.close()
        assert.equal((await sourceRecorded).status(), 200)
        const history = await readSearchHistory()
        assert(history.queries.some((entry) => entry.query === 'Launch status'))
        assert(
          history.sources.some(
            (source) =>
              source.url === 'https://docs.example.test/launch' && source.title === 'Launch brief'
          ),
          'The opened result was not recorded in the member’s history'
        )
        assert(
          !history.sources.some((source) => source.url === 'https://wiki.example.test/launch'),
          'Copying a link recorded it as viewed'
        )
      } finally {
        releaseSearch.resolve()
        await context.unroute(sourcePages)
      }
    })
  )
  await check('Command K reports a search that could not run, and Enter runs it again', () =>
    withSearchFixture(async (search) => {
      search.unavailable = true
      await page.goto(appUrl(routes.home))
      const { palette, field } = await openCommandK(page)
      await field.fill('Provider outage')
      await field.press('Enter')
      await expect(palette.getByText('Search couldn’t run', { exact: true })).toBeVisible()
      await capture('command-search-error')
      search.unavailable = false
      await field.press('Enter')
      await expect(searchResult(palette, 'Launch brief')).toBeVisible()
      await expect(palette.getByText('Search couldn’t run', { exact: true })).toHaveCount(0)
    })
  )
  await check(
    'Summarize on a Command K result starts a new Assistant chat about that one document',
    () =>
      withSearchFixture(() =>
        withScriptedAssistant(async (assistant) => {
          const releaseAdmission = createDeferred<void>()
          assistant.held = releaseAdmission.promise
          const turn = assistantTurnCount + 1
          try {
            await page.goto(appUrl(routes.home))
            const { palette, field } = await openCommandK(page)
            await field.fill('Launch summary')
            await field.press('Enter')
            await searchResult(palette, 'Launch brief')
              .getByRole('button', { name: 'Summarize', exact: true })
              .click()
            await expect(palette).toBeHidden()
            await expect(page).toHaveURL(
              (url) =>
                url.pathname === routes.newChat && url.searchParams.get('mode') === 'assistant'
            )
            await expect.poll(() => assistant.posts.length).toBe(1)
            const summary = assistant.posts[0]
            assert.equal(summary?.message, 'Summarize "Launch brief"')
            assert.equal(summary?.organizationId, organizationId)
            assert.equal(summary?.mode, 'assistant')
            assert.equal(summary?.assistantSearchLevel, 'fast')
            assert.deepEqual(toRecord(summary?.assistantSearch).documentIds, ['launch-brief'])
            releaseAdmission.resolve()
            // Once admitted the chat takes its own address, with nothing of the search behind it.
            await expect(page).toHaveURL((url) => isAssistantChat(url, assistant.createdChatIds[0]))
            await expect(page.getByText(assistantResponse(turn), { exact: true })).toBeVisible()
            await capture('command-summarize-assistant')
          } finally {
            releaseAdmission.resolve()
          }
        })
      )
  )
  await check(
    'Research on Home starts an Assistant chat, which keeps its mode at its own address',
    () =>
      withScriptedAssistant(async (assistant) => {
        const releaseAdmission = createDeferred<void>()
        assistant.held = releaseAdmission.promise
        const first = assistantTurnCount + 1
        const research = 'Which launch owners still need to reply?'
        try {
          await page.goto(appUrl(routes.home))
          await waitUntilHydrated(page)
          await page
            .getByRole('main')
            .getByRole('group', { name: 'Mode' })
            .getByRole('radio', { name: 'Research', exact: true })
            .check()
          const composer = newAssistantComposer(page)
          await composer.fill(research)
          await composer.press('Enter')
          await expect(page).toHaveURL(
            (url) => url.pathname === routes.newChat && url.searchParams.get('mode') === 'assistant'
          )
          await expect.poll(() => assistant.posts.length).toBe(1)
          assert.equal(assistant.posts[0]?.message, research)
          assert.equal(assistant.posts[0]?.mode, 'assistant')
          releaseAdmission.resolve()
          await expect(page).toHaveURL((url) => isAssistantChat(url, assistant.createdChatIds[0]))
          await expect(page.getByText(assistantResponse(first), { exact: true })).toBeVisible()
        } finally {
          releaseAdmission.resolve()
        }
        const admittedChatId = assistant.createdChatIds[0]
        assert(admittedChatId, 'The admitted conversation has an id')
        // Its address asks for no mode: the chat route reads the one the chat was stored with.
        await page.reload()
        await expect(page.getByText(assistantResponse(first), { exact: true })).toBeVisible()
        const followUp = assistantComposer(page)
        await followUp.fill('Who signs off on the launch?')
        await followUp.press('Enter')
        await expect.poll(() => assistant.posts.length).toBe(2)
        assert.equal(assistant.posts[1]?.chatId, admittedChatId)
        assert.equal(assistant.posts[1]?.mode, 'assistant')
        await expect(page.getByText(assistantResponse(first + 1), { exact: true })).toBeVisible()
        await expect(page).toHaveURL(appUrl(routes.chat(admittedChatId)))
      })
  )
  await check(
    'A new Assistant chat admitted without its id header takes its address from the stream',
    () =>
      withScriptedAssistant(async (assistant) => {
        assistant.includeAdmissionHeader = false
        await page.goto(appUrl(`${routes.newChat}?mode=assistant`))
        const composer = newAssistantComposer(page)
        await composer.fill('Admit a conversation without its header')
        await composer.press('Enter')
        await expect.poll(() => assistant.posts.length).toBe(1)
        assert.equal(assistant.posts[0]?.mode, 'assistant')
        assert.equal(assistant.posts[0]?.createNewChat, true)
        // The response names the chat only in its stream's session event.
        await expect(page).toHaveURL((url) => isAssistantChat(url, assistant.createdChatIds[0]))
      })
  )
  await check('A chat opens in its stored mode, whatever its address asks', async () => {
    await page.goto(appUrl(routes.chat(emptyAssistantId)))
    await expect(newAssistantComposer(page)).toBeVisible()
    await expect(homeComposer(page)).toHaveCount(0)
    await page.goto(appUrl(`${routes.chat(agentId)}?mode=assistant`))
    await expect(homeComposer(page)).toBeVisible()
    await expect(newAssistantComposer(page)).toHaveCount(0)
  })
  await check(STAGES.bookmark, async () => {
    const oldChatPath = `${routes.root}/search/chat/${assistantId}`
    for (const [path, expected] of [
      [oldChatPath, routes.chat(assistantId)],
      [`${routes.root}/search?q=Launch`, `${routes.home}?q=Launch`],
    ] as const) {
      const response = await page.request.get(appUrl(path), { maxRedirects: 0 })
      assert.equal(response.status(), 308, `${path} must redirect permanently`)
      const location = new URL(response.headers().location ?? '', baseUrl)
      assert.equal(`${location.pathname}${location.search}`, expected)
    }
    await page.goto(appUrl(oldChatPath))
    await expect(page).toHaveURL(appUrl(routes.chat(assistantId)))
    await expect(page.getByText(answer, { exact: true })).toBeVisible()
    await expect(sidebar(page).getByRole('link', { name: 'Launch readiness' })).toHaveAttribute(
      'href',
      routes.chat(assistantId)
    )
  })
  await check(STAGES.denied, async () => {
    const documentResponse = await page.goto(appUrl(routes.chat(deniedChatId)))
    assert(documentResponse, 'The denied chat navigation must return a document')
    const html = await documentResponse.text()
    deniedDocument = {
      url: documentResponse.url(),
      status: documentResponse.status(),
      bytes: new TextEncoder().encode(html).byteLength,
      suspenseTemplates: (html.match(/<template\b[^>]*>/g) ?? [])
        .slice(0, DIAGNOSTIC_LIMITS.templates)
        .map((tag) => truncate(tag, DIAGNOSTIC_LIMITS.text)),
      suspenseMarkers: (html.match(/<!--\/?\$[^>]*-->/g) ?? [])
        .slice(0, DIAGNOSTIC_LIMITS.samples)
        .map((marker) => truncate(marker, DIAGNOSTIC_LIMITS.text)),
      suspenseInstructions: (html.match(/\$(?:RX|RC)\([^<]*?\)/g) ?? [])
        .slice(0, DIAGNOSTIC_LIMITS.templates)
        .map((instruction) => truncate(instruction, DIAGNOSTIC_LIMITS.text)),
      robots: (html.match(/<meta\b[^>]*>/g) ?? [])
        .filter((tag) => /name=["']robots["']/.test(tag))
        .slice(0, DIAGNOSTIC_LIMITS.templates)
        .map((tag) => truncate(tag, DIAGNOSTIC_LIMITS.text)),
    }
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible()
    const response = await page.request.get(appUrl(`/api/mothership/chats/${deniedChatId}`))
    assert.equal(response.status(), 404)
    // Neither the document nor the payload a client navigation reads carries the other
    // organization's chat. Its id is the requested path, so the router state names it.
    const payload = await (
      await page.request.get(appUrl(routes.chat(deniedChatId)), { headers: { RSC: '1' } })
    ).text()
    for (const [source, body] of [
      ['document', html],
      ['RSC payload', payload],
    ] as const) {
      assert(!body.includes('Other organization history'), `The ${source} disclosed the chat title`)
      assert(!body.includes(otherOrganizationId), `The ${source} disclosed the other organization`)
    }
  })
  await check(STAGES.streamedDenied, async () => {
    const releaseScripts = createDeferred<void>()
    const scripts = '**/_next/static/**/*.js'
    await page.route(scripts, async (route) => {
      await releaseScripts.promise
      await route.continue()
    })
    try {
      const response = await page.goto(appUrl(routes.chat(deniedChatId)), {
        waitUntil: 'commit',
      })
      assert(response, 'The denied chat navigation must return a document')
      await response.body()
    } finally {
      releaseScripts.resolve()
      await page.unrouteAll({ behavior: 'wait' })
    }
    await page.waitForLoadState()
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible()
    // React reports the denied boundary's recovery as it hydrates it, so the page is hydrated
    // before Return home: a press on server markup is lost, and the report would name Home's URL.
    await waitUntilHydrated(page)
    await page.getByRole('button', { name: 'Return home', exact: true }).click()
    await expect(page).toHaveURL(appUrl(routes.home))
    await expect(homeComposer(page)).toBeVisible()
  })
  await check('An Assistant answer links each source it cites from its retrieval', async () => {
    const citedChatId = generateId()
    const citedAnswer =
      'The checklist is complete, with final owner sign-off due Friday. <source>{"id":"document:launch-brief"}</source>\n\nThe support handoff is still in progress. <source>{"id":"document:launch-readiness"}</source>'
    await sql`insert into copilot_chats (id, user_id, organization_id, type, title, config)
      values (${citedChatId}, ${userId}, ${organizationId}, 'mothership', 'Cited launch update', ${sql.json({ conversationMode: 'assistant' })})`
    for (const [seq, role, content] of [
      [1, 'user', question],
      [2, 'assistant', citedAnswer],
    ] as const) {
      const id = generateId()
      const contentBlocks =
        role === 'assistant'
          ? [
              {
                type: 'tool',
                phase: 'call',
                toolCall: {
                  id: 'preview-retrieval',
                  name: 'search_workspace',
                  state: 'success',
                  result: {
                    success: true,
                    output: {
                      success: true,
                      data: {
                        results: searchSamples.map((sample) => ({
                          ...sample,
                          citationId: `document:${sample.documentId}`,
                          citationUrl: sample.sourceUrl,
                        })),
                      },
                    },
                  },
                },
              },
              { type: 'text', channel: 'final', content },
            ]
          : undefined
      await sql`insert into copilot_messages (id, chat_id, message_id, role, content, seq)
        values (${generateId()}, ${citedChatId}, ${id}, ${role}, ${sql.json({ id, role, content, contentBlocks, timestamp: new Date().toISOString() })}, ${seq})`
    }
    await page.goto(appUrl(routes.chat(citedChatId)))
    const thread = page.getByRole('main')
    for (const sample of searchSamples) {
      await expect(thread.getByRole('link', { name: sample.documentName })).toHaveAttribute(
        'href',
        sample.sourceUrl
      )
    }
    await capture('assistant-cited-answer')
  })
  const restrictedGroupId = generateId()
  await check(STAGES.noWorkspaceCreation, async () => {
    // Chat follows the permission group's `copilot.use`, never workspace creation.
    await sql`insert into permission_group (id, organization_id, name, config, created_by, is_default)
      values (${restrictedGroupId}, ${organizationId}, 'No workspace creation',
        ${sql.json({ disableWorkspaceCreation: true })}, ${userId}, true)`
    await page.goto(appUrl(routes.home))
    await expect(homeComposer(page)).toBeVisible()
    assert.equal(new URL(page.url()).pathname, routes.home)
    await page.goto(appUrl(routes.chat(agentId)))
    await expect(page).toHaveURL((url) => url.pathname === routes.chat(agentId))
    await page.goto(appUrl(routes.chat(assistantId)))
    await expect(page.getByText(answer, { exact: true })).toBeVisible()
  })
  await check('A member who may not create workspaces recovers legacy drafts on Home', () =>
    verifyLegacyDraft(undefined, 'agent')
  )
  await check(STAGES.noChat, async () => {
    await sql`update permission_group set config = ${sql.json({ hideCopilot: true })}
      where id = ${restrictedGroupId}`
    const surfaceResponse = await page.request.get(appUrl('/api/organizations/surface'), {
      params: { organizationId },
    })
    assert.equal(surfaceResponse.status(), 200, await surfaceResponse.text())
    const surface = getOrganizationSurfaceContract.response.schema.parse(
      await surfaceResponse.json()
    )
    assert.equal(surface.mothershipAvailable, false, 'The permission group still grants chat')
    // The organization root opens People, then Sim links, then the member's workspace.
    const landing = surface.navFlags.people
      ? routes.people
      : surface.navFlags.simLinks
        ? routes.simLinks
        : WORKSPACES_PATH
    noChatLanding = landing
    await page.route(isWorkspaceEntry, stubWorkspaceEntry)
    try {
      for (const path of CHATLESS_PATHS) {
        await page.goto(appUrl(path))
        await expect(page).toHaveURL((url) => url.pathname === WORKSPACES_PATH)
      }
      await page.goto(appUrl(routes.root))
      await expect(page).toHaveURL((url) => url.pathname === landing)
    } finally {
      await page.unroute(isWorkspaceEntry, stubWorkspaceEntry)
    }
  })
  await check('A member without chat still searches from Command K, with no Summarize', () =>
    withSearchFixture(async () => {
      // Settings stays reachable whatever the member's landing, and carries the shell's Command K.
      await page.goto(appUrl(routes.settingsSection('general')))
      const { palette, field } = await openCommandK(page)
      await field.fill('Launch status')
      await field.press('Enter')
      const result = searchResult(palette, 'Launch brief')
      await expect(result.getByRole('button', { name: 'Copy link', exact: true })).toBeVisible()
      await expect(result.getByRole('button', { name: 'Summarize', exact: true })).toHaveCount(0)
    })
  )
  await check(
    'Admins allow apps by name, and Search MCP setup offers only those apps',
    async () => {
      const [group] = await sql<{ id: string }[]>`update permission_group
        set config = ${sql.json({ disableWorkspaceCreation: true, allowedOAuthApps: ['claude', 'command-line'] })}
        where organization_id = ${organizationId} and is_default returning id`
      assert(group, 'The default group was not created')

      await page.goto(appUrl(routes.settingsSection('search-mcp')))
      const picker = page.getByRole('combobox', { name: 'MCP app', exact: true })
      await expect(picker).toContainText('Claude')
      await picker.click()
      await expect(page.getByRole('option')).toHaveText([
        'Claude',
        'Codex',
        'Claude Code',
        'Gemini CLI',
        'GitHub Copilot CLI',
        'OpenCode',
        'Kiro CLI',
        'Devin CLI',
      ])
      await capture('search-mcp-allowed-apps')
      await page.keyboard.press('Escape')

      await page.goto(
        appUrl(
          `${routes.settingsSection('access-control')}?group-id=${group.id}&group-tab=platform`
        )
      )
      // OAuth App Access holds its app list in an Apps disclosure.
      await page.locator('summary', { hasText: /^Apps$/ }).click()
      const claude = page.getByRole('checkbox', { name: 'Claude', exact: true })
      const commandLine = page.getByRole('checkbox', { name: 'Command-line apps', exact: true })
      const cursor = page.getByRole('checkbox', { name: 'Cursor', exact: true })
      await expect(claude).toBeChecked()
      await expect(commandLine).toBeChecked()
      await expect(cursor).not.toBeChecked()
      await cursor.scrollIntoViewIfNeeded()
      await capture('access-control-allowed-apps')
      await cursor.click()
      await expect(cursor).toBeChecked()
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await expect
        .poll(async () => {
          const [row] = await sql<{ config: { allowedOAuthApps?: string[] } }[]>`
            select config from permission_group where id = ${group.id}`
          return row?.config.allowedOAuthApps
        })
        .toEqual(['claude', 'command-line', 'cursor'])
    }
  )
  await check('The UI completes without unexpected browser runtime errors', async () => {
    // Server redirects inside a streamed page surface as a handled React error on the client.
    const handledRedirects = [
      ...CHATLESS_PATHS.map((from) => ({ stage: STAGES.noChat, from, to: WORKSPACES_PATH })),
      ...(noChatLanding ? [{ stage: STAGES.noChat, from: routes.root, to: noChatLanding }] : []),
    ]
    const handledRedirectCount = () =>
      browserErrorEvents.reduce(
        (count, event) =>
          event.message.startsWith('Minified React error #419;') &&
          handledRedirects.some(
            (redirect) =>
              event.stage === redirect.stage &&
              event.url === appUrl(redirect.from) &&
              redirectTarget(event.digest) === redirect.to
          )
            ? count + event.count
            : count,
        0
      )
    await expect.poll(() => browserErrorEventCount - handledRedirectCount()).toBe(browserErrorCount)
    const deniedStages: string[] = [STAGES.denied, STAGES.streamedDenied]
    const deniedRecoveries = browserErrorEvents.filter(
      (event) =>
        event.digest === 'NEXT_HTTP_ERROR_FALLBACK;404' &&
        event.url === appUrl(routes.chat(deniedChatId)) &&
        deniedStages.includes(event.stage)
    )
    const recoveryCount = deniedRecoveries.reduce((total, event) => total + event.count, 0)
    assert.equal(
      browserErrorEventCount,
      recoveryCount + handledRedirectCount(),
      'Unexpected browser error events'
    )
    assert.equal(browserErrorCount, recoveryCount, 'Unexpected browser runtime errors')
    for (const sample of browserErrorSamples) {
      const matchedCount = deniedRecoveries
        .filter(
          (event) =>
            event.stage === sample.stage &&
            event.url === sample.url &&
            event.message === sample.message
        )
        .reduce((total, event) => total + event.count, 0)
      assert.equal(sample.count, matchedCount, `Unexpected browser error: ${sample.message}`)
    }
  })
} catch (error) {
  logger.error('Organization Search E2E failed', { error: getErrorMessage(error) })
  process.exitCode = 1
  await capture('failure', 5000).catch(() => {})
} finally {
  currentCheck = 'Teardown'
  for (const [name, cleanup] of [
    ['Browser cleanup', () => browser.close()],
    [
      'Fixture cleanup',
      async () => {
        await sql.begin(async (tx) => {
          await tx`delete from workspace where owner_id = ${userId}`
          await tx`delete from project where owner_id = ${userId}`
          await tx`delete from organization where id in (${organizationId}, ${otherOrganizationId})`
          await tx`delete from "user" where id = ${userId}`
        })
      },
    ],
    ['Database connection cleanup', () => sql.end({ timeout: 5 })],
  ] as const) {
    const started = performance.now()
    try {
      await cleanup()
    } catch (error) {
      checks.push({
        name,
        status: 'failed',
        durationMs: Math.round(performance.now() - started),
        error: getErrorMessage(error),
      })
      process.exitCode = 1
    }
  }
  await mkdir(dirname(reportPath), { recursive: true })
  await writeFile(
    reportPath,
    JSON.stringify(
      {
        checks,
        browserErrors,
        browserErrorCount,
        browserErrorSamples,
        browserErrorEventCount,
        browserErrorEvents,
        documentResponses,
        deniedDocument,
        artifactDirectory,
      },
      null,
      2
    )
  )
}
