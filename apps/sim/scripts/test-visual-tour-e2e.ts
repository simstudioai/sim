import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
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
import Redis from 'ioredis'
import JSZip from 'jszip'
import postgres from 'postgres'
import { searchWorkspaceKnowledgeContract } from '@/lib/api/contracts/knowledge/search'
import { discoverMcpToolsContract } from '@/lib/api/contracts/mcp'
import { configureSecretSourceContract } from '@/lib/api/contracts/organization-secrets'
import {
  v2ApplyWorkflowOperationsContract,
  v2CreateWorkflowContract,
} from '@/lib/api/contracts/v2/workflows'
import { createWorkspaceFileContract } from '@/lib/api/contracts/workspace-files'
import { getCredentialGroupProviderId } from '@/lib/credential-groups/providers'
import {
  getChatResourceSelectionId,
  type MothershipResource,
} from '@/lib/mothership/resources/types'
import { nKeysBetween } from '@/lib/table/order-key'
import { LIGHT_MODE_SEGMENTS } from '@/app/_shell/providers/theme-provider'
import { TABLE_LIST_STALE_TIME } from '@/hooks/queries/utils/table-keys'
import { requestOnOwnConnection } from '@/scripts/e2e-api-request'

/**
 * A screenshot tour of every major surface, in light and dark, for visual review, and a smoke test
 * that each one renders: no error boundary, no 5xx response and no uncaught page error. It seeds one
 * organization with a workspace whose lists are not empty, signs in as its owner (also a workspace
 * admin and a platform admin, so Admin shows), and writes `<area>-<page>-<theme>-<width>.png` beside
 * the report. The public pages are required too: a deployed chat, a shared file and an invite signed
 * out, and a paused run's resume page and the meeting window signed in. A page the deployment does
 * not offer is recorded as skipped, with the reason. The auth and public pages are required in dark
 * as well: each must render the lane's theme, except the chat, file and resume pages, which
 * `ThemeProvider` pins light.
 *
 * Every capture waits for the loaded page: the app shell mounted with no full-screen splash, no
 * loading line, skeleton or busy region left, the network quiet, fonts loaded and the DOM still.
 * A signed-in page must also hold its realtime connection, with no "Reconnecting…" notification,
 * so the tour refills each person's socket-token bucket in Redis before every page load.
 * A page that never gets there fails with what it was still showing. The run exits non-zero when a
 * required page fails, breaks, or is skipped because the time budget ran out; an optional page the
 * deployment does not offer is a skip with its reason.
 *
 *   VISUAL_TOUR_E2E_BASE_URL=http://127.0.0.1:3034 \
 *   VISUAL_TOUR_E2E_DATABASE_URL=postgres://…/sim_test \
 *   VISUAL_TOUR_E2E_AUTH_SECRET=… \
 *   VISUAL_TOUR_E2E_REDIS_URL=redis://127.0.0.1:6379 \
 *   VISUAL_TOUR_E2E_REPORT_PATH=/tmp/visual-tour-ui-report.json \
 *   bun --no-env-file scripts/test-visual-tour-e2e.ts
 *
 * The pages tour also captures every list page empty, as the owner of an organization and a
 * workspace with nothing in them, and the record pages (a knowledge base, a document with and
 * without chunks, a table without rows, a Files folder with and without a file, a meeting),
 * account settings, the Desktop and Browser settings in a lane that opens every page as Sim
 * Desktop does, and the workflow editor's states (a block in the Editor tab, the block and canvas
 * menus, Variables, the test chat, the deploy dialog, the terminal after a run, and the canvas and
 * its panel on a phone). It adds, as optional captures, the log details panel and its trace, the
 * sidebar's menus and collapsed rail, more dialogs, the auth pages past sign-in, and the deployed
 * chat and invite on a phone. Captures are named `<area>-<page>-<state>-<theme>-<width>`.
 *
 * The chat's own states are captured too: a stopped turn, a failed turn, sources, an attached
 * image, an open question card, the usage-limit card, Jump to latest on a long thread, the
 * working line and a queued message (the send held open), the agent turn's activity collapsed and
 * expanded, and, in the desktop lane, the agent browser and terminal beside a chat, played by a
 * stand-in desktop bridge.
 *
 * It also opens the chat resource panel in Home chat and organization chat with each kind of tab
 * (workflow, table, every file viewer, knowledge base, folder, log, test), expanded, closed, its +
 * menu, loading, failed, missing records, a record out of reach and long titles, at 1440, at
 * 1024 (the sidebar folds for the split) and on a phone; the deployed chat with its owner's logo, each sign-in
 * gate and switched off; the deploy dialog's tabs and the editor panel's other tabs; the sidebar's
 * and each list's row menus; and the pages only a link or another app opens, wherever they land.
 *
 * VISUAL_TOUR_E2E_BUDGET_MS (default 16 minutes, 10 for the stress tour) bounds the tour; pages past
 * it are skipped, which fails the run for a required page.
 *
 * VISUAL_TOUR_E2E_SUITE=stress runs the stress tour instead: the core pages at 390, 768 and 2560 px,
 * at 200% zoom and in forced colors; a "lots of data" workspace (250 logs, 150 tables, knowledge
 * bases, files, chats and secrets, 120 teammates, members and API keys, a 300-row table, a
 * 200-document knowledge base and a 200-chunk document) at 390, 768, 1440 and 2560 px, with awkward
 * names (an 80-character word, emoji, Arabic and Hebrew, HTML-like text, an empty name); each page's
 * main read failing (the load-failure notification shows and no "No … yet" line paints) and held
 * open (its loading state); the empty pages on a phone; a huge answer and a 40-turn chat; a
 * read-only workspace member, a plain organization member and a person in no organization; every
 * dialog, a toast stack, menus, a long searchable dropdown, a date picker, a tooltip, and keyboard
 * focus in the settings card frame. Captures are named with the variant after the width.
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
/** The app's Redis, where the tour refills the socket-token buckets it would otherwise drain. */
const redisUrl = new URL(requiredEnvironment('VISUAL_TOUR_E2E_REDIS_URL'))
assert(['localhost', '127.0.0.1', '[::1]'].includes(redisUrl.hostname), 'Use a local Redis')
assert(['redis:', 'rediss:'].includes(redisUrl.protocol), 'Expected a Redis URL')
const reportPath = resolve(requiredEnvironment('VISUAL_TOUR_E2E_REPORT_PATH'))
const artifactDirectory = `${reportPath}.artifacts`
const suite = process.env.VISUAL_TOUR_E2E_SUITE ?? 'pages'
assert(suite === 'pages' || suite === 'stress', 'VISUAL_TOUR_E2E_SUITE must be pages or stress')
const budgetMs = Number(
  process.env.VISUAL_TOUR_E2E_BUDGET_MS ?? (suite === 'stress' ? 10 : 16) * 60_000
)
assert(Number.isFinite(budgetMs) && budgetMs > 0, 'VISUAL_TOUR_E2E_BUDGET_MS must be positive')
const deadline = Date.now() + budgetMs

const sql = postgres(databaseUrl.toString(), { max: 4 })
const redis = new Redis(redisUrl.toString(), { maxRetriesPerRequest: 2 })
const ownerId = generateId()
const teammateIds = [generateId(), generateId()]
const organizationId = generateId()
const workspaceId = generateId()
const workflowIds = [generateId(), generateId(), generateId()]
const snapshotId = generateId()
const tableIds = [generateId(), generateId()]
const knowledgeBaseId = generateId()
/** A second knowledge base, with a tag and a tagged document, for the two tag modals. */
const taggedKnowledgeBaseId = generateId()
/** The tagged knowledge base's Notion source, with one finished sync, for its details History. */
const notionConnectorId = generateId()
const workspaceChatId = generateId()
const markdownChatId = generateId()
const organizationAgentChatId = generateId()
const organizationAssistantChatId = generateId()
const sessionToken = generateShortId()
/** Keeps the organization slug and fixture emails unique per run, in the domain only. */
const organizationSlug = `northwind-${generateShortId(6, 'abcdefghijklmnopqrstuvwxyz0123456789')}`
const fixtureDomain = `${organizationSlug}.test`
/** A pending invite to the workspace, so Teammates has a row to Revoke. */
const pendingInviteEmail = `pending.invite@${fixtureDomain}`
const personalKey = `sk-sim-visual-tour-${generateId()}`
const workspaceKeyName = 'Production deploys'
const LONG_NAME =
  'Quarterly revenue reconciliation across every regional subsidiary and its intercompany ledgers, with a deliberately long name'
const ws = `/workspace/${workspaceId}`
const org = `/o/${organizationId}`
const teammateMemberIds = [generateId(), generateId()]
const ownerMemberId = generateId()
/** A connected MCP server whose tools {@link routeMcpDiscovery} answers for. */
const MCP_SERVER = {
  id: generateId(),
  name: 'Northwind tracker',
  tools: ['create_issue', 'search_issues', 'update_issue'],
}
/** One row each on Recently deleted, Published MCP servers, Sandboxes and Forks marks them loaded. */
const DELETED_WORKFLOW_NAME = 'Legacy invoice sync'
/** The organization's Recently deleted lists only its own chats, so it gets one of those. */
const DELETED_ORGANIZATION_CHAT_TITLE = 'Vendor shortlist'
const PUBLISHED_MCP_SERVER_NAME = 'Support tools'
/** The name the meeting's owner gave a voice on the other people's track. */
const MEETING_SPEAKER_NAME = 'Jordan Lee'
/** A table with a workflow column, whose rows each carry a Run button. */
const WORKFLOW_TABLE_NAME = 'Lead scoring'
const workflowTableId = generateId()
/** A meeting in the organization's Recently deleted, under its Meetings tab. */
const DELETED_MEETING_TITLE = 'Budget sync'
/** Organization settings records the app seeds, so their pages show a row. */
const ORGANIZATION_KEY_NAME = 'Directory sync'
const PERMISSION_GROUP_NAME = 'Contractors'
const DATA_DRAIN_NAME = 'Audit log archive'
const SANDBOX_NAME = 'data-science'
const WORKSPACE_NAME = 'Northwind operations'
const FORK_NAME = 'Northwind operations staging'
/** The workspace's own skill, listed beside the built-in ones every workspace has. */
const SKILL_NAME = 'triage-ticket'
/** The workspace's Slack connection, listed under Integrations → Connected. */
const SLACK_CONNECTION_NAME = 'Northwind Slack'
/** The viewer's own Google Drive account on Organization › Connect. */
const ORGANIZATION_DRIVE_ACCOUNT = 'avery.chen@northwind-drive.test'
/** The connected-accounts group's public link id, whose Connect page the owner has already used. */
const credentialGroupPublicId = generateId()
const CUSTOM_BLOCK_NAME = 'Enrich account'
const publicChatIdentifier = `visual-tour-${generateId()}`
const publicChatWelcome = 'Hi, I can answer questions about Northwind orders.'
/** The deployed chat's other faces: an owner's logo, each sign-in gate, and switched off. */
const deployedChatIdentifiers = {
  branded: `${publicChatIdentifier}-branded`,
  password: `${publicChatIdentifier}-password`,
  email: `${publicChatIdentifier}-email`,
  sso: `${publicChatIdentifier}-sso`,
  off: `${publicChatIdentifier}-off`,
} as const
/**
 * Chats whose resource panel the pages tour opens: one tab of every kind, long titles, records
 * that no longer exist, and an organization chat over the workspace's records.
 */
const resourceChatIds = {
  every: generateId(),
  longTitles: generateId(),
  missing: generateId(),
  organization: generateId(),
}
/** Workspace chats with one transcript state each, seeded by {@link seedChatStates}. */
const stateChatIds = {
  stopped: generateId(),
  failed: generateId(),
  sources: generateId(),
  image: generateId(),
  question: generateId(),
  usage: generateId(),
  long: generateId(),
  live: generateId(),
  desktop: generateId(),
}
const FAILED_TURN_ERROR = 'The CRM connection timed out after 30 seconds.'
const SOURCES_ANSWER_START = 'Annual plans can be refunded within 30 days of purchase.'
const IMAGE_QUESTION = 'Does this logo work on a dark background?'
const QUESTION_PROMPT = 'Where should the report go?'
const USAGE_LIMIT_MESSAGE = "You have used all of this month's credits."
const LONG_THREAD_LAST_QUESTION = 'Which launch risks are still open? (part 6)'
const LIVE_CHAT_ANSWER = 'The launch checklist is on track for Friday.'
const DESKTOP_CHAT_ANSWER = 'Running the build in a terminal and opening the docs in the browser.'
/** A workflow folder holding one workflow, for the panel's folder tab and the sidebar's folder row. */
const workflowFolderId = generateId()
const WORKFLOW_FOLDER_NAME = 'Finance automations'
const FOLDER_WORKFLOW_NAME = 'Quarterly close'
const fileShareToken = generateShortId()
/** A plain-text file the pages tour opens in the source editor, set once seeding creates it. */
let textFileId: string | undefined
const textFileName = 'rollout-notes.txt'
const meetingId = generateId()
const pausedExecutionId = generateId()
/** The newest seeded run, whose log carries {@link tracedSpans} for the details panel's Trace tab. */
const tracedExecutionId = generateId()
/** The seeded failed run, whose log details open on its error card. */
const failedExecutionId = generateId()
const FAILED_RUN_ERROR = 'The Score ticket block timed out after 30 seconds.'
const invitationId = generateId()
/** The other organization whose invitation the owner opens. */
const invitingOrganizationId = generateId()
/** Contoso's owner, who sent the invitation: a user belongs to one organization, so not a teammate. */
const inviterId = generateId()
const invitationToken = generateShortId()
/** The shared markdown file, uploaded through the app in {@link seedThroughApp}. */
let sharedFileId: string | undefined
/**
 * A PDF, a Word document and an image the pages tour opens in their viewers, and a CSV and a
 * source file its chat panel opens, set once seeded.
 */
const viewerFileIds: Partial<Record<'pdf' | 'docx' | 'image' | 'csv' | 'code', string>> = {}
/** The text every seeded document carries, so Find has something to match. */
const VIEWER_FIND_TEXT = 'renewal'
/** The workflow test the pages tour opens, created through the app in {@link seedThroughApp}. */
const WORKFLOW_TEST_NAME = 'billing-routing'
const WORKFLOW_TEST_TITLE = 'Billing routing'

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

/**
 * Every element the shared prose stylesheet types, in one answer and one shared file: the chat,
 * the Files viewer and the public file page each render it. The raw HTML checks the sanitized
 * raw pipeline the chats share. Images are left out so no capture waits on a remote fetch.
 */
const MARKDOWN_SAMPLE = [
  '# Release notes',
  '',
  'Body text with **bold**, *italic*, ~~struck~~, `inline code` and a [link](https://example.test/docs).',
  '',
  '## Lists',
  '',
  '- Bulleted item',
  '  - Nested item',
  '- Second item',
  '',
  '1. Numbered step',
  '2. Second step',
  '',
  '- [x] Done task',
  '- [ ] Open task',
  '',
  '### Quote, code and table',
  '',
  '> A quote in primary ink, with no auto quotes.',
  '',
  '```ts',
  "export const rollout = { flag: 'new-onboarding', percent: 10 }",
  '```',
  '',
  '```py',
  'def rollout(percent: int) -> str:',
  "    return f'{percent}%'",
  '```',
  '',
  '| Workstream | Owner | Status |',
  '| --- | --- | --- |',
  '| Engineering | Priya Raman | On track |',
  '| Support | Sam Okafor | At risk |',
  '',
  '---',
  '',
  'Raw HTML: <b>bold</b> and a line<br>break.',
  '',
  'Markdown sample complete.',
].join('\n')
const MARKDOWN_SAMPLE_END = 'Markdown sample complete.'
/** The sample's last two paragraphs, whose gap shows the prose block rhythm survived the cascade. */
const MARKDOWN_SAMPLE_PARAGRAPHS = ['Raw HTML:', MARKDOWN_SAMPLE_END] as const

/** A meeting summary shared with the member, who reads it rendered rather than in the editor. */
const MEETING_SUMMARY_BODY = [
  '## Decisions',
  '',
  'The rollout starts on Monday at 10% and reaches everyone by Friday.',
  '',
  'Support owns the refund policy, due on Friday.',
  '',
  '## Next steps',
  '',
  '- Ann sends the draft to legal today.',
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
/** Owns an organization and a workspace with nothing in them: every list's empty state. */
const emptyOwnerId = generateId()
const emptyOrganizationId = generateId()
const emptyWorkspaceId = generateId()
const emptyWs = `/workspace/${emptyWorkspaceId}`
const emptyOrg = `/o/${emptyOrganizationId}`
/** Belongs to no organization: a personal workspace, as people outside an organization see it. */
const soloId = generateId()
const soloWorkspaceId = generateId()
const soloWs = `/workspace/${soloWorkspaceId}`
/** Signed in for both suites: the empty owner and the person outside any organization. */
const personTokens = { emptyOwner: generateShortId(), solo: generateShortId() }
type Person = keyof typeof personTokens
/** A table with columns and no rows, and a document with no chunks: the record pages' empty states. */
const emptyTableId = generateId()
/** A Files folder holding one file, and one holding none. */
const filesFolderId = generateId()
const emptyFolderId = generateId()
/** The seeded skill and Slack connection, for their details pages. */
const skillId = generateId()
const slackCredentialId = generateId()
const taggedDocumentId = generateId()
const emptyDocumentId = generateId()
/** The stress fixture's record pages with hundreds of rows, documents and chunks. */
const crowdedTableId = generateId()
const crowdedKnowledgeBaseId = generateId()
const crowdedDocumentId = generateId()
const crowdIds = Array.from({ length: 120 }, () => generateId())
const stressWorkflowIds = Array.from({ length: 60 }, () => generateId())
const hugeChatId = generateId()
const longChatId = generateId()
const stressTokens = {
  reader: generateShortId(),
  member: generateShortId(),
  nameless: generateShortId(),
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
  state?: string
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
  /** The page's state (`data`, `empty`, `lots`, `error`, `loading`, a role), named after the page. */
  state?: string
  path: string
  /** A page the deployment may not offer: a 404 or a redirect away is a skip, not a failure. */
  optional?: boolean
  /** Signed out: the auth pages and the public pages anyone with the link opens. */
  signedOut?: boolean
  /** Signed in, outside the app shell (the resume page, the meeting window): no sidebar to wait for. */
  bare?: boolean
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
  /** Opens every page as Sim Desktop does, with {@link installDesktopBridge}. */
  desktop?: boolean
  /** Signs in with the sidebar collapsed to its rail. */
  sidebarCollapsed?: boolean
}

class SkipError extends Error {}
class BreakageError extends Error {}

const results: ShotResult[] = []
/** SIM-1933 optical-alignment probe: findings per light lane at 1440 and 390, by lane key. */
const ALIGNMENT_PROBE = await readFile(
  resolve(import.meta.dirname, 'fixtures/alignment-probe.js'),
  'utf8'
)
const alignment = new Map<string, Record<string, unknown>[]>()

function alignmentLaneKey(lane: Lane) {
  const flags = [
    lane.desktop && 'desktop',
    lane.sidebarCollapsed && 'collapsed',
    !lane.cookie && 'signed-out',
  ].filter(Boolean)
  return [lane.theme, lane.width, ...flags].join('-')
}

async function probeAlignment(
  page: Page,
  lane: Lane,
  name: string,
  step: Step,
  finalPath?: string
) {
  if (lane.theme !== 'light' || (lane.width !== 1440 && lane.width !== 390) || lane.variant) return
  const key = alignmentLaneKey(lane)
  const entry: Record<string, unknown> = {
    step: name,
    path: step.path,
    finalPath,
    viewport: page.viewportSize(),
  }
  try {
    Object.assign(entry, toRecord(await page.evaluate(ALIGNMENT_PROBE)))
  } catch (error) {
    entry.error = getErrorMessage(error)
  }
  alignment.set(key, [...(alignment.get(key) ?? []), entry])
}
const seedingNotes: string[] = []
const discovered: { workspaceSettings: string[]; organizationSettings: string[] } = {
  workspaceSettings: [],
  organizationSettings: [],
}
let browser: Browser | undefined
/** Uploaded files' storage keys: deleting their rows leaves the bytes, so cleanup deletes them too. */
const uploadedFileKeys: string[] = []

/** A redirect replaced the document while a poll was reading it. */
const NAVIGATION_RACE = /Execution context was destroyed/

/** Messages Next.js raises on purpose for redirects and not-found pages, not breakage. */
const HANDLED_PAGE_ERROR = /NEXT_REDIRECT|NEXT_HTTP_ERROR_FALLBACK|NEXT_NOT_FOUND|#419/
/** Console errors that mean the page broke, as opposed to a logged 4xx. */
const BREAKING_CONSOLE_ERROR =
  /hydration|did not match|ChunkLoadError|Loading chunk .* failed|Uncaught|Maximum update depth/i
const ERROR_BOUNDARY_TEXT = /^(Something went wrong|Couldn't load settings|Application error.*)$/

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
      response.status() >= 500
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

/**
 * The app shell mounted: content pane and sidebar present, and the splash gone. At a tablet width
 * the sidebar docks off behind the top bar's navigation toggle, whatever the saved collapse.
 */
async function appShellReady(page: Page, mobile: boolean, tablet = false) {
  await expect(
    page.locator('.workspace-content-shell').filter({ visible: true }).first()
  ).toBeVisible({ timeout: 60_000 })
  if (!mobile) await expect(page.locator(SIDEBAR).first()).toBeAttached()
  if (tablet && !new URL(page.url()).pathname.endsWith('/upgrade')) {
    await expect(page.locator(SIDEBAR).first()).toBeHidden()
    await expect(page.getByRole('button', { name: 'Open navigation' })).toBeVisible()
  }
  await expect(page.locator(SPLASH)).toHaveCount(0, { timeout: 60_000 })
}

/**
 * The expanded workspace sidebar lists the open workflow rather than claiming the workspace has
 * none. Skipped where the sidebar is docked away (mobile and tablet widths).
 */
async function expectSidebarListsWorkflow(page: Page, workflowId: string) {
  const sidebar = page.locator('aside[aria-label="Workspace sidebar"]').filter({ visible: true })
  if ((await sidebar.count()) === 0) return
  await expect(sidebar.locator(`a[href="${ws}/w/${workflowId}"]`).first()).toBeAttached()
  await expect(sidebar.getByText('No workflows yet', { exact: true })).toHaveCount(0)
}

/**
 * Names what the page still shows as loading: the splash, a `[role="status"]` loading line (a
 * spinner or "Loading…" text), a skeleton or an `aria-busy` region, each only while visible.
 */
async function busyIndicators(page: Page): Promise<string[]> {
  const found = await readPage(page, () => {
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
  return found ?? ['a navigation in progress']
}

/**
 * Reads the page, or returns null when a redirect replaces the document mid-read: the caller's
 * poll then reads again once the new document has loaded.
 */
async function readPage<T>(page: Page, read: () => T): Promise<T | null> {
  try {
    return await page.evaluate(read)
  } catch (error) {
    if (!NAVIGATION_RACE.test(getErrorMessage(error))) throw error
    await page.waitForLoadState('domcontentloaded')
    return null
  }
}

/** Waits until nothing reads as loading; returns what still does when `timeoutMs` runs out. */
async function waitForNoBusyIndicators(page: Page, timeoutMs: number): Promise<string[]> {
  let busy: string[] = []
  await expect
    .poll(
      async () => {
        busy = await busyIndicators(page)
        return busy
      },
      { timeout: timeoutMs, intervals: [200] }
    )
    .toEqual([])
    .catch(() => {})
  return busy
}

/**
 * Waits until no app request has been in flight for `quietMs`, or `timeoutMs` passes: a page
 * holding a stream open still gets its capture, once everything else has answered.
 */
async function waitForQuietNetwork(holder: StepObserver, quietMs = 500, timeoutMs = 8_000) {
  let quietSince = 0
  await expect
    .poll(
      () => {
        if (holder.inflight.size > 0) quietSince = 0
        else quietSince ||= Date.now()
        return quietSince > 0 && Date.now() - quietSince >= quietMs
      },
      { timeout: timeoutMs, intervals: [50] }
    )
    .toBe(true)
    .catch(() => {})
}

/** Waits until the page's text and element count hold still for `stableMs`. */
async function waitForStableDom(page: Page, stableMs = 400, timeoutMs = 5_000) {
  let last = ''
  let stableSince = Date.now()
  await expect
    .poll(
      async () => {
        const signature = await readPage(
          page,
          () => `${document.body.innerText.length}:${document.getElementsByTagName('*').length}`
        )
        if (signature === null || signature !== last) {
          last = signature ?? ''
          stableSince = Date.now()
          return false
        }
        return Date.now() - stableSince >= stableMs
      },
      { timeout: timeoutMs, intervals: [100] }
    )
    .toBe(true)
    .catch(() => {})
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

/**
 * Every scrolling list in the sidebar shows the edge fades its scroll position calls for: a fade
 * at each edge that hides rows, none at an edge that does not.
 */
async function sidebarFadesSettled(page: Page) {
  await expect
    .poll(
      () =>
        page.evaluate((selector) => {
          const wrong: string[] = []
          for (const sidebar of document.querySelectorAll(selector)) {
            for (const element of sidebar.querySelectorAll<HTMLElement>('*')) {
              const { overflowY } = getComputedStyle(element)
              if (overflowY !== 'auto' && overflowY !== 'scroll') continue
              const top = element.scrollTop > 1
              const bottom = element.scrollTop + element.clientHeight < element.scrollHeight - 1
              if (top !== element.hasAttribute('data-scroll-fade-top')) wrong.push('top')
              if (bottom !== element.hasAttribute('data-scroll-fade-bottom')) wrong.push('bottom')
            }
          }
          return wrong
        }, SIDEBAR),
      { message: "the sidebar's edge fades never matched its scroll position" }
    )
    .toEqual([])
}

/** Lets streamed content, fonts and transitions finish. */
async function settle(page: Page, holder?: StepObserver) {
  if (holder) await waitForQuietNetwork(holder)
  else await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => {})
  await paintSettled(page)
}

/**
 * The Agent chat's answer as the agent persisted it: its thinking, then a finished Research Agent
 * lane with two tool calls before the text, so the turn shows a collapsible activity disclosure.
 * Tool names must not be subagent names (`file`, `search`, …): the transcript drops those rows as
 * the dispatch of a lane, which would leave one call and no disclosure.
 */
function agentActivityBlocks(answer: string) {
  const spanId = generateId()
  const call = (name: string, title: string, params: Record<string, string>) => ({
    type: 'tool',
    phase: 'call',
    spanId,
    toolCall: {
      id: generateId(),
      name,
      state: 'success',
      calledBy: 'research',
      params,
      display: { title },
    },
  })
  return [
    {
      type: 'text',
      channel: 'thinking',
      content: 'Check the launch checklist and the open support items before answering.',
    },
    {
      type: 'span',
      kind: 'subagent',
      lifecycle: 'start',
      content: 'research',
      spanId,
      endedAt: Date.now(),
    },
    call('grep', 'Searched the launch checklist', { pattern: 'launch checklist' }),
    call('read', 'Read launch-brief.md', { path: 'files/launch-brief.md' }),
    { type: 'span', kind: 'subagent', lifecycle: 'end', spanId },
    { type: 'text', channel: 'assistant', content: answer },
  ]
}

/** Every first message of a seeded chat, user turn and the end of the answer, has rendered. */
async function chatReady(page: Page) {
  await expect(
    page.getByText('Where does the launch stand, and what is still at risk?').first()
  ).toBeAttached({ timeout: 60_000 })
  await expect(page.getByText(/Paragraph 8\./).first()).toBeAttached()
}

/**
 * Opens or closes the seeded agent turn's activity disclosure, scrolled into view. Scoped to the
 * turn's `[data-agent-group]`: the chrome's mobile navigation toggle, hidden at desktop widths,
 * carries the same `aria-expanded` and `aria-controls`.
 */
async function setActivityExpanded(page: Page, expanded: boolean) {
  const disclosure = page.locator('[data-agent-group] button[aria-expanded]').first()
  await expect(disclosure).toBeAttached({ timeout: 60_000 })
  await disclosure.scrollIntoViewIfNeeded()
  if ((await disclosure.getAttribute('aria-expanded')) !== String(expanded)) {
    await disclosure.click()
  }
  await expect(disclosure).toHaveAttribute('aria-expanded', String(expanded))
  await disclosure.scrollIntoViewIfNeeded()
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

function sessionCookie(value: string, sidebarCollapsed = false) {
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
      value: sidebarCollapsed ? '1' : '0',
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
      cookies: cookie ? sessionCookie(cookie, lane.sidebarCollapsed) : [],
      origins: [{ origin: baseUrl.origin, localStorage: [{ name: 'sim-theme', value: 'system' }] }],
    },
  })
  context.setDefaultTimeout(30_000)
  await routeSearch(context)
  await routeMcpDiscovery(context)
  if (lane.desktop) await installDesktopBridge(context)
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

/**
 * MCP tool discovery connects to each seeded server, which CI cannot reach, so the connected
 * server's tools come from this stand-in.
 */
async function routeMcpDiscovery(context: BrowserContext) {
  await context.route(appPath(/^\/api\/mcp\/tools\/discover$/), async (route) => {
    const serverId = new URL(route.request().url()).searchParams.get('serverId') ?? ''
    const tools =
      serverId === MCP_SERVER.id
        ? MCP_SERVER.tools.map((name) => ({
            name,
            description: `Runs ${name.replaceAll('_', ' ')} in ${MCP_SERVER.name}.`,
            inputSchema: { type: 'object', properties: {} },
            serverId,
            serverName: MCP_SERVER.name,
          }))
        : []
    await route.fulfill({
      json: discoverMcpToolsContract.response.schema.parse({
        success: true,
        data: { tools, totalCount: tools.length, byServer: { [serverId]: tools.length } },
      }),
    })
  })
}

/** A signed-out or public page renders the lane's theme, unless its segment is pinned light. */
async function assertRenderedTheme(page: Page, theme: Theme, path: string) {
  const expected = LIGHT_MODE_SEGMENTS.has(path.split('/')[1]) ? 'light' : theme
  const rendered = await page.evaluate(() =>
    document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  )
  if (rendered !== expected) {
    throw new BreakageError(`Rendered ${rendered} where ${expected} was expected`)
  }
}

/**
 * Fails unless two consecutive blocks of a prose root sit `gap` pixels apart: a utility on the
 * root (Streamdown's `space-y-*`) once zeroed every gap but the last while the page still rendered.
 */
async function assertProseGap(page: Page, [before, after]: readonly [string, string], gap: number) {
  await expect
    .poll(
      () =>
        page.evaluate(
          ([before, after]) => {
            for (const root of document.querySelectorAll('.sim-prose')) {
              const blocks = [...root.children].filter((block) => block.getClientRects().length)
              const first = blocks.findIndex((block) => block.textContent?.includes(before))
              const second = blocks.findIndex((block) => block.textContent?.includes(after))
              if (first === -1 || second <= first) continue
              const top = blocks[second].getBoundingClientRect().top
              return Math.round(top - blocks[second - 1].getBoundingClientRect().bottom)
            }
            return null
          },
          [before, after]
        ),
      { message: `the gap between "${before}" and "${after}"` }
    )
    .toBe(gap)
}

/**
 * The socket-token buckets of everyone the tour signs in. The app mints a token per page load and
 * allows each person 30 a minute (`app/api/auth/socket-token/route.ts`); the parallel lanes load
 * pages faster than that, and a refused mint leaves the page under "Reconnecting…".
 */
function socketTokenBuckets() {
  return [ownerId, emptyOwnerId, soloId, readerId, memberId, namelessId].map(
    (userId) => `ratelimit:tb:route:socket-token:user:${userId}`
  )
}

/** The realtime toast a page shows while its socket is down, which no capture should carry. */
const RECONNECTING = 'Reconnecting…'

async function shoot(page: Page, holder: StepObserver, lane: Lane, step: Step) {
  const { theme, width, variant } = lane
  const state = step.state ? `-${step.state}` : ''
  const name = `${step.area}-${step.page}${state}-${theme}-${width}${variant ? `-${variant}` : ''}`
  const started = performance.now()
  holder.events = emptyEvents()
  holder.inflight.clear()
  holder.step += 1
  const result: ShotResult = {
    name,
    area: step.area,
    page: step.page,
    state: step.state,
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
    if (!step.signedOut) await redis.del(...socketTokenBuckets())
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
    if (!step.signedOut && !step.bare && !notFound) {
      await appShellReady(page, isMobile(lane), lane.width >= 768 && lane.width < 1024)
    }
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
    if (step.signedOut || step.area === 'public') {
      await assertRenderedTheme(page, theme, result.finalPath)
    }
    if (step.act) await step.act(page)
    if (step.loading) await paintSettled(page)
    else await settle(page, holder)
    await freezeAnimatedPlaceholders(page)
    await paintSettled(page)
    if ((await page.getByText(ERROR_BOUNDARY_TEXT).count()) > 0) {
      throw new BreakageError('An error boundary rendered')
    }
    if (!step.signedOut) {
      await expect(page.getByText(RECONNECTING, { exact: true }), {
        message: 'the realtime connection never settled',
      }).toHaveCount(0, { timeout: 15_000 })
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
    // An act can raise a loader of its own, so the capture waits once more for it to clear.
    await expect(page.locator(SPLASH), {
      message: 'the splash was showing at capture',
    }).toHaveCount(0, { timeout: 15_000 })
    if (!step.loading) {
      const busy = await waitForNoBusyIndicators(page, 15_000)
      if (busy.length) throw new Error(`The page was still loading at capture: ${busy.join(', ')}`)
    }
    const file = resolve(artifactDirectory, `${name}.png`)
    await page.screenshot({
      path: file,
      animations: 'disabled',
      caret: 'hide',
      // Forced colours repaint the caret Playwright hides, so a focused field opts out of them.
      style:
        'nextjs-portal { display: none; } :is(input, textarea):focus { forced-color-adjust: none; }',
      timeout: 15_000,
    })
    result.file = file
    await probeAlignment(page, lane, name, step, result.finalPath)
    logger.info('Captured page', { name })
  } catch (error) {
    if (error instanceof SkipError) {
      result.status = 'skipped'
      result.reason = error.message
      logger.info('Skipped page', { name, reason: error.message })
    } else {
      result.status = 'failed'
      result.breakage = error instanceof BreakageError
      result.reason = truncate(getErrorMessage(error), 2000)
      const file = resolve(artifactDirectory, `${name}-failure.png`)
      await page.screenshot({ path: file, timeout: 10_000 }).catch(() => {})
      result.file = file
      logger.error('Page failed', { name, reason: result.reason })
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

/** Opens a settings list's record by its row, and waits for the detail view's Back (not the sidebar's). */
function openSettingsRecord(name: string) {
  return async (page: Page) => {
    await page.getByText(name, { exact: true }).first().click()
    await expect(
      page
        .getByRole('button', { name: 'Back', exact: true })
        .and(page.locator(`:not(:is(${SIDEBAR}) *)`))
    ).toBeVisible()
  }
}

async function openCreateApiKey(page: Page) {
  await page.getByRole('button', { name: 'New API key', exact: true }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
}

/**
 * Opens the page as Sim Desktop's meeting window does, recording the seeded meeting: the window
 * reads its recording from this bridge, and without one it sends the reader to the meeting's page.
 */
async function installMeetingWindowBridge(page: Page) {
  await page.addInitScript(
    ({ organizationId, meetingId }) => {
      const recording = {
        organizationId,
        meetingId,
        title: 'Launch review',
        phase: 'recording',
        startedAt: new Date().toISOString(),
        elapsedMs: 0,
        capture: 1,
        tracks: { me: 'live', others: 'live' },
        connection: 'online',
        unsentLines: 0,
        notice: null,
        prompt: null,
        resumableUntil: null,
      }
      const silent = () => () => {}
      Object.assign(window, {
        simMeetingWindow: {
          meetings: {
            getRecording: async () => recording,
            onRecording: silent,
            onTranscript: silent,
            flush: async () => {},
          },
          isDocked: async () => false,
          minimize() {},
          setDocked() {},
          answerArrived() {},
          openMeeting() {},
        },
      })
    },
    { organizationId, meetingId }
  )
}

/** A saved password's username on the Browser settings' Passwords list, which marks it loaded. */
const SAVED_LOGIN = 'averyc-github'

/** The cookie a desktop step sets to pick the scene {@link installDesktopBridge} plays. */
const DESKTOP_SCENE_COOKIE = 'visual-tour-desktop-scene'

/** What the stand-in agent browser and terminal show in a chat: see {@link installDesktopBridge}. */
type DesktopScene =
  | 'browser-start'
  | 'browser-page'
  | 'browser-suggestions'
  | 'browser-error'
  | 'browser-downloads'
  | 'browser-permission'
  | 'browser-sign-in'
  | 'terminal'
  | 'terminal-running'

/** A desktop step's setup: the page it opens gets `scene` from the bridge. */
function desktopScene(scene: DesktopScene) {
  return (page: Page) =>
    page.context().addCookies([
      {
        name: DESKTOP_SCENE_COOKIE,
        value: scene,
        domain: baseUrl.hostname,
        path: '/',
        expires: -1,
        httpOnly: false,
        secure: false,
        sameSite: 'Lax' as const,
      },
    ])
}

/**
 * Opens every page as a current Sim Desktop on a Mac does: the Desktop and Browser settings read
 * the device's preferences, saved passwords and allowed folders from `window.simDesktop`, and send
 * a browser without it to General.
 *
 * The agent browser and terminal play the scene a step names in {@link DESKTOP_SCENE_COOKIE}: a
 * chat's browser on its start page, on a loaded page (with the omnibox's suggestions, a failed
 * load, recent downloads, a camera and microphone request or a sign-in brought back from Chrome),
 * or two shells with coloured output, one running a build. The real pages sit in a native view
 * the web app never draws, so a loaded page shows the toolbar over an empty panel, and a captured
 * frame of a stand-in page under a popover. With no scene they have no tabs and no shells, and
 * answer each subscription with an unsubscribe and every other call with nothing.
 */
async function installDesktopBridge(context: BrowserContext) {
  await context.addInitScript(
    ({ savedLogin, sceneCookie }) => {
      let preferences = {
        fullFileAccess: false,
        notificationsEnabled: true,
        notificationSounds: true,
        notificationsOnlyWhenUnfocused: false,
        launchAtLogin: true,
        autoDownloadUpdates: true,
        trayEnabled: true,
        browserEnabled: true,
        browserSearchSuggestionsEnabled: true,
        terminalEnabled: true,
        preventSleepWhileRunning: true,
        quickChatShortcut: 'Alt+Space',
        quickChatShortcutAvailable: true,
        meetingShortcuts: {
          record: { shortcut: 'Control+Alt+R', available: true },
          hide: { shortcut: null, available: true },
        },
        meetingSpeakerNames: { enabled: true, allowed: true },
        browserDownloadDirectory: '/Users/avery/Downloads',
      }
      const update = async (change: Partial<typeof preferences>) => {
        preferences = { ...preferences, ...change }
        return preferences
      }
      const credentials = [
        'https://github.com',
        'https://linear.app',
        'https://accounts.google.com',
      ].map((origin, index) => ({
        id: `saved-login-${index}`,
        origin,
        username: index === 0 ? savedLogin : 'avery@northwind.example',
        createdAt: '2026-11-02T17:00:00.000Z',
        updatedAt: '2026-11-02T17:00:00.000Z',
        source: 'chrome',
      }))
      const unsubscribe = () => () => {}

      type Listener = (...args: unknown[]) => void
      const listeners = new Map<string, Set<Listener>>()
      const emit = (event: string, ...args: unknown[]) => {
        for (const listener of listeners.get(event) ?? []) listener(...args)
      }
      const absentProperties = new Set([
        'then',
        'supportsAtomicPanelOcclusion',
        'optionalPanelActions',
        'savedLoginFill',
      ])
      /**
       * One surface of the bridge: `methods` answer their calls, an `on…` subscription records
       * its listener for {@link emit}, and every other call resolves with nothing. Optional
       * properties a shell may lack stay undefined, and so does `then`, so the surface is never
       * mistaken for a promise.
       */
      const surface = (name: string, methods: Record<string, unknown>) =>
        new Proxy(methods, {
          get: (target, key) => {
            if (typeof key !== 'string' || absentProperties.has(key)) return undefined
            if (key in target) return target[key]
            if (!key.startsWith('on')) return async () => undefined
            return (listener: Listener) => {
              const event = `${name}.${key}`
              const set = listeners.get(event) ?? new Set<Listener>()
              set.add(listener)
              listeners.set(event, set)
              return () => set.delete(listener)
            }
          },
        })

      const scene =
        new RegExp(`(?:^|;\\s*)${sceneCookie}=([^;]+)`).exec(document.cookie)?.[1] ?? null
      const showsBrowser = scene?.startsWith('browser-') ?? false
      const showsTerminal = scene?.startsWith('terminal') ?? false
      const startPage = { url: '', title: 'New tab' }
      const scenePages: Record<
        string,
        {
          url: string
          title: string
          issue?: Record<string, unknown>
          mediaPermissionRequest?: Record<string, unknown>
        }
      > = {
        'browser-start': startPage,
        'browser-suggestions': startPage,
        'browser-error': {
          url: 'https://status.northwind.example/',
          title: 'status.northwind.example',
          issue: {
            kind: 'load-error',
            code: -105,
            description: 'ERR_NAME_NOT_RESOLVED',
            url: 'https://status.northwind.example/',
          },
        },
        'browser-permission': {
          url: 'https://meet.northwind.example/standup',
          title: 'Standup · Northwind Meet',
          mediaPermissionRequest: {
            requestId: 'media-request-1',
            origin: 'https://meet.northwind.example',
            devices: ['camera', 'microphone'],
          },
        },
        'browser-sign-in': { url: 'https://linear.app/login', title: 'Log in to Linear' },
      }
      const page = (scene ? scenePages[scene] : undefined) ?? {
        url: 'https://docs.northwind.example/launch/checklist',
        title: 'Launch checklist · Northwind docs',
      }
      const browserTabs = showsBrowser
        ? [
            { tabId: 'tab-1', url: page.url, title: page.title, loading: false },
            {
              tabId: 'tab-2',
              url: 'https://github.com/northwind/launch',
              title: 'northwind/launch · GitHub',
              loading: false,
            },
          ]
        : []
      let activeTabId = showsBrowser ? 'tab-1' : null
      const tabsState = (scopeId: string) => ({
        scopeId,
        activeTabId,
        tabs: browserTabs.map((tab) => ({
          ...tab,
          active: tab.tabId === activeTabId,
          ...(tab.tabId === 'tab-1' && page.issue ? { issue: page.issue } : {}),
        })),
      })
      const pageState = (scopeId: string) => {
        const tab = browserTabs.find((entry) => entry.tabId === activeTabId)
        if (!tab) return null
        return {
          ...(tab.tabId === 'tab-1' ? page : {}),
          tabId: tab.tabId,
          scopeId,
          url: tab.url,
          title: tab.title,
          loading: false,
          canGoBack: tab.url !== '',
          canGoForward: false,
        }
      }
      /** Pushes the live page after the renderer has applied the tab list it asked for. */
      const publishBrowser = (scopeId: string) => {
        const state = tabsState(scopeId)
        setTimeout(() => {
          emit('browserAgent.onTabsState', state)
          const current = pageState(scopeId)
          if (current) emit('browserAgent.onPageState', current)
        }, 0)
        return state
      }
      const downloads = (scopeId: string) => ({
        scopeId,
        downloads:
          scene === 'browser-downloads'
            ? [
                {
                  id: 'download-1',
                  filename: 'launch-checklist.pdf',
                  state: 'progressing',
                  receivedBytes: 3_400_000,
                  totalBytes: 5_200_000,
                  startedAt: '2027-01-02T17:04:00.000Z',
                },
                {
                  id: 'download-2',
                  filename: 'q4-renewals.csv',
                  state: 'completed',
                  receivedBytes: 48_200,
                  totalBytes: 48_200,
                  startedAt: '2027-01-02T16:58:00.000Z',
                },
                {
                  id: 'download-3',
                  filename: 'brand-assets.zip',
                  state: 'interrupted',
                  receivedBytes: 1_100_000,
                  totalBytes: 9_800_000,
                  startedAt: '2027-01-02T16:40:00.000Z',
                },
              ]
            : [],
      })
      /** A stand-in for the native page, drawn under a popover as the shell's captured frame. */
      const pageFrame = `data:image/svg+xml,${encodeURIComponent(
        [
          '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900">',
          '<rect width="1200" height="900" fill="#ffffff"/>',
          '<rect x="64" y="64" width="520" height="36" rx="6" fill="#1f2937"/>',
          '<rect x="64" y="132" width="880" height="14" rx="7" fill="#d1d5db"/>',
          '<rect x="64" y="162" width="800" height="14" rx="7" fill="#d1d5db"/>',
          '<rect x="64" y="192" width="840" height="14" rx="7" fill="#d1d5db"/>',
          '</svg>',
        ].join('')
      )}`
      const browserAgent = surface('browserAgent', {
        activateScope: async (scopeId: string) => publishBrowser(scopeId),
        restoreScope: async (scopeId: string) => publishBrowser(scopeId),
        getTabsState: async (scopeId: string) => tabsState(scopeId),
        panelAction: (action: { action: string; tabId?: unknown }, scopeId: string) => {
          if (action.action !== 'switch-tab' || typeof action.tabId !== 'string') return
          if (!browserTabs.some((tab) => tab.tabId === action.tabId)) return
          activeTabId = action.tabId
          publishBrowser(scopeId)
        },
        setPanelBounds: () => {},
        setPanelFocused: () => {},
        setTheme: () => {},
        find: () => {},
        stopFind: () => {},
        reorderTab: () => {},
        capturePanelSnapshot: async (scopeId: string) =>
          activeTabId
            ? { dataUrl: pageFrame, tabId: activeTabId, zoomPercent: 100, scopeId }
            : null,
        setPanelOccluded: async () => true,
        getKnownSessions: async () => ({ sessions: [] }),
        getRecentSites: async () => ({
          sites: [
            { hostname: 'linear.app', lastVisitedAt: '2027-01-02T16:30:00.000Z' },
            { hostname: 'launchdarkly.com', lastVisitedAt: '2027-01-01T21:10:00.000Z' },
          ],
        }),
        getSearchSuggestions: async (query: string) => [
          `${query} launch checklist`,
          `${query} release notes`,
          `${query} status page`,
        ],
        getDownloadsState: async (scopeId: string) => downloads(scopeId),
        showDownloadsMenu: async () => false,
        showToolbarMenu: async () => false,
      })

      const terminalTabs = showsTerminal
        ? [
            {
              terminalId: '1',
              title: 'northwind',
              cwd: '/Users/avery/northwind',
              running: null,
              interactive: false,
              shell: 'zsh',
            },
            {
              terminalId: '2',
              title: 'docs',
              cwd: '/Users/avery/northwind/apps/docs',
              running: scene === 'terminal-running' ? 'bun run build' : null,
              interactive: false,
              shell: 'zsh',
            },
          ]
        : []
      let activeTerminalId = showsTerminal ? (scene === 'terminal-running' ? '2' : '1') : null
      const terminalState = (scopeId: string) => ({
        scopeId,
        activeTerminalId,
        tabs: terminalTabs.map((tab) => ({ ...tab, active: tab.terminalId === activeTerminalId })),
      })
      const publishTerminal = (scopeId: string) => {
        const state = terminalState(scopeId)
        setTimeout(() => emit('terminal.onTabs', state), 0)
        return state
      }
      const green = (text: string) => `\u001b[32m${text}\u001b[0m`
      const red = (text: string) => `\u001b[31m${text}\u001b[0m`
      const yellow = (text: string) => `\u001b[33m${text}\u001b[0m`
      const cyan = (text: string) => `\u001b[36m${text}\u001b[0m`
      const dim = (text: string) => `\u001b[2m${text}\u001b[0m`
      const prompt = (where: string) => `${cyan(where)} ${green('❯')} `
      const scrollback: Record<string, string> = {
        '1': [
          `${prompt('~/northwind')}git status --short`,
          `${yellow(' M')} apps/docs/content/launch.mdx`,
          `${red(' D')} apps/docs/content/legacy.mdx`,
          `${green('??')} apps/docs/content/checklist.mdx`,
          `${prompt('~/northwind')}bun test packages/billing`,
          `${green('✓')} refunds > annual plans refund within 30 days ${dim('[4ms]')}`,
          `${green('✓')} refunds > unused months become credit ${dim('[2ms]')}`,
          `${red('✗')} invoices > rounds tax per line ${dim('[7ms]')}`,
          `  ${red('Expected: 12.40')}`,
          `  ${green('Received: 12.4')}`,
          '',
          ` ${green('41 pass')}  ${red('1 fail')}  ${dim('Ran 42 tests across 6 files. [1.21s]')}`,
          prompt('~/northwind'),
        ].join('\r\n'),
        '2': [
          `${prompt('~/northwind/apps/docs')}bun run build`,
          `${dim('$')} next build`,
          `   ${cyan('▲ Next.js')} 16.0.0`,
          '',
          '   Creating an optimized production build ...',
          ` ${green('✓')} Compiled successfully in 18.4s`,
          ` ${yellow('⚠')} 2 pages are larger than 250 kB`,
          `   Collecting page data  ${dim('[=================>   ] 86%')}`,
        ].join('\r\n'),
      }
      const terminal = surface('terminal', {
        activateScope: async (scopeId: string) => publishTerminal(scopeId),
        restoreScope: async (scopeId: string) => publishTerminal(scopeId),
        getTabs: async (scopeId: string) => terminalState(scopeId),
        switchTerminal: async (terminalId: string, scopeId: string) => {
          if (terminalTabs.some((tab) => tab.terminalId === terminalId))
            activeTerminalId = terminalId
          return publishTerminal(scopeId)
        },
        getScrollback: async (terminalId: string) => scrollback[terminalId] ?? '',
        write: () => {},
        resize: () => {},
        setFocused: () => {},
        setVisible: () => {},
      })

      /** Continuing a sign-in in Chrome, offered only by the sign-in scene's shell. */
      const browserImport =
        scene === 'browser-sign-in'
          ? {
              listChromeProfiles: async () => [],
              listSites: async () => [],
              continueSignIn: async () => ({}),
              bringSignInBack: async () => ({ cookiesImported: 0, cookiesSkipped: 0 }),
              cancelSignIn: async () => true,
              getPendingSignIn: async () => ({ site: 'linear.app', browserLabel: 'Chrome' }),
            }
          : undefined

      Object.assign(window, {
        simDesktop: {
          version: '1.4.0',
          platform: 'darwin',
          openExternal: async () => true,
          beginOAuthConnect: async () => false,
          onOAuthConnectComplete: unsubscribe,
          offlineRetry() {},
          localFilesystem: async () => ({
            ok: true,
            data: {
              mounts: [
                {
                  id: 'mount-projects',
                  name: 'Projects',
                  uri: 'sim-local://mount-projects/',
                  remembered: true,
                },
                {
                  id: 'mount-contracts',
                  name: 'Contracts',
                  uri: 'sim-local://mount-contracts/',
                  remembered: true,
                },
              ],
              unavailableMounts: [],
            },
          }),
          onCommand: unsubscribe,
          windowState: {
            getState: async () => ({ isFullScreen: false }),
            onStateChange: unsubscribe,
          },
          settings: {
            getPreferences: async () => preferences,
            setPreference: async (key: string, value: unknown) => update({ [key]: value }),
            setBrowserSearchSuggestionsEnabled: async (enabled: boolean) =>
              update({ browserSearchSuggestionsEnabled: enabled }),
            setPreventSleepWhileRunning: async (enabled: boolean) =>
              update({ preventSleepWhileRunning: enabled }),
            setQuickChatShortcut: async (shortcut: string | null) =>
              update({ quickChatShortcut: shortcut ?? undefined }),
            setMeetingSpeakerNames: async (enabled: boolean) =>
              update({ meetingSpeakerNames: { enabled, allowed: true } }),
            setFullFileAccess: async (enabled: boolean) => update({ fullFileAccess: enabled }),
            onFullFileAccessChanged: unsubscribe,
            notify: async () => true,
            chooseBrowserDownloadDirectory: async () => null,
          },
          updates: {
            getState: async () => ({ status: 'idle' }),
            check() {},
            install() {},
            onState: unsubscribe,
          },
          browserAgent,
          browserCredentials: {
            isAvailable: async () => true,
            list: async () => credentials,
            forget: async () => credentials,
            forgetAll: async () => credentials,
            reveal: async () => null,
            showChooser: async () => false,
            listFillOptions: async () => [],
            fill: async () => false,
            onFillAvailability: unsubscribe,
          },
          ...(browserImport ? { browserImport } : {}),
          terminal,
        },
      })
    },
    { savedLogin: SAVED_LOGIN, sceneCookie: DESKTOP_SCENE_COOKIE }
  )
}

/** Opens ⌘K, as the keyboard does everywhere, and waits for its first row to be highlighted. */
async function openCommandPalette(page: Page) {
  await page.keyboard.press('ControlOrMeta+k')
  const palette = page.getByRole('dialog', { name: 'Search' })
  await expect(palette.getByRole('combobox'))
    .toBeFocused()
    .catch(async (error: unknown) => {
      const holder = await page.evaluate(() => {
        const active = document.activeElement
        if (!active) return 'none'
        const role = active.getAttribute('role') ?? ''
        const label = active.getAttribute('aria-label') ?? ''
        return `<${active.tagName.toLowerCase()}> role="${role}" aria-label="${label}"`
      })
      throw new Error(
        `The palette's field never took focus; focus is on ${holder}. ${getErrorMessage(error)}`
      )
    })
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
      values (${ownerMemberId}, ${ownerId}, ${organizationId}, 'owner')`
    for (const [index, id] of teammateIds.entries()) {
      const email = `${index === 0 ? 'jordan.lee' : 'maximiliana.theodora'}@${fixtureDomain}`
      const name = index === 0 ? 'Jordan Lee' : `Maximiliana Theodora ${LONG_NAME}`
      await tx`insert into "user" (id, name, email, normalized_email, email_verified, created_at, updated_at)
        values (${id}, ${name}, ${email}, ${email}, true, now(), now())`
      await tx`insert into member (id, user_id, organization_id, role)
        values (${teammateMemberIds[index]}, ${id}, ${organizationId}, ${index === 0 ? 'admin' : 'member'})`
    }
    await tx`insert into project (id, name, owner_id, organization_id)
      values (${workspaceId}, ${WORKSPACE_NAME}, ${ownerId}, ${organizationId})`
    await tx`insert into workspace (id, project_id, name, owner_id, billed_account_user_id, organization_id)
      values (${workspaceId}, ${workspaceId}, ${WORKSPACE_NAME}, ${ownerId}, ${ownerId}, ${organizationId})`
    await tx`insert into permissions (id, user_id, entity_type, entity_id, permission_type)
      values (${generateId()}, ${ownerId}, 'workspace', ${workspaceId}, 'admin'),
             (${generateId()}, ${teammateIds[0]}, 'workspace', ${workspaceId}, 'write'),
             (${generateId()}, ${teammateIds[1]}, 'workspace', ${workspaceId}, 'read')`
    const pendingInvitationId = generateId()
    await tx`insert into invitation (id, kind, email, inviter_id, organization_id, role, token, expires_at)
      values (${pendingInvitationId}, 'organization', ${pendingInviteEmail}, ${ownerId}, ${organizationId},
        'member', ${generateShortId()}, now() + interval '7 days')`
    await tx`insert into invitation_workspace_grant (id, invitation_id, workspace_id, permission)
      values (${generateId()}, ${pendingInvitationId}, ${workspaceId}, 'write')`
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
      const traced = index === 0
      const failed = status === 'failed'
      const executionId = traced ? tracedExecutionId : failed ? failedExecutionId : generateId()
      await tx`insert into workflow_execution_logs
        (id, workflow_id, workspace_id, execution_id, state_snapshot_id, level, status, trigger, started_at, ended_at, total_duration_ms, execution_data)
        values (${generateId()}, ${workflowIds[index % 2]}, ${workspaceId}, ${executionId}, ${snapshotId}, ${level}, ${status}, ${trigger},
          now() - ${`${index + 1} hours`}::interval, now() - ${`${index + 1} hours`}::interval + interval '2 seconds', 2000,
          ${tx.json({ finalOutput: failed ? { error: FAILED_RUN_ERROR } : { result: 'Visual tour run' }, workflowInput: {}, traceSpans: traced ? tracedSpans() : [] })})`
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
    await tx`insert into user_table_definitions (id, workspace_id, name, schema, created_by)
      values (${workflowTableId}, ${workspaceId}, ${WORKFLOW_TABLE_NAME},
        ${tx.json({
          columns: [
            { id: 'col_lead', name: 'Lead', type: 'string' },
            { id: 'col_score', name: 'Score', type: 'string', workflowGroupId: 'grp_score' },
          ],
          workflowGroups: [
            {
              id: 'grp_score',
              workflowId: workflowIds[0],
              name: 'Customer onboarding',
              outputs: [{ blockId: 'start', path: 'result', columnName: 'col_score' }],
            },
          ],
        })}, ${ownerId})`
    for (const [index, lead] of ['Northwind Traders', 'Umbrella Health'].entries()) {
      await tx`insert into user_table_rows (id, table_id, workspace_id, data, position, created_by)
        values (${generateId()}, ${workflowTableId}, ${workspaceId}, ${tx.json({ col_lead: lead })}, ${index}, ${ownerId})`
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
      values (${knowledgeBaseId}, ${ownerId}, ${workspaceId}, 'Product handbook', 'Policies, pricing and onboarding guides'),
             (${taggedKnowledgeBaseId}, ${ownerId}, ${workspaceId}, 'Support playbook', 'Refunds and escalations')`
    await tx`insert into knowledge_base_tag_definitions (id, knowledge_base_id, tag_slot, display_name)
      values (${generateId()}, ${taggedKnowledgeBaseId}, 'tag1', 'Region')`
    await tx`insert into copilot_chats (id, user_id, workspace_id, type, title)
      values (${workspaceChatId}, ${ownerId}, ${workspaceId}, 'mothership', 'Launch readiness summary'),
             (${markdownChatId}, ${ownerId}, ${workspaceId}, 'mothership', 'Release notes')`
    await tx`insert into copilot_chats (id, user_id, organization_id, type, title, config)
      values (${organizationAgentChatId}, ${ownerId}, ${organizationId}, 'mothership', 'Prepare launch checklist', ${tx.json({ conversationMode: 'agent' })}),
             (${organizationAssistantChatId}, ${ownerId}, ${organizationId}, 'mothership', 'Launch readiness', ${tx.json({ conversationMode: 'assistant' })})`
    for (const [chatId, answer] of [
      [workspaceChatId, LONG_ANSWER],
      [organizationAgentChatId, LONG_ANSWER],
      [organizationAssistantChatId, LONG_ANSWER],
      [markdownChatId, MARKDOWN_SAMPLE],
    ] as const) {
      for (const [seq, role, content] of [
        [1, 'user', 'Where does the launch stand, and what is still at risk?'],
        [2, 'assistant', answer],
      ] as const) {
        const messageId = generateId()
        const contentBlocks =
          chatId === organizationAgentChatId && role === 'assistant'
            ? agentActivityBlocks(content)
            : undefined
        await tx`insert into copilot_messages (id, chat_id, message_id, role, content, seq)
          values (${generateId()}, ${chatId}, ${messageId}, ${role},
            ${tx.json({ id: messageId, role, content, contentBlocks, timestamp: new Date().toISOString() })}, ${seq})`
      }
    }
    await tx`insert into member_profile (member_id, title, department, location, manager_member_id)
      values (${ownerMemberId}, 'Chief Executive Officer', 'Leadership', 'San Francisco', null),
             (${teammateMemberIds[0]}, 'Head of Operations', 'Operations', 'New York', ${ownerMemberId}),
             (${teammateMemberIds[1]}, 'Support Specialist', 'Support', 'Lisbon', ${teammateMemberIds[0]})`
    await seedMeeting(tx)
    await seedLinks(tx)
    await seedSearchHistory(tx)
    await seedRecords(tx)
    await seedSettingsLists(tx)
    await seedOutsiders(tx)
    if (suite === 'stress') await seedStress(tx)
    else await seedPublicPages(tx, ownerEmail)
  })
  return signedCookie(sessionToken)
}

/** A two-second run of the trace view's seeded workflow: its root span over two blocks. */
function tracedSpans() {
  const start = Date.now() - 60 * 60_000
  const at = (offsetMs: number) => new Date(start + offsetMs).toISOString()
  const span = (id: string, name: string, type: string, from: number, to: number) => ({
    id,
    name,
    type,
    duration: to - from,
    startTime: at(from),
    endTime: at(to),
    status: 'success',
  })
  return [
    {
      ...span('run', 'Workflow execution', 'workflow', 0, 2000),
      children: [
        span('score', 'Score ticket', 'agent', 0, 1400),
        span('route', 'Route to queue', 'function', 1400, 2000),
      ],
    },
  ]
}

/**
 * A finished meeting with its transcript and summary, seeded for both suites: the pages tour's
 * meeting window follows it, and the stress tour's member, who is shared it, reads the summary.
 * A second, deleted meeting fills Recently deleted's Meetings tab.
 */
async function seedMeeting(tx: postgres.TransactionSql) {
  await tx`insert into meeting (id, owner_user_id, organization_id, title, status, started_at, ended_at,
      time_zone, recorder_device_id, stt_model, last_heartbeat_at)
    values (${meetingId}, ${ownerId}, ${organizationId}, 'Launch review', 'ready',
      now() - interval '1 hour', now() - interval '30 minutes', 'UTC', ${generateId()}, 'test', now())`
  for (const [seq, [track, speakerLabel, text]] of (
    [
      ['me', null, 'We are on track for the Monday rollout.'],
      ['others', 'Speaker 1', 'Support needs the refund policy by Friday.'],
      ['others', 'Speaker 2', 'Legal can review it on Thursday.'],
      ['me', null, 'Ann will send the draft to legal today.'],
    ] as const
  ).entries()) {
    await tx`insert into meeting_segment (meeting_id, seq, capture, kind, track, speaker_label, text, start_ms, end_ms)
      values (${meetingId}, ${seq}, 1, 'speech', ${track}, ${speakerLabel}, ${text}, ${seq * 5_000}, ${seq * 5_000 + 4_000})`
  }
  await tx`insert into meeting_speaker (meeting_id, label, owner_name, inferred_name)
    values (${meetingId}, 'Speaker 1', ${MEETING_SPEAKER_NAME}, null),
           (${meetingId}, 'Speaker 2', null, 'Priya Shah')`
  await tx`insert into meeting_summary (meeting_id, gist, body, generated_at)
    values (${meetingId}, 'The launch is on track for Monday.', ${MEETING_SUMMARY_BODY}, now())`
  await tx`insert into meeting (id, owner_user_id, organization_id, title, status, started_at, ended_at,
      time_zone, recorder_device_id, stt_model, last_heartbeat_at, deleted_at)
    values (${generateId()}, ${ownerId}, ${organizationId}, ${DELETED_MEETING_TITLE}, 'ready',
      now() - interval '3 days', now() - interval '3 days' + interval '30 minutes', 'UTC',
      ${generateId()}, 'test', now() - interval '3 days', now() - interval '2 days')`
}

/** The organization's Links list: a short link, and one whose name and destination truncate. */
async function seedLinks(tx: postgres.TransactionSql) {
  const longName = 'quarterly-planning-handbook-for-the-whole-operations-team'
  const longUrl = `https://docs.example.com/operations/planning/${'handbook-section-'.repeat(8)}overview`
  await tx`insert into sim_link (id, organization_id, name, normalized_name, url, description, visit_count, created_by)
    values (${generateId()}, ${organizationId}, 'roadmap', 'roadmap',
      'https://docs.example.com/roadmap', 'The product roadmap', 42, ${ownerId}),
      (${generateId()}, ${organizationId}, ${longName}, ${longName.replace(/-/g, '')},
      ${longUrl}, null, 3, ${ownerId})`
}

/**
 * The owner's Recents: documents opened from Search beside the seeded chats, two messages from one
 * channel that collapse into one chip, and a title long enough to truncate.
 */
async function seedSearchHistory(tx: postgres.TransactionSql) {
  const viewedAt = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString()
  await tx`insert into organization_search_history (organization_id, user_id, sources, queries)
    values (${organizationId}, ${ownerId}, ${tx.json([
      {
        url: 'https://docs.example.com/launch-plan',
        title: 'Launch plan',
        siteName: 'Google Docs',
        connectorType: 'google_docs',
        viewedAt: viewedAt(5),
      },
      {
        url: 'https://northwind.slack.com/archives/C1/p1',
        title: '#launch',
        connectorType: 'slack',
        viewedAt: viewedAt(20),
      },
      {
        url: 'https://northwind.slack.com/archives/C1/p2',
        title: '#launch',
        connectorType: 'slack',
        viewedAt: viewedAt(30),
      },
      {
        url: 'https://docs.example.com/quarterly-planning-handbook',
        title: `Quarterly planning handbook for the whole operations team ${LONG_NAME}`,
        viewedAt: viewedAt(90),
      },
    ])}, ${tx.json([])})`
}

/**
 * The record pages' states: a document with chunks, a document with none, a table with columns
 * and no rows, and a Files folder with a file and one without, beside the seeded knowledge base
 * that has no documents. The folder's file is a row only, never opened, so it has no bytes.
 */
async function seedRecords(tx: postgres.TransactionSql) {
  const refundChunks = [
    'Refunds over $500 need a manager to approve them before they are sent.',
    'Customers in the EMEA region are refunded in their own currency.',
    `A refund note can run long: ${LONG_NAME}.`,
  ]
  const refundTotals = chunkTotals(refundChunks)
  await tx`insert into document (id, knowledge_base_id, filename, file_url, file_size, mime_type,
      processing_status, chunk_count, token_count, character_count, tag1)
    values (${taggedDocumentId}, ${taggedKnowledgeBaseId}, 'refund-policy.md',
        'https://example.test/refund-policy.md', 2048, 'text/markdown', 'completed',
        ${refundChunks.length}, ${refundTotals.tokens}, ${refundTotals.characters}, 'EMEA'),
      (${emptyDocumentId}, ${taggedKnowledgeBaseId}, 'escalation-notes.md',
        'https://example.test/escalation-notes.md', 0, 'text/markdown', 'completed', 0, 0, 0, null)`
  await insertChunks(tx, taggedKnowledgeBaseId, taggedDocumentId, refundChunks)
  // A live Notion source and a removed Linear one still restorable, so the base shows a source
  // chip and Removed sources. Neither is due to sync: nothing calls either service.
  await tx`insert into knowledge_connector (id, knowledge_base_id, connector_type, source_config,
      status, last_sync_at, last_sync_doc_count, next_sync_at, detached_at, restorable_until)
    values (${notionConnectorId}, ${taggedKnowledgeBaseId}, 'notion', ${tx.json({ scope: 'workspace' })},
        'active', now() - interval '1 hour', 2, now() + interval '30 days', null, null),
      (${generateId()}, ${taggedKnowledgeBaseId}, 'linear', ${tx.json({})},
        'active', now() - interval '2 days', 4, now() + interval '30 days', now() - interval '1 day',
        now() + interval '6 days')`
  await tx`insert into knowledge_connector_sync_log (id, connector_id, status, started_at,
      completed_at, docs_added, listed_count)
    values (${generateId()}, ${notionConnectorId}, 'completed', now() - interval '1 hour',
      now() - interval '59 minutes', 2, 2)`
  await tx`insert into folder (id, resource_type, name, user_id, workspace_id)
    values (${filesFolderId}, 'file', 'Contracts', ${ownerId}, ${workspaceId}),
           (${emptyFolderId}, 'file', 'Archive', ${ownerId}, ${workspaceId})`
  const contractId = generateId()
  await tx`insert into workspace_files (id, key, user_id, workspace_id, folder_id, context,
      original_name, content_type, size_bytes)
    values (${contractId}, ${`workspace/${workspaceId}/visual-tour-${contractId}.pdf`},
      ${ownerId}, ${workspaceId}, ${filesFolderId}, 'workspace', 'acme-master-agreement.pdf',
      'application/pdf', 182044)`
  await tx`insert into user_table_definitions (id, workspace_id, name, schema, created_by)
    values (${emptyTableId}, ${workspaceId}, 'Renewals pipeline',
      ${tx.json({
        columns: [
          { id: 'col_account', name: 'Account', type: 'string' },
          { id: 'col_renews', name: 'Renews', type: 'number' },
        ],
      })}, ${ownerId})`
}

/**
 * The organization's connected-accounts setup with a Google Drive option, and the viewer's own
 * Drive account through it, so Organization › Connect has a Connected section and Google Drive's
 * detail lists an account under its brand mark. The token set is a placeholder: only status and
 * name are read, and nothing calls Google.
 */
async function seedOrganizationDriveAccount(tx: postgres.TransactionSql) {
  const groupId = generateId()
  const enrollmentId = generateId()
  const option = {
    id: 'google-drive',
    provider: 'google-drive',
    label: 'Google Drive',
    authorizationAppId: 'visual-tour',
    requiredScopes: ['https://www.googleapis.com/auth/drive.readonly'],
    scopeVersion: 1,
    required: false,
    status: 'active',
  }
  await tx`insert into credential_group (id, organization_id, public_id, name, options, created_by)
    values (${groupId}, ${organizationId}, ${credentialGroupPublicId}, 'Connected accounts',
      ${tx.json([option])}, ${ownerId})`
  await tx`insert into resource_policy (id, organization_id, resource_type, resource_id, document)
    values (${generateId()}, ${organizationId}, 'credential_group', ${groupId},
      ${tx.json({ version: 2, resource: { type: 'credential_group', id: groupId }, statements: [] })})`
  await tx`insert into credential_group_enrollment (id, credential_group_id, email, user_id, status,
      invitation_expires_at, invited_at, completed_at)
    values (${enrollmentId}, ${groupId}, ${`avery.chen@${fixtureDomain}`}, ${ownerId}, 'completed',
      now() + interval '30 days', now(), now())`
  await tx`insert into credential (id, organization_id, type, display_name, provider_id,
      authorization_app_id, provider_subject_id, managed_oauth_status, granted_scopes,
      encrypted_oauth_token_set, granted_at, credential_group_enrollment_id,
      credential_group_option_id, managed_oauth_scope_version, created_by)
    values (${generateId()}, ${organizationId}, 'managed_oauth', ${ORGANIZATION_DRIVE_ACCOUNT},
      ${getCredentialGroupProviderId('google-drive')}, ${option.authorizationAppId},
      ${generateId()}, 'active', ${option.requiredScopes}, 'visual-tour-not-a-token-set', now(),
      ${enrollmentId}, ${option.id}, ${option.scopeVersion}, ${ownerId})`
}

/**
 * A row on each list the rest of the fixture leaves empty: one of every kind of deleted item and a
 * deleted organization chat, a connected MCP server and one awaiting authorization, a published MCP
 * server with two workflows, two sandboxes, a fork, a skill, a Slack connection, four apps approved
 * for Search and a custom block.
 * Sandboxes build nothing under CI's runtime strategy, {@link routeMcpDiscovery} answers for the
 * connected server, and the Slack token is never used, so nothing here leaves the app.
 */
async function seedSettingsLists(tx: postgres.TransactionSql) {
  const deletedAt = new Date(Date.now() - 2 * 86_400_000)
  await tx`insert into workflow (id, user_id, workspace_id, name, last_synced, created_at, updated_at, archived_at)
    values (${generateId()}, ${ownerId}, ${workspaceId}, ${DELETED_WORKFLOW_NAME}, now(), now(), now(), ${deletedAt})`
  await tx`insert into user_table_definitions (id, workspace_id, name, schema, created_by, archived_at)
    values (${generateId()}, ${workspaceId}, 'Q3 forecast',
      ${tx.json({ columns: [{ id: 'col_region', name: 'Region', type: 'string' }] })}, ${ownerId}, ${deletedAt})`
  await tx`insert into knowledge_base (id, user_id, workspace_id, name, description, deleted_at)
    values (${generateId()}, ${ownerId}, ${workspaceId}, 'Old onboarding guide', 'Replaced by the product handbook', ${deletedAt})`
  const deletedFileId = generateId()
  await tx`insert into workspace_files (id, key, user_id, workspace_id, context, original_name,
      content_type, size_bytes, deleted_at)
    values (${deletedFileId}, ${`workspace/${workspaceId}/visual-tour-${deletedFileId}.pdf`},
      ${ownerId}, ${workspaceId}, 'workspace', 'draft-pricing.pdf', 'application/pdf', 48213, ${deletedAt})`
  await tx`insert into copilot_chats (id, user_id, workspace_id, type, title, deleted_at)
    values (${generateId()}, ${ownerId}, ${workspaceId}, 'mothership', 'Pricing brainstorm', ${deletedAt})`
  await tx`insert into copilot_chats (id, user_id, organization_id, type, title, deleted_at)
    values (${generateId()}, ${ownerId}, ${organizationId}, 'mothership', ${DELETED_ORGANIZATION_CHAT_TITLE}, ${deletedAt})`

  await tx`insert into mcp_servers (id, workspace_id, created_by, name, description, transport, url,
      auth_type, connection_status, last_connected, tool_count, last_tools_refresh)
    values (${MCP_SERVER.id}, ${workspaceId}, ${ownerId}, ${MCP_SERVER.name}, 'Issues and projects',
        'streamable-http', 'https://mcp.northwind.example/mcp', 'headers', 'connected', now(),
        ${MCP_SERVER.tools.length}, now()),
      (${generateId()}, ${workspaceId}, ${ownerId}, 'Northwind wiki', null,
        'streamable-http', 'https://wiki.northwind.example/mcp', 'oauth', 'disconnected', null, 0, null)`

  const publishedServerId = generateId()
  await tx`insert into workflow_mcp_server (id, workspace_id, created_by, name, description)
    values (${publishedServerId}, ${workspaceId}, ${ownerId}, ${PUBLISHED_MCP_SERVER_NAME},
      'Workflows the support team calls from their assistants')`
  await tx`insert into workflow_mcp_tool (id, server_id, workflow_id, tool_name, tool_description)
    values (${generateId()}, ${publishedServerId}, ${workflowIds[0]}, 'customer_onboarding', 'Onboards a new customer'),
           (${generateId()}, ${publishedServerId}, ${workflowIds[1]}, 'weekly_report', 'Builds the weekly report')`

  await tx`insert into workspace_sandbox ${tx(
    (
      [
        [SANDBOX_NAME, 'python', ['pandas==2.2.3', 'numpy==2.1.3', 'scikit-learn==1.5.2']],
        ['web-scraper', 'javascript', ['cheerio@1.0.0', 'undici@6.21.0']],
      ] as const
    ).map(([name, language, dependencies]) => ({
      id: generateId(),
      workspace_id: workspaceId,
      name,
      language,
      dependencies: tx.json([...dependencies]),
      spec_hash: sha256Hex(`${workspaceId}:${name}`),
      created_by: ownerId,
    }))
  )}`

  await tx`insert into skill (id, workspace_id, user_id, name, description, content)
    values (${skillId}, ${workspaceId}, ${ownerId}, ${SKILL_NAME},
      'Sorts a support ticket by urgency and routes it to the right queue',
      '# Triage a ticket\n\nRead the ticket, rate its urgency, and route it.')`

  const slackAccountId = generateId()
  await tx`insert into account (id, account_id, provider_id, user_id, access_token, created_at, updated_at)
    values (${slackAccountId}, ${generateId()}, 'slack', ${ownerId}, 'visual-tour-not-a-token', now(), now())`
  await tx`insert into credential (id, workspace_id, type, display_name, provider_id, account_id, created_by)
    values (${slackCredentialId}, ${workspaceId}, 'oauth', ${SLACK_CONNECTION_NAME}, 'slack',
      ${slackAccountId}, ${ownerId})`
  await tx`insert into credential_member (id, credential_id, user_id, role, status, joined_at)
    values (${generateId()}, ${slackCredentialId}, ${ownerId}, 'admin', 'active', now())`

  // Organization › Connect lists only the apps the organization approved for Search.
  await tx`insert into organization_search_integration (organization_id, connector_type, approved)
    values (${organizationId}, 'google_drive', true), (${organizationId}, 'gmail', true),
           (${organizationId}, 'slack', true), (${organizationId}, 'github', true)`
  await seedOrganizationDriveAccount(tx)

  await tx`insert into custom_block (id, organization_id, workflow_id, type, name, description, created_by)
    values (${generateId()}, ${organizationId}, ${workflowIds[0]},
      ${`custom_block_${generateShortId(10).toLowerCase()}`},
      ${CUSTOM_BLOCK_NAME}, 'Looks up a customer and adds their plan and owner', ${ownerId})`

  const forkId = generateId()
  await tx`insert into workspace (id, project_id, name, owner_id, billed_account_user_id, organization_id,
      forked_from_workspace_id)
    values (${forkId}, ${workspaceId}, ${FORK_NAME}, ${ownerId}, ${ownerId}, ${organizationId}, ${workspaceId})`
  await tx`insert into permissions (id, user_id, entity_type, entity_id, permission_type)
    values (${generateId()}, ${ownerId}, 'workspace', ${forkId}, 'admin')`
}

/** A chunk's token count, estimated as processing does at about four characters a token. */
function chunkTokens(content: string): number {
  return Math.ceil(content.length / 4)
}

/** A document's token and character counts, the sums over its chunks, as processing records them. */
function chunkTotals(contents: readonly string[]): { tokens: number; characters: number } {
  return {
    tokens: contents.reduce((sum, content) => sum + chunkTokens(content), 0),
    characters: contents.reduce((sum, content) => sum + content.length, 0),
  }
}

/**
 * Chunks for a document, as processing stores them. Each needs exactly one embedding width, so
 * each gets a distinct one-hot vector at the knowledge base's default 1536 dimensions; nothing
 * searches them.
 */
async function insertChunks(
  tx: postgres.TransactionSql,
  knowledgeBaseId: string,
  documentId: string,
  contents: string[]
) {
  for (const [index, content] of contents.entries()) {
    const vector = `[${Array.from({ length: 1536 }, (_, slot) => (slot === index % 1536 ? 1 : 0)).join(',')}]`
    await tx`insert into embedding (id, knowledge_base_id, document_id, chunk_index, chunk_hash,
        content, content_length, token_count, start_offset, end_offset, embedding)
      values (${generateId()}, ${knowledgeBaseId}, ${documentId}, ${index},
        ${sha256Hex(`${documentId}:${index}`)}, ${content}, ${content.length},
        ${chunkTokens(content)}, ${index * 100}, ${index * 100 + content.length},
        ${vector}::vector)`
  }
}

/**
 * Two people outside Northwind, signed in for both suites: Emery owns Empty Co and its one
 * workspace, both with nothing in them, and Sasha belongs to no organization and has a personal
 * workspace with one workflow.
 */
async function seedOutsiders(tx: postgres.TransactionSql) {
  const emeryEmail = `emery@empty-${fixtureDomain}`
  const sashaEmail = `sasha@solo-${fixtureDomain}`
  await tx`insert into "user" (id, name, email, normalized_email, email_verified, created_at, updated_at)
    values (${emptyOwnerId}, 'Emery Empty', ${emeryEmail}, ${emeryEmail}, true, now(), now()),
           (${soloId}, 'Sasha Solo', ${sashaEmail}, ${sashaEmail}, true, now(), now())`
  await tx`insert into organization (id, name, slug, created_at)
    values (${emptyOrganizationId}, 'Empty Co', ${`empty-${organizationSlug}`}, now())`
  await tx`insert into member (id, user_id, organization_id, role)
    values (${generateId()}, ${emptyOwnerId}, ${emptyOrganizationId}, 'owner')`
  for (const [id, name, owner, organization] of [
    [emptyWorkspaceId, 'Empty workspace', emptyOwnerId, emptyOrganizationId],
    [soloWorkspaceId, 'Sasha’s workspace', soloId, null],
  ] as const) {
    await tx`insert into project (id, name, owner_id, organization_id)
      values (${id}, ${name}, ${owner}, ${organization})`
    await tx`insert into workspace (id, project_id, name, owner_id, billed_account_user_id, organization_id)
      values (${id}, ${id}, ${name}, ${owner}, ${owner}, ${organization})`
    await tx`insert into permissions (id, user_id, entity_type, entity_id, permission_type)
      values (${generateId()}, ${owner}, 'workspace', ${id}, 'admin')`
  }
  await tx`insert into workflow (id, user_id, workspace_id, name, last_synced, created_at, updated_at)
    values (${generateId()}, ${soloId}, ${soloWorkspaceId}, 'Personal digest', now(), now(), now())`
  const sessionUsers: Record<Person, string> = { emptyOwner: emptyOwnerId, solo: soloId }
  for (const who of Object.keys(personTokens) as Person[]) {
    await tx`insert into session (id, token, user_id, expires_at, created_at, updated_at)
      values (${generateId()}, ${personTokens[who]}, ${sessionUsers[who]}, now() + interval '1 day', now(), now())`
  }
}

/**
 * What the public pages show: a deployed chat, a run paused at a human step for the resume page,
 * with the reviewer's fields as a scrubbed pause stores them, and another organization's pending
 * invitation to the owner. The shared file is uploaded through the app, in {@link seedThroughApp}.
 */
async function seedPublicPages(tx: postgres.TransactionSql, ownerEmail: string) {
  await tx`insert into organization (id, name, slug, created_at)
    values (${invitingOrganizationId}, 'Contoso', ${`contoso-${organizationSlug}`}, now())`
  const inviterEmail = `dana.ortiz@${fixtureDomain}`
  await tx`insert into "user" (id, name, email, normalized_email, email_verified, created_at, updated_at)
    values (${inviterId}, 'Dana Ortiz', ${inviterEmail}, ${inviterEmail}, true, now(), now())`
  await tx`insert into member (id, user_id, organization_id, role)
    values (${generateId()}, ${inviterId}, ${invitingOrganizationId}, 'owner')`
  await tx`insert into invitation (id, kind, email, inviter_id, organization_id, role, token, expires_at)
    values (${invitationId}, 'organization', ${ownerEmail}, ${inviterId}, ${invitingOrganizationId},
      'member', ${invitationToken}, now() + interval '7 days')`
  await tx`insert into chat (id, workflow_id, user_id, identifier, title, customizations)
    values (${generateId()}, ${workflowIds[0]}, ${ownerId}, ${publicChatIdentifier}, 'Northwind support',
      ${tx.json({ welcomeMessage: publicChatWelcome })})`
  // The gates render before any password or code is checked, so they need none stored.
  for (const [identifier, authType, active, customizations] of [
    [
      deployedChatIdentifiers.branded,
      'public',
      true,
      {
        welcomeMessage: publicChatWelcome,
        headerText: 'Northwind order help',
        imageUrl: '/brandbook/logo/large.png',
      },
    ],
    [deployedChatIdentifiers.password, 'password', true, {}],
    [deployedChatIdentifiers.email, 'email', true, {}],
    [deployedChatIdentifiers.sso, 'sso', true, {}],
    [deployedChatIdentifiers.off, 'public', false, {}],
  ] as const) {
    await tx`insert into chat (id, workflow_id, user_id, identifier, title, customizations, auth_type, allowed_emails, is_active)
      values (${generateId()}, ${workflowIds[0]}, ${ownerId}, ${identifier}, 'Northwind support',
        ${tx.json(customizations)}, ${authType}, ${tx.json(authType === 'public' ? [] : [`@${fixtureDomain}`])}, ${active})`
  }
  const contextId = 'approval'
  await tx`insert into paused_executions (id, workflow_id, execution_id, execution_snapshot, pause_points, total_pause_count)
    values (${generateId()}, ${workflowIds[0]}, ${pausedExecutionId}, ${tx.json({})},
      ${tx.json({
        [contextId]: {
          contextId,
          blockId: contextId,
          blockName: 'Approve refund',
          response: { data: { operation: 'human' } },
          registeredAt: new Date().toISOString(),
          resumeStatus: 'paused',
          snapshotReady: true,
          pauseKind: 'human',
          displayScrubbed: true,
          display: {
            responseStructure: [
              { name: 'customer', type: 'string', value: 'Acme Corporation' },
              { name: 'amount', type: 'string', value: '$1,240.00' },
            ],
          },
          inputFields: [
            { name: 'approved', label: 'Approve the refund', type: 'boolean', required: true },
            { name: 'note', label: 'Note for the customer', type: 'string', required: false },
          ],
        },
      })}, 1)`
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
  ]
  await tx`insert into "user" ${tx(people)}`
  await tx`insert into meeting_share (meeting_id, user_id) values (${meetingId}, ${memberId})`
  const crowdMemberIds = crowdIds.map(() => generateId())
  await tx`insert into member ${tx(
    [
      ...crowdIds.map((userId, index) => [crowdMemberIds[index], userId]),
      ...[readerId, memberId, namelessId].map((userId) => [generateId(), userId]),
    ].map(([id, user_id]) => ({ id, user_id, organization_id: organizationId, role: 'member' }))
  )}`
  /**
   * A crowded org chart: the first 20 of the crowd, the awkward names among them, report to the
   * owner as team leads, and the other 100 report to them, so every person has a profile.
   */
  const departments = ['Engineering', 'Sales', 'Support', 'Marketing', 'Finance', 'Operations']
  const locations = ['New York', 'London', 'Singapore', 'São Paulo']
  const LEADS = 20
  await tx`insert into member_profile ${tx(
    crowdMemberIds.map((member_id, index) => ({
      member_id,
      title: index < LEADS ? 'Team lead' : 'Specialist',
      department: departments[(index % LEADS) % departments.length],
      location: locations[index % locations.length],
      manager_member_id: index < LEADS ? ownerMemberId : crowdMemberIds[index % LEADS],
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
      // Lists order by sort_order, then creation and id: equal values would shuffle by random id.
      sort_order: index,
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

  await seedCrowdedLists(tx)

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

/** A name for the `index`th row of a crowded list: the awkward names first, then numbered ones. */
function crowdedName(index: number, noun: string) {
  if (index === AWKWARD_NAMES.length) return LONG_NAME
  return AWKWARD_NAMES[index] ?? `${noun} ${String(index + 1).padStart(3, '0')}`
}

/**
 * The rest of the "lots of data" workspace: 150 knowledge bases, files and chats, 120 workspace
 * API keys, a table with 300 rows, and a knowledge base with 200 documents, one of them with
 * 200 chunks. The files are rows only, never opened, so they have no bytes to clean up.
 */
async function seedCrowdedLists(tx: postgres.TransactionSql) {
  const now = new Date()
  await tx`insert into knowledge_base ${tx(
    Array.from({ length: 150 }, (_, index) => ({
      id: index === 0 ? crowdedKnowledgeBaseId : generateId(),
      user_id: ownerId,
      workspace_id: workspaceId,
      name: index === 0 ? 'Support archive' : crowdedName(index, 'Handbook'),
      description: index % 4 === 0 ? LONG_NAME : 'Policies and guides',
    }))
  )}`
  await tx`insert into workspace_files ${tx(
    Array.from({ length: 150 }, (_, index) => {
      const id = generateId()
      return {
        id,
        key: `workspace/${workspaceId}/visual-tour-crowd-${id}.md`,
        user_id: ownerId,
        workspace_id: workspaceId,
        context: 'workspace',
        original_name: `${crowdedName(index, 'report')}.md`,
        content_type: 'text/markdown',
        size_bytes: 1_024 * (index + 1),
        uploaded_at: new Date(now.getTime() - index * 60_000),
      }
    })
  )}`
  await tx`insert into api_key ${tx(
    Array.from({ length: 120 }, (_, index) => {
      const key = `sk-sim-visual-tour-crowd-${generateId()}`
      return {
        id: generateId(),
        user_id: ownerId,
        workspace_id: workspaceId,
        created_by: ownerId,
        name: crowdedName(index, 'Deploy key'),
        key,
        key_hash: sha256Hex(key),
        type: 'workspace',
      }
    })
  )}`
  await tx`insert into copilot_chats ${tx(
    Array.from({ length: 150 }, (_, index) => ({
      id: generateId(),
      user_id: ownerId,
      workspace_id: workspaceId,
      type: 'mothership',
      title: crowdedName(index, 'Planning thread'),
      updated_at: new Date(now.getTime() - (index + 10) * 3_600_000),
    }))
  )}`
  await tx`insert into user_table_definitions (id, workspace_id, name, schema, created_by)
    values (${crowdedTableId}, ${workspaceId}, 'Accounts 300',
      ${tx.json({
        columns: [
          { id: 'col_account', name: 'Account', type: 'string' },
          { id: 'col_region', name: 'Region', type: 'string' },
          { id: 'col_arr', name: 'ARR', type: 'number' },
        ],
      })}, ${ownerId})`
  const crowdedRowOrderKeys = nKeysBetween(null, null, 300)
  await tx`insert into user_table_rows ${tx(
    Array.from({ length: 300 }, (_, index) => ({
      id: generateId(),
      table_id: crowdedTableId,
      workspace_id: workspaceId,
      created_by: ownerId,
      position: index,
      order_key: crowdedRowOrderKeys[index],
      data: tx.json({
        col_account: index === 3 ? LONG_NAME : `ACCT-${String(index + 1).padStart(4, '0')}`,
        col_region: ['North America', 'Europe', 'Asia Pacific'][index % 3],
        col_arr: (index + 1) * 1250,
      }),
    }))
  )}`
  const ticketChunks = Array.from(
    { length: 200 },
    (_, index) =>
      `Chunk ${index + 1}. The customer asked about a refund for an order that shipped late, and support confirmed the credit within two business days.`
  )
  const crowdedTotals = chunkTotals(ticketChunks)
  /** The other tickets record one chunk each, whose rows are not seeded: nothing opens them. */
  const ticketTotals = chunkTotals(ticketChunks.slice(0, 1))
  await tx`insert into document ${tx(
    Array.from({ length: 200 }, (_, index) => ({
      id: index === 0 ? crowdedDocumentId : generateId(),
      knowledge_base_id: crowdedKnowledgeBaseId,
      filename: `${crowdedName(index, 'ticket')}.md`,
      file_url: `https://example.test/ticket-${index + 1}.md`,
      file_size: 2_048,
      mime_type: 'text/markdown',
      processing_status: 'completed',
      chunk_count: index === 0 ? ticketChunks.length : 1,
      token_count: index === 0 ? crowdedTotals.tokens : ticketTotals.tokens,
      character_count: index === 0 ? crowdedTotals.characters : ticketTotals.characters,
    }))
  )}`
  await insertChunks(tx, crowdedKnowledgeBaseId, crowdedDocumentId, ticketChunks)
}

/** 150 workspace secrets for the stress tour, one with an 80-character name. */
const CROWDED_SECRETS = Object.fromEntries(
  Array.from({ length: 150 }, (_, index) => [
    index === 0
      ? `REGIONAL_SUBSIDIARY_${'LEDGER_'.repeat(14)}KEY`.slice(0, 80)
      : `SERVICE_TOKEN_${String(index).padStart(3, '0')}`,
    `visual-tour-${index}`,
  ])
)

/** Records an uploaded file's storage key for cleanup. */
async function rememberStorageKey(fileId: string) {
  const [stored] = await sql<
    { key: string }[]
  >`select key from workspace_files where id = ${fileId}`
  if (stored) uploadedFileKeys.push(stored.key)
}

/** A one-page PDF whose text layer holds `lines`, with the byte offsets its cross-reference needs. */
function minimalPdf(lines: readonly string[]): Buffer {
  const text = lines
    .map((line, index) => `BT /F1 16 Tf 72 ${720 - index * 28} Td (${line}) Tj ET`)
    .join('\n')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let body = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((object, index) => {
    offsets.push(body.length)
    body += `${index + 1} 0 obj\n${object}\nendobj\n`
  })
  const xref = body.length
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(body, 'latin1')
}

/**
 * A Word document of one paragraph per line on a Letter page with Word's default 1in margins,
 * with a styles part setting Word's default 11pt Calibri so the preview draws text at reading size.
 */
async function minimalDocx(lines: readonly string[]): Promise<Buffer> {
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'
  )
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
  )
  zip.file(
    'word/_rels/document.xml.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'
  )
  zip.file(
    'word/styles.xml',
    '<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style></w:styles>'
  )
  const paragraphs = lines.map((line) => `<w:p><w:r><w:t>${line}</w:t></w:r></w:p>`).join('')
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`
  )
  return zip.generateAsync({ type: 'nodebuffer' })
}

const VIEWER_DOCUMENT_LINES = [
  'Northwind renewal terms',
  'The renewal starts on the first of the month.',
  'Either party may decline the renewal in writing.',
]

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
        {
          variables: {
            OPENAI_API_KEY: 'sk-visual-tour',
            SLACK_BOT_TOKEN: 'xoxb-visual-tour',
            ...(suite === 'stress' ? CROWDED_SECRETS : {}),
          },
        },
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
        'organization API key',
        `/api/organizations/${organizationId}/api-keys`,
        'POST',
        { name: ORGANIZATION_KEY_NAME, scopes: ['org-members:read'] },
      ],
      [
        // Lists no workspace, so it restricts no one the other captures sign in as.
        'permission group',
        `/api/organizations/${organizationId}/permission-groups`,
        'POST',
        {
          name: PERMISSION_GROUP_NAME,
          description: 'Contractors use approved integrations only',
          workspaceIds: [],
        },
      ],
      [
        // Off, so no schedule ever sends to its address.
        'data drain',
        `/api/organizations/${organizationId}/data-drains`,
        'POST',
        {
          name: DATA_DRAIN_NAME,
          source: 'audit_logs',
          scheduleCadence: 'daily',
          enabled: false,
          destinationType: 'webhook',
          destinationConfig: { url: 'https://siem.northwind.example/ingest' },
          destinationCredentials: { signingSecret: 'visual-tour-signing-secret-0123456789abcdef' },
        },
      ],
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
    if (suite === 'pages') {
      try {
        const created = await requestOnOwnConnection(
          page.request,
          `${baseUrl.origin}/api/workspaces/${workspaceId}/files`,
          {
            method: 'POST',
            data: {
              name: 'launch-brief.md',
              content: `The rollout starts on Monday at 10% and reaches everyone by Friday.\n\n${MARKDOWN_SAMPLE}\n`,
              contentType: 'text/markdown',
            },
            headers,
          }
        )
        assert(created.ok(), `${created.status()} ${await created.text()}`)
        const { file } = createWorkspaceFileContract.response.schema.parse(await created.json())
        sharedFileId = file.id
        await rememberStorageKey(file.id)
        await sql`insert into public_share (id, resource_type, resource_id, entity_type, entity_id, workspace_id, created_by, token)
          values (${generateId()}, 'file', ${file.id}, 'workspace', ${workspaceId}, ${workspaceId}, ${ownerId}, ${fileShareToken})`
      } catch (error) {
        seedingNotes.push(`public file: ${truncate(getErrorMessage(error), 500)}`)
      }
      try {
        const created = await requestOnOwnConnection(
          page.request,
          `${baseUrl.origin}/api/workspaces/${workspaceId}/files`,
          {
            method: 'POST',
            data: {
              name: textFileName,
              content: 'Monday: 10% of workspaces\nWednesday: 50%\nFriday: everyone\n',
              contentType: 'text/plain',
            },
            headers,
          }
        )
        assert(created.ok(), `${created.status()} ${await created.text()}`)
        textFileId = createWorkspaceFileContract.response.schema.parse(await created.json()).file.id
        await rememberStorageKey(textFileId)
      } catch (error) {
        seedingNotes.push(`text file: ${truncate(getErrorMessage(error), 500)}`)
      }
      const viewerFiles = [
        ['pdf', 'renewal-terms.pdf', 'application/pdf', () => minimalPdf(VIEWER_DOCUMENT_LINES)],
        [
          'docx',
          'renewal-terms.docx',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          () => minimalDocx(VIEWER_DOCUMENT_LINES),
        ],
        [
          'image',
          'brand-logo.png',
          'image/png',
          () => readFile(resolve('public/brandbook/logo/large.png')),
        ],
        ['csv', 'renewals.csv', 'text/csv', () => Buffer.from(RENEWALS_CSV)],
        ['code', 'route-ticket.ts', 'text/plain', () => Buffer.from(ROUTE_TICKET_SOURCE)],
      ] as const
      for (const [kind, name, contentType, bytes] of viewerFiles) {
        try {
          const created = await requestOnOwnConnection(
            page.request,
            `${baseUrl.origin}/api/workspaces/${workspaceId}/files`,
            {
              method: 'POST',
              data: {
                name,
                contentType,
                content: (await bytes()).toString('base64'),
                encoding: 'base64',
              },
              headers,
            }
          )
          assert(created.ok(), `${created.status()} ${await created.text()}`)
          const id = createWorkspaceFileContract.response.schema.parse(await created.json()).file.id
          viewerFileIds[kind] = id
          await rememberStorageKey(id)
        } catch (error) {
          seedingNotes.push(`${kind} file: ${truncate(getErrorMessage(error), 500)}`)
        }
      }
      try {
        const created = await requestOnOwnConnection(
          page.request,
          `${baseUrl.origin}/api/workspaces/${workspaceId}/tests`,
          {
            method: 'POST',
            data: { name: WORKFLOW_TEST_NAME, title: WORKFLOW_TEST_TITLE },
            headers,
          }
        )
        assert(created.ok(), `${created.status()} ${await created.text()}`)
      } catch (error) {
        seedingNotes.push(`workflow test: ${truncate(getErrorMessage(error), 500)}`)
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
    if (suite === 'pages') {
      try {
        await seedResourceChats(editorWorkflowId)
      } catch (error) {
        seedingNotes.push(`resource chats: ${truncate(getErrorMessage(error), 500)}`)
      }
      try {
        await seedChatStates()
      } catch (error) {
        seedingNotes.push(`chat states: ${truncate(getErrorMessage(error), 500)}`)
      }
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

const RENEWALS_CSV = [
  'Account,Seats,Renews',
  'Acme Corporation,120,2027-01-31',
  'Globex,45,2027-03-15',
  'Initech,8,2027-06-30',
].join('\n')
const ROUTE_TICKET_SOURCE = [
  'export function routeTicket(priority: number): string {',
  "  return priority > 3 ? 'escalations' : 'support'",
  '}',
  '',
].join('\n')

/** A chat's two seeded turns, the question and the long answer {@link chatReady} waits for. */
async function insertSeededTurns(tx: postgres.TransactionSql, chatId: string) {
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

/** A chat resource panel tab, with what its content shows once loaded. */
interface PanelTab {
  kind: string
  resource: MothershipResource
  /** The tab's content has loaded, inside the panel. */
  loaded?: (panel: Locator) => Promise<void>
}

const visibleIn = (locator: Locator) => expect(locator.first()).toBeVisible({ timeout: 60_000 })

/**
 * One tab of every kind a workspace chat's panel opens, over the seeded records: the workflow,
 * a table, each file viewer (markdown, PDF, Word, image, CSV, source and plain text), a knowledge
 * base, a workflow folder, a run's log and a workflow test. A record seeding missed has no tab.
 */
function everyKindTabs(editorWorkflowId: string | undefined, workspace?: string): PanelTab[] {
  const scope = workspace ? { workspaceId: workspace } : {}
  const file = (kind: string, id: string | undefined, title: string, loaded: PanelTab['loaded']) =>
    id ? [{ kind, resource: { type: 'file' as const, id, title, ...scope }, loaded }] : []
  return [
    ...(editorWorkflowId
      ? [
          {
            kind: 'workflow',
            resource: {
              type: 'workflow' as const,
              id: editorWorkflowId,
              title: 'Support triage',
              ...scope,
            },
            loaded: (panel: Locator) =>
              visibleIn(panel.locator('.react-flow__node').filter({ hasText: 'Score ticket' })),
          },
        ]
      : []),
    {
      kind: 'table',
      resource: { type: 'table', id: tableIds[0], title: 'Customer accounts', ...scope },
      loaded: (panel) => visibleIn(panel.getByText('Acme Corporation')),
    },
    ...file('file-markdown', sharedFileId, 'launch-brief.md', (panel) =>
      visibleIn(panel.getByText(MARKDOWN_SAMPLE_END))
    ),
    ...file('file-pdf', viewerFileIds.pdf, 'renewal-terms.pdf', (panel) =>
      visibleIn(panel.locator('[data-page]'))
    ),
    ...file('file-docx', viewerFileIds.docx, 'renewal-terms.docx', (panel) =>
      visibleIn(panel.locator('[data-page]'))
    ),
    ...file('file-image', viewerFileIds.image, 'brand-logo.png', (panel) =>
      visibleIn(panel.getByRole('img', { name: 'brand-logo.png' }))
    ),
    ...file('file-csv', viewerFileIds.csv, 'renewals.csv', (panel) =>
      visibleIn(panel.getByText('Globex'))
    ),
    ...file('file-code', viewerFileIds.code, 'route-ticket.ts', (panel) =>
      visibleIn(panel.getByText(/routeTicket/))
    ),
    ...file('file-text', textFileId, textFileName, (panel) =>
      visibleIn(panel.getByText('Wednesday: 50%'))
    ),
    {
      kind: 'knowledge-base',
      resource: {
        type: 'knowledgebase',
        id: taggedKnowledgeBaseId,
        title: 'Support playbook',
        ...scope,
      },
      loaded: (panel) => visibleIn(panel.getByText('refund-policy')),
    },
    {
      kind: 'folder',
      resource: { type: 'folder', id: workflowFolderId, title: WORKFLOW_FOLDER_NAME, ...scope },
      loaded: (panel) => visibleIn(panel.getByText(FOLDER_WORKFLOW_NAME)),
    },
    {
      kind: 'log',
      resource: {
        type: 'log',
        id: tracedExecutionId,
        executionId: tracedExecutionId,
        title: 'Customer onboarding run',
        ...scope,
      },
      loaded: (panel) => visibleIn(panel.getByText('Customer onboarding')),
    },
    {
      kind: 'test',
      resource: { type: 'test', id: WORKFLOW_TEST_NAME, title: WORKFLOW_TEST_TITLE, ...scope },
    },
  ]
}

/**
 * Tabs whose records are gone: a file's and a folder's "not found" in the panel. A deleted
 * workflow or log drops its tab from the chat instead, so neither has a page to show.
 */
function missingTabs(): PanelTab[] {
  const gone = (text: string) => (panel: Locator) => visibleIn(panel.getByText(text))
  return [
    {
      kind: 'file',
      resource: { type: 'file', id: generateIdFor('missing-file'), title: 'old-contract.pdf' },
      loaded: gone('File not found'),
    },
    {
      kind: 'folder',
      resource: { type: 'folder', id: generateIdFor('missing-folder'), title: 'Old automations' },
      loaded: gone('Folder not found'),
    },
  ]
}

/** One stable id per name, so seeding and the steps agree on a missing record's id. */
const missingIds = new Map<string, string>()
function generateIdFor(name: string) {
  const id = missingIds.get(name) ?? generateId()
  missingIds.set(name, id)
  return id
}

/** The organization chat's tabs: workspace records it reaches, and one in a workspace it cannot. */
function organizationTabs(editorWorkflowId: string | undefined): PanelTab[] {
  const reached = everyKindTabs(editorWorkflowId, workspaceId).filter((tab) =>
    ['workflow', 'table', 'file-markdown', 'knowledge-base'].includes(tab.kind)
  )
  return [
    ...reached,
    {
      kind: 'no-access',
      resource: {
        type: 'table',
        id: generateIdFor('no-access-table'),
        title: 'Partner pipeline',
        workspaceId: emptyWorkspaceId,
      },
      loaded: (panel) => visibleIn(panel.getByText(/^No access to this /)),
    },
  ]
}

/**
 * The panel chats, with a workflow folder for the folder tab: run after {@link seedThroughApp}
 * has created the files and the editor workflow their tabs point at.
 */
async function seedResourceChats(editorWorkflowId: string | undefined) {
  const resources = (tabs: PanelTab[]) => tabs.map((tab) => tab.resource)
  await sql.begin(async (tx) => {
    await tx`insert into folder (id, resource_type, name, user_id, workspace_id)
      values (${workflowFolderId}, 'workflow', ${WORKFLOW_FOLDER_NAME}, ${ownerId}, ${workspaceId})`
    await tx`insert into workflow (id, user_id, workspace_id, folder_id, name, last_synced, created_at, updated_at)
      values (${generateId()}, ${ownerId}, ${workspaceId}, ${workflowFolderId}, ${FOLDER_WORKFLOW_NAME}, now(), now(), now())`
    const longTitles: MothershipResource[] = [
      { type: 'table', id: tableIds[1], title: LONG_NAME },
      { type: 'workflow', id: workflowIds[2], title: LONG_NAME },
      { type: 'table', id: tableIds[0], title: ONE_WORD },
    ]
    for (const [id, title, tabs] of [
      [resourceChatIds.every, 'Launch records', resources(everyKindTabs(editorWorkflowId))],
      [resourceChatIds.longTitles, LONG_NAME, longTitles],
      [resourceChatIds.missing, 'Cleanup review', resources(missingTabs())],
    ] as const) {
      await tx`insert into copilot_chats (id, user_id, workspace_id, type, title, resources)
        values (${id}, ${ownerId}, ${workspaceId}, 'mothership', ${title}, ${JSON.stringify(tabs)}::jsonb)`
      await insertSeededTurns(tx, id)
    }
    await tx`insert into copilot_chats (id, user_id, organization_id, type, title, config, resources)
      values (${resourceChatIds.organization}, ${ownerId}, ${organizationId}, 'mothership',
        'Launch records review', ${tx.json({ conversationMode: 'agent' })},
        ${JSON.stringify(resources(organizationTabs(editorWorkflowId)))}::jsonb)`
    await insertSeededTurns(tx, resourceChatIds.organization)
  })
}

/** One stored turn: a message row as the chat persists it. */
interface SeededTurn {
  role: 'user' | 'assistant'
  content: string
  contentBlocks?: Record<string, string>[]
  fileAttachments?: Record<string, string | number>[]
}

/**
 * The transcript-state chats, one state each: a turn the user stopped, a failed turn with its
 * inline error, an answer citing sources, a question with an image attached, an open question
 * card, the usage-limit card, a thread long enough to scroll away from the latest turn, a short
 * chat the live steps send into, and the chat the desktop steps open the browser and terminal
 * beside. Runs after {@link seedThroughApp} uploaded the image the attachment points at.
 */
async function seedChatStates() {
  const [image] = viewerFileIds.image
    ? await sql<{ id: string; key: string; size: number }[]>`
        select id, key, coalesce(size_bytes, 0)::int as size
        from workspace_files where id = ${viewerFileIds.image}`
    : []
  const source = (data: Record<string, string>) => `<source>${JSON.stringify(data)}</source>`
  const chats: [string, string, SeededTurn[]][] = [
    [
      stateChatIds.stopped,
      'Launch announcement',
      [
        { role: 'user', content: 'Draft the launch announcement' },
        {
          role: 'assistant',
          content: 'Here is a first draft:\n\nNorthwind 3.0 ships on Friday with',
          contentBlocks: [
            {
              type: 'text',
              channel: 'assistant',
              content: 'Here is a first draft:\n\nNorthwind 3.0 ships on Friday with',
            },
            { type: 'complete', status: 'cancelled' },
          ],
        },
      ],
    ],
    [
      stateChatIds.failed,
      'Renewal risks',
      [
        { role: 'user', content: 'Summarize the renewal risks in the CRM' },
        {
          role: 'assistant',
          content: 'Reading the renewal pipeline.',
          contentBlocks: [
            { type: 'text', channel: 'assistant', content: 'Reading the renewal pipeline.' },
            {
              type: 'error',
              content: `<mothership-error>${JSON.stringify({ message: FAILED_TURN_ERROR })}</mothership-error>`,
            },
          ],
        },
      ],
    ],
    [
      stateChatIds.sources,
      'Refund policy',
      [
        { role: 'user', content: 'What is our refund policy for annual plans?' },
        {
          role: 'assistant',
          content: [
            SOURCES_ANSWER_START,
            source({
              url: 'https://docs.northwind.example/billing/refunds',
              title: 'Refund policy',
              siteName: 'Northwind docs',
              snippet: 'Annual plans are refundable within 30 days of purchase.',
            }),
            ' After that, unused months are credited to the account.',
            source({
              url: 'https://wiki.northwind.example/support/escalations',
              title: 'Support escalations',
              siteName: 'Confluence',
              connectorType: 'confluence',
              snippet: 'Credits for unused months are issued by the billing team.',
            }),
          ].join(''),
        },
      ],
    ],
    [
      stateChatIds.image,
      'Logo check',
      [
        {
          role: 'user',
          content: IMAGE_QUESTION,
          fileAttachments: image
            ? [
                {
                  id: image.id,
                  key: image.key,
                  filename: 'brand-logo.png',
                  media_type: 'image/png',
                  size: image.size,
                },
              ]
            : undefined,
        },
        {
          role: 'assistant',
          content: 'It holds up: the mark keeps its contrast on dark surfaces.',
        },
      ],
    ],
    [
      stateChatIds.question,
      'Weekly launch report',
      [
        { role: 'user', content: 'Set up the weekly launch report' },
        {
          role: 'assistant',
          content: `I can build that report. One thing first:<question>${JSON.stringify({
            type: 'single_select',
            prompt: QUESTION_PROMPT,
            options: [
              { id: 'slack', label: 'Slack #launch' },
              { id: 'email', label: 'Email the launch team' },
            ],
          })}</question>`,
        },
      ],
    ],
    [
      stateChatIds.usage,
      'Customer health dashboard',
      [
        { role: 'user', content: 'Build the customer health dashboard' },
        {
          role: 'assistant',
          content: `<usage_upgrade>${JSON.stringify({
            reason: 'usage_limit',
            action: 'upgrade_plan',
            message: USAGE_LIMIT_MESSAGE,
          })}</usage_upgrade>`,
        },
      ],
    ],
    [
      stateChatIds.long,
      'Launch risk review',
      Array.from({ length: 6 }, (_, index): SeededTurn[] => [
        { role: 'user', content: `Which launch risks are still open? (part ${index + 1})` },
        { role: 'assistant', content: LONG_ANSWER },
      ]).flat(),
    ],
    [
      stateChatIds.live,
      'Launch status',
      [
        { role: 'user', content: 'Where does the launch stand?' },
        { role: 'assistant', content: LIVE_CHAT_ANSWER },
      ],
    ],
    [
      stateChatIds.desktop,
      'Docs site build',
      [
        { role: 'user', content: 'Build the docs site and open it' },
        { role: 'assistant', content: DESKTOP_CHAT_ANSWER },
      ],
    ],
  ]
  await sql.begin(async (tx) => {
    for (const [chatId, title, turns] of chats) {
      await tx`insert into copilot_chats (id, user_id, workspace_id, type, title)
        values (${chatId}, ${ownerId}, ${workspaceId}, 'mothership', ${title})`
      for (const [index, turn] of turns.entries()) {
        const messageId = generateId()
        await tx`insert into copilot_messages (id, chat_id, message_id, role, content, seq)
          values (${generateId()}, ${chatId}, ${messageId}, ${turn.role},
            ${tx.json({ id: messageId, ...turn, timestamp: new Date().toISOString() })}, ${index + 1})`
      }
    }
  })
}

/** Settings sections from the catalog, so one the sidebar hides is still tried and reported. */
const WORKSPACE_SECTIONS = [
  'general',
  'workspace',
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
 * need a paid plan instead of its flag. Desktop and Browser, offered only in the desktop app, are
 * the desktop lane's.
 */
const UNAVAILABLE_SECTIONS: Record<string, string> = {
  billing: 'billing needs BILLING_ENABLED and Stripe, which CI does not run',
}

/** What a settings page's list must show before its capture, by its path after `settings/`. */
const SETTINGS_CONTENT: Record<string, string> = {
  teammates: 'Jordan Lee',
  'recently-deleted': DELETED_WORKFLOW_NAME,
  mcp: MCP_SERVER.name,
  'workflow-mcp-servers': PUBLISHED_MCP_SERVER_NAME,
  sandboxes: SANDBOX_NAME,
  forks: FORK_NAME,
  secrets: 'OPENAI_API_KEY',
  apikeys: workspaceKeyName,
  'custom-tools': 'Look up customer',
  'custom-blocks': CUSTOM_BLOCK_NAME,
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

/** {@link SETTINGS_CONTENT} for organization settings, whose Recently deleted lists only chats. */
const ORGANIZATION_SETTINGS_CONTENT: Record<string, string> = {
  ...SETTINGS_CONTENT,
  'recently-deleted': DELETED_ORGANIZATION_CHAT_TITLE,
  'access-control': PERMISSION_GROUP_NAME,
  'api-keys': ORGANIZATION_KEY_NAME,
  'data-drains': DATA_DRAIN_NAME,
}

/**
 * Organization settings the seed leaves without a record, captured as `empty`: an access grant
 * needs a permission group that marks its items requestable, more setup than one row is worth.
 */
const UNSEEDED_ORGANIZATION_SETTINGS = new Set(['grants'])

/**
 * Captures named for the page a section shows where its path says otherwise: an organization has
 * no General page, and its settings open on the person's own Preferences.
 */
const ORGANIZATION_SETTINGS_PAGES: Record<string, string> = { general: 'preferences' }

function settingsStep(
  area: string,
  path: string,
  prefix: string,
  contentBySection = SETTINGS_CONTENT,
  pageBySection: Record<string, string> = {}
): Step {
  const section = path.slice(prefix.length)
  const content = contentBySection[section]
  return {
    area,
    page: pageBySection[section] ?? slug(path, prefix),
    path,
    optional: true,
    unavailableReason: UNAVAILABLE_SECTIONS[section],
    ready: content ? shows(content) : undefined,
  }
}

/** Each list or record page's main browser read, by pathname, for its error and loading states. */
const READS = {
  logs: /^\/api\/logs$/,
  chat: /^\/api\/mothership\/chats\/[^/]+$/,
  tableRows: /^\/api\/table\/[^/]+\/rows$/,
  chunks: /^\/api\/knowledge\/[^/]+\/documents\/[^/]+\/chunks$/,
  skills: /^\/api\/skills$/,
  teammates: /^\/api\/workspaces\/[^/]+\/permissions$/,
  secrets: /^\/api\/workspaces\/[^/]+\/environment$/,
  apiKeys: /^\/api\/workspaces\/[^/]+\/api-keys$/,
  customTools: /^\/api\/tools\/custom$/,
  mcp: /^\/api\/mcp\/servers$/,
  recentlyDeleted: /^\/api\/workspaces\/[^/]+\/recently-deleted$/,
  peopleGraph: /^\/api\/organizations\/[^/]+\/people\/graph$/,
  person: /^\/api\/organizations\/[^/]+\/people\/[^/]+$/,
  meetings: /^\/api\/organizations\/[^/]+\/meetings$/,
  links: /^\/api\/organizations\/[^/]+\/sim-links$/,
  members: /^\/api\/organizations\/[^/]+\/roster$/,
  orgWorkspaces: /^\/api\/organizations\/[^/]+\/workspaces\/directory$/,
  personalApiKeys: /^\/api\/users\/me\/api-keys$/,
}

/** Sets every step's state, for steps shared across states. */
function inState(state: string, steps: Step[]): Step[] {
  return steps.map((step) => ({ ...step, state }))
}

/**
 * The workflow editor's states on the seeded three-block workflow: a block in the Editor tab, the
 * block and canvas menus, Variables, the test chat, the deploy dialog and the terminal after a run,
 * with a phone pass over the canvas and its panel, and the deploy dialog's versions in a narrow
 * window. Nothing without the seeded workflow.
 */
function workflowEditorSteps(editorWorkflowId: string | undefined): {
  desktop: Step[]
  phone: Step[]
  narrow: Step[]
} {
  if (!editorWorkflowId) return { desktop: [], phone: [], narrow: [] }
  const path = `${ws}/w/${editorWorkflowId}`
  const panel = (page: Page) =>
    page.getByRole('complementary', { name: 'Workflow panel', exact: true })
  const block = (page: Page) =>
    page.locator('.react-flow__node').filter({ hasText: 'Score ticket' })
  const ready = async (page: Page) => {
    await expect(panel(page)).toBeVisible({ timeout: 90_000 })
    await expect(block(page)).toBeVisible({ timeout: 60_000 })
  }
  const menuOpen = (page: Page) =>
    expect(page.getByRole('menu').filter({ visible: true }).first()).toBeVisible()
  const step = (page: string, act: Step['act'], extra: Partial<Step> = {}): Step => ({
    area: 'workspace',
    page,
    state: 'data',
    path,
    ready,
    act,
    ...extra,
  })
  return {
    desktop: [
      step('workflow-editor-block', async (page) => {
        await block(page).click()
        await expect(panel(page).getByRole('radio', { name: 'Editor', exact: true })).toBeChecked()
      }),
      step('workflow-editor-block-menu', async (page) => {
        await block(page).click({ button: 'right' })
        await menuOpen(page)
      }),
      step('workflow-editor-canvas-menu', async (page) => {
        await page
          .locator('.react-flow__pane')
          .click({ button: 'right', position: { x: 24, y: 24 } })
        await menuOpen(page)
      }),
      step('workflow-editor-variables', async (page) => {
        await panel(page).getByRole('button', { name: 'Open variables', exact: true }).click()
        await expect(page.getByRole('button', { name: 'Close variables panel' })).toBeVisible()
      }),
      step('workflow-editor-deploy', async (page) => {
        // The first theme's pass deploys the workflow, so the next one finds the chip reading Live.
        await panel(page)
          .getByRole('button', { name: /^(Deploy|Update|Live)$/ })
          .click()
        await expect(page.getByRole('dialog').filter({ visible: true }).first()).toBeVisible()
      }),
      ...(['API', 'MCP', 'Chat'] as const).map((tab) =>
        step(
          `workflow-editor-deploy-${tab.toLowerCase()}`,
          async (page) => {
            await panel(page)
              .getByRole('button', { name: /^(Deploy|Update|Live)$/ })
              .click()
            const dialog = page.getByRole('dialog', { name: 'Workflow deployment' })
            await expect(dialog).toBeVisible()
            await dialog.getByRole('radio', { name: tab, exact: true }).click()
            await expect(dialog.getByRole('radio', { name: tab, exact: true })).toBeChecked()
          },
          { optional: true }
        )
      ),
      step(
        'workflow-editor-actions-menu',
        async (page) => {
          await panel(page).getByRole('button', { name: 'Workflow actions', exact: true }).click()
          await menuOpen(page)
        },
        { optional: true }
      ),
      // Late: a run writes a log the other lanes' Logs captures could pick up.
      step(
        'workflow-editor-terminal',
        async (page) => {
          await panel(page).getByRole('button', { name: 'Run', exact: true }).click()
          await expect(page.getByRole('button', { name: 'Clear logs' })).toBeVisible({
            timeout: 60_000,
          })
        },
        // The run depends on the deployment's code sandbox; a failed run still shows its logs.
        { optional: true, expectedServerErrors: /\/api\/workflows\/[^/]+\/execute/ }
      ),
      // After the run: the open test chat persists into the steps after it.
      step('workflow-editor-test-chat', async (page) => {
        await panel(page).getByRole('button', { name: 'Open test chat', exact: true }).click()
        await expect(page.getByRole('dialog', { name: 'Test chat', exact: true })).toBeVisible()
      }),
      step(
        'workflow-editor-test-chat-menu',
        async (page) => {
          const chat = page.getByRole('dialog', { name: 'Test chat', exact: true })
          if (!(await chat.isVisible())) {
            await panel(page).getByRole('button', { name: 'Open test chat', exact: true }).click()
          }
          await chat.getByRole('button', { name: 'Chat actions', exact: true }).click()
          await expect(
            page.getByRole('menuitem', { name: 'Add chat inputs to Start', exact: true })
          ).toBeVisible()
        },
        { optional: true }
      ),
      // Last: the panel keeps its chosen tab for the steps after it in the same browser.
      step(
        'workflow-editor-toolbar',
        async (page) => {
          await panel(page).getByRole('radio', { name: 'Toolbar', exact: true }).click()
          await expect(
            panel(page).getByRole('radio', { name: 'Toolbar', exact: true })
          ).toBeChecked()
        },
        { optional: true }
      ),
      step(
        'workflow-editor-copilot',
        async (page) => {
          await panel(page).getByRole('radio', { name: 'Chat', exact: true }).click()
          await expect(panel(page).getByRole('radio', { name: 'Chat', exact: true })).toBeChecked()
        },
        { optional: true }
      ),
    ],
    phone: [
      {
        area: 'workspace',
        page: 'workflow-editor-canvas',
        state: 'data',
        path,
        ready: (page) => expect(block(page)).toBeVisible({ timeout: 90_000 }),
      },
      {
        area: 'workspace',
        page: 'workflow-editor-panel',
        state: 'data',
        path,
        ready: (page) => expect(block(page)).toBeVisible({ timeout: 90_000 }),
        act: async (page) => {
          await page.getByRole('button', { name: 'Workflow', exact: true }).click()
          await expect(panel(page)).toBeInViewport()
        },
      },
    ],
    // About 500 px: Version and Deployed by give way so Status and each row's ⋯ stay in the dialog.
    narrow: [
      step(
        'workflow-editor-deploy-versions',
        async (page) => {
          await page.getByRole('button', { name: 'Workflow', exact: true }).click()
          await expect(panel(page)).toBeInViewport()
          await panel(page)
            .getByRole('button', { name: /^(Deploy|Update|Live)$/ })
            .click()
          const dialog = page.getByRole('dialog', { name: 'Workflow deployment' })
          await expect(dialog).toBeVisible()
          const header = dialog.getByText('Deployed by', { exact: true })
          await expect(header).toBeVisible({ timeout: 30_000 })
          await header.scrollIntoViewIfNeeded()
          const rowMenu = dialog.getByRole('button', { name: /^Actions for / }).first()
          await expect(rowMenu).toBeVisible()
          const dialogBox = await dialog.boundingBox()
          for (const target of [dialog.getByText('Status', { exact: true }).first(), rowMenu]) {
            const box = await target.boundingBox()
            if (!dialogBox || !box || box.x + box.width > dialogBox.x + dialogBox.width + 0.5) {
              throw new BreakageError('A deploy version column overflowed the narrow dialog')
            }
          }
        },
        // Below 768 px the panel stays closed until its opener is pressed.
        { ready: (page) => expect(block(page)).toBeVisible({ timeout: 90_000 }) }
      ),
    ],
  }
}

/**
 * Every workspace and organization list page in a workspace and organization with nothing in
 * them, as their owner sees them. Where the empty line is certain, the capture waits for it.
 */
function emptySteps(): Step[] {
  const workspacePages: [string, string, string?][] = [
    ['home', 'home'],
    ['logs', 'logs'],
    ['tables', 'tables', 'No tables yet'],
    ['knowledge', 'knowledge', 'No knowledge bases yet'],
    ['files', 'files', 'No files yet'],
    ['integrations', 'integrations'],
    ['skills', 'skills'],
  ]
  const settingsPages: [string, string?][] = [
    ['general'],
    ['workspace'],
    ['teammates'],
    ['secrets'],
    ['apikeys', 'No workspace API keys yet'],
    ['custom-tools', 'No custom tools yet'],
    ['mcp', 'No MCP connections yet'],
    ['recently-deleted'],
  ]
  const organizationPages = [
    'home',
    'people',
    'meetings',
    'links',
    'integrations',
    'settings/members',
    'settings/workspaces',
  ]
  return inState('empty', [
    ...workspacePages.map(([page, section, line]) => ({
      area: 'workspace',
      page,
      path: `${emptyWs}/${section}`,
      ready: line ? shows(line) : undefined,
    })),
    ...settingsPages.map(([section, line]) => ({
      area: 'settings',
      page: section,
      path: `${emptyWs}/settings/${section}`,
      ready: line ? shows(line) : undefined,
    })),
    ...organizationPages.map((section) => ({
      area: section.startsWith('settings/') ? 'orgsettings' : 'org',
      page: section.replace('settings/', ''),
      path: `${emptyOrg}/${section}`,
      // Home's sections mount after its reads settle; an empty organization shows Recents' empty line.
      ready:
        section === 'home'
          ? async (page: Page) => {
              await expect(page.getByText('No recents yet', { exact: true })).toBeVisible({
                timeout: 30_000,
              })
              await expect(page.getByRole('heading', { name: 'Get started' })).toHaveCount(0)
            }
          : undefined,
    })),
  ])
}

async function composerReady(page: Page) {
  await expect(page.getByRole('textbox').filter({ visible: true }).first()).toBeVisible()
}

/** Home's first screen: the composer, and no Get started section (removed from Home). */
async function homeWithoutGetStarted(page: Page) {
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Get started' })).toHaveCount(0)
}

function buildSteps(editorWorkflowId: string | undefined) {
  const workspace: Step[] = [
    {
      area: 'workspace',
      page: 'home',
      path: `${ws}/home`,
      ready: homeWithoutGetStarted,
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
        await expectSidebarListsWorkflow(page, editorWorkflowId ?? workflowIds[0])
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
    {
      area: 'workspace',
      page: 'file-markdown',
      path: `${ws}/files/${sharedFileId ?? 'not-seeded'}`,
      ready: shows(MARKDOWN_SAMPLE_END),
      act: (page) => assertProseGap(page, MARKDOWN_SAMPLE_PARAGRAPHS, 16),
    },
    {
      area: 'workspace',
      page: 'chat-markdown',
      path: `${ws}/chat/${markdownChatId}`,
      ready: shows(MARKDOWN_SAMPLE_END),
      act: (page) => assertProseGap(page, MARKDOWN_SAMPLE_PARAGRAPHS, 12),
    },
    {
      area: 'workspace',
      page: 'integrations',
      path: `${ws}/integrations`,
      ready: shows(SLACK_CONNECTION_NAME),
    },
    { area: 'workspace', page: 'skills', path: `${ws}/skills`, ready: shows(SKILL_NAME) },
    {
      area: 'workspace',
      page: 'tests',
      path: `${ws}/tests`,
      ready: shows(WORKFLOW_TEST_TITLE),
    },
    {
      area: 'workspace',
      page: 'test',
      path: `${ws}/tests/${WORKFLOW_TEST_NAME}`,
      ready: async (page) => {
        await expect(
          page.getByRole('navigation', { name: 'Location' }).getByText(WORKFLOW_TEST_TITLE)
        ).toBeVisible({ timeout: 60_000 })
      },
    },
  ]

  const settings: Step[] = [
    ...discovered.workspaceSettings,
    ...WORKSPACE_SECTIONS.map((section) => `${ws}/settings/${section}`).filter(
      (path) => !discovered.workspaceSettings.includes(path)
    ),
  ].map((path) => settingsStep('settings', path, `${ws}/settings/`))

  const organization: Step[] = [
    { area: 'org', page: 'home-agent', path: `${org}/home`, ready: homeWithoutGetStarted },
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
    {
      area: 'org',
      page: 'connections',
      path: `${org}/integrations`,
      ready: shows('1 account'),
    },
    {
      area: 'org',
      page: 'secrets',
      path: `${org}/integrations/secrets`,
      ready: shows('NOTION_TOKEN'),
    },
    { area: 'org', page: 'people', path: `${org}/people`, ready: shows('Jordan Lee') },
    {
      area: 'org',
      page: 'people-search',
      path: `${org}/people?search=Jordan`,
      ready: shows('1 person'),
    },
    {
      area: 'org',
      page: 'people-import',
      path: `${org}/people?panel=import`,
      ready: shows('Import people'),
    },
    {
      area: 'org',
      page: 'person',
      path: `${org}/people/${teammateMemberIds[0]}`,
      ready: shows('Jordan Lee'),
    },
    { area: 'org', page: 'meetings', path: `${org}/meetings`, ready: shows('Launch review') },
    { area: 'org', page: 'links', path: `${org}/links`, ready: shows('roadmap') },
  ]

  const organizationSettings: Step[] = [
    ...discovered.organizationSettings,
    `${org}/settings/members/${teammateIds[0]}`,
    `${org}/settings/workspaces/${workspaceId}`,
  ]
    .filter((path, index, all) => all.indexOf(path) === index)
    .map((path) =>
      settingsStep(
        'orgsettings',
        path,
        `${org}/settings/`,
        ORGANIZATION_SETTINGS_CONTENT,
        ORGANIZATION_SETTINGS_PAGES
      )
    )

  const widgetsReady = async (page: Page) => {
    await shows('Weekly support summary')(page)
    await shows('Customer call: Contoso')(page)
  }
  const orgHomeWidgets: Step = {
    area: 'state',
    page: 'org-home-widgets',
    path: `${org}/home`,
    setup: connectedMailAndCalendar,
    ready: widgetsReady,
  }

  const states: Step[] = [
    ...(
      [
        ['mcp', MCP_SERVER.name],
        ['workflow-mcp-servers', PUBLISHED_MCP_SERVER_NAME],
        ['sandboxes', SANDBOX_NAME],
        ['custom-tools', 'Look up customer'],
        ['custom-blocks', CUSTOM_BLOCK_NAME],
      ] as const
    ).map(([section, name]) => ({
      area: 'state',
      page: `settings-detail-${section}`,
      path: `${ws}/settings/${section}`,
      ready: shows(name),
      act: openSettingsRecord(name),
    })),
    { area: 'state', page: 'empty-list', path: `${ws}/knowledge/${knowledgeBaseId}` },
    {
      area: 'state',
      page: 'dialog-document-tags',
      path: `${ws}/knowledge/${taggedKnowledgeBaseId}`,
      ready: shows('refund-policy.md'),
      act: async (page) => {
        await page
          .getByRole('row')
          .filter({ hasText: 'refund-policy.md' })
          .click({ button: 'right' })
        await chooseMenuItem(page, 'Tags')
        await expect(page.getByRole('dialog', { name: 'Document tags' })).toContainText('Region')
      },
    },
    {
      area: 'state',
      page: 'dialog-base-tags',
      path: `${ws}/knowledge`,
      ready: shows('Support playbook'),
      act: async (page) => {
        await page
          .getByRole('row')
          .filter({ hasText: 'Support playbook' })
          .click({ button: 'right' })
        await chooseMenuItem(page, 'Tags')
        await expect(page.getByRole('dialog', { name: 'Tags' })).toContainText('Region')
      },
    },
    {
      area: 'state',
      page: 'search-no-results',
      path: `${ws}/integrations`,
      act: async (page) => {
        await page.getByPlaceholder(/^Search integrations/).fill('zzqx no match')
      },
    },
    orgHomeWidgets,
    {
      area: 'state',
      page: 'org-home-widget-menu',
      path: `${org}/home`,
      setup: connectedMailAndCalendar,
      ready: widgetsReady,
      act: async (page) => {
        await page.getByRole('button', { name: 'Actions for Email', exact: true }).click()
        await expect(page.getByRole('menuitem', { name: 'Hide', exact: true })).toBeVisible()
      },
    },
    // The owner is the organization's owner, so workspace Home shows the organization's widgets.
    {
      area: 'state',
      page: 'workspace-home-widgets',
      path: `${ws}/home`,
      setup: connectedMailAndCalendar,
      ready: widgetsReady,
    },
    {
      area: 'state',
      page: 'org-recently-deleted-meetings',
      path: `${org}/settings/recently-deleted?tab=meeting`,
      ready: shows(DELETED_MEETING_TITLE),
    },
    ...(
      [
        ['workspace', `${ws}/chat/${workspaceChatId}`],
        ['org', `${org}/chat/${organizationAgentChatId}`],
      ] as const
    ).map(([where, path]) => ({
      area: 'state',
      page: `${where}-chat-sidebar-new-chat`,
      path,
      ready: chatReady,
      act: async (page: Page) => {
        const add = page.locator(SIDEBAR).getByRole('button', { name: 'New chat', exact: true })
        await add.hover()
        await expect(add).toBeVisible()
      },
    })),
    ...(
      [
        ['mcp', MCP_SERVER.name, '#mcp-server-name'],
        ['workflow-mcp-servers', PUBLISHED_MCP_SERVER_NAME, '#workflow-mcp-server-name'],
      ] as const
    ).map(([section, name, field]) => ({
      area: 'state',
      page: `settings-detail-${section}-dirty`,
      path: `${ws}/settings/${section}`,
      ready: shows(name),
      act: async (page: Page) => {
        await openSettingsRecord(name)(page)
        await page.locator(field).fill(`${name} (EU)`)
        await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled()
        await expect(page.getByRole('button', { name: 'Discard', exact: true })).toBeVisible()
      },
    })),
    {
      area: 'state',
      page: 'org-home-customize',
      path: `${org}/home`,
      setup: connectedMailAndCalendar,
      ready: shows('Weekly support summary'),
      act: async (page) => {
        await page.getByRole('button', { name: 'Customize Home', exact: true }).click()
        await expect(
          page.getByRole('menuitemcheckbox', { name: 'Calendar', exact: true })
        ).toBeVisible()
      },
    },
    {
      area: 'state',
      page: 'org-home-recents-hover',
      path: `${org}/home`,
      setup: connectedMailAndCalendar,
      ready: async (page) => {
        await shows('Launch plan')(page)
        await shows('Weekly support summary')(page)
        await shows('Customer call: Contoso')(page)
      },
      act: async (page) => {
        await page.getByRole('link', { name: 'Launch plan', exact: true }).hover()
        await expect(
          page.getByRole('button', { name: 'Remove Launch plan from Recents', exact: true })
        ).toHaveCSS('opacity', '1')
      },
    },
    {
      area: 'state',
      page: 'org-home-recents-focus',
      path: `${org}/home`,
      setup: connectedMailAndCalendar,
      ready: async (page) => {
        await shows('Launch plan')(page)
        await shows('Weekly support summary')(page)
        await shows('Customer call: Contoso')(page)
      },
      act: async (page) => {
        const recents = page.getByRole('group', { name: 'Recents', exact: true })
        await tabTo(page, recents.getByRole('link', { name: 'Launch plan', exact: true }))
        await expect(
          recents.getByRole('button', { name: 'Remove Launch plan from Recents', exact: true })
        ).toHaveCSS('opacity', '1')
      },
    },
    {
      area: 'state',
      page: 'chat-rate-response',
      path: `${ws}/chat/${markdownChatId}`,
      ready: shows(MARKDOWN_SAMPLE_END),
      act: async (page) => {
        await page.getByRole('button', { name: 'Rate response', exact: true }).last().click()
        await expect(
          page.getByRole('menuitem', { name: 'Bad response', exact: true })
        ).toBeVisible()
      },
    },
    {
      area: 'state',
      page: 'chat-share-feedback',
      path: `${ws}/chat/${markdownChatId}`,
      ready: shows(MARKDOWN_SAMPLE_END),
      act: async (page) => {
        await page.getByRole('button', { name: 'Rate response', exact: true }).last().click()
        await chooseMenuItem(page, 'Bad response')
        await expect(page.getByRole('dialog', { name: 'Share feedback' })).toBeVisible()
      },
    },
    {
      area: 'state',
      page: 'org-search-no-results',
      path: `${org}/home?q=zzqx%20no%20match`,
      ready: shows('No matching results'),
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
        await page.getByRole('button', { name: /^Theme: / }).click()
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
        await page
          .getByRole('dialog')
          .getByRole('textbox', { name: 'Name', exact: true })
          .fill('Staging deploys')
      },
    },
    {
      area: 'state',
      page: 'confirm-dialog',
      path: `${ws}/settings/apikeys`,
      ready: shows(workspaceKeyName),
      act: async (page) => {
        await page
          .getByRole('button', { name: `Actions for ${workspaceKeyName}`, exact: true })
          .click()
        await page.getByRole('menuitem', { name: 'Revoke', exact: true }).click()
        await expect(page.getByRole('dialog')).toBeVisible()
      },
    },
    {
      area: 'state',
      page: 'confirm-remove-teammate',
      path: `${ws}/settings/teammates`,
      ready: shows('Jordan Lee'),
      act: async (page) => {
        await page
          .getByRole('button', {
            name: `Actions for maximiliana.theodora@${fixtureDomain}`,
            exact: true,
          })
          .click()
        await page.getByRole('menuitem', { name: 'Remove', exact: true }).click()
        const dialog = page.getByRole('dialog', { name: /^Remove / })
        await expect(dialog).toBeVisible()
        await expect(dialog).toContainText('Maximiliana Theodora')
      },
    },
    {
      area: 'state',
      page: 'confirm-revoke-invite',
      path: `${ws}/settings/teammates`,
      ready: shows(pendingInviteEmail),
      act: async (page) => {
        await page
          .getByRole('button', { name: `Actions for ${pendingInviteEmail}`, exact: true })
          .click()
        await page.getByRole('menuitem', { name: 'Revoke invite', exact: true }).click()
        const dialog = page.getByRole('dialog', {
          name: `Revoke ${pendingInviteEmail}`,
          exact: true,
        })
        await expect(dialog).toBeVisible()
        await expect(dialog).toContainText(pendingInviteEmail)
      },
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
    ...(textFileId ? fileSteps(textFileId) : []),
    ...viewerSteps(),
    ...selectionSteps(),
    {
      area: 'state',
      page: 'command-palette-canvas-navigation',
      path: `${ws}/w/${editorWorkflowId ?? workflowIds[0]}`,
      ready: async (page) => {
        await expect(
          page.getByRole('complementary', { name: 'Workflow panel', exact: true })
        ).toBeVisible({ timeout: 90_000 })
        if (editorWorkflowId) await expect(page.locator('.react-flow__node').first()).toBeVisible()
      },
      act: async (page) => {
        // The canvas owns Enter and the arrow keys, so ⌘K over it must still move through and open
        // a Navigation row from the keyboard.
        await page.locator('.react-flow__pane').click({ position: { x: 24, y: 24 } })
        await openCommandPalette(page)
        const palette = page.getByRole('dialog', { name: 'Search' })
        const navigation = palette.getByRole('group', { name: 'Navigation', exact: true })
        await expect(navigation.getByRole('option').first()).toHaveAttribute(
          'aria-selected',
          'true'
        )
        const logs = navigation.getByRole('option', { name: /^Logs/ })
        for (let step = 0; step < 15; step++) {
          if ((await logs.getAttribute('aria-selected')) === 'true') break
          await page.keyboard.press('ArrowDown')
        }
        await expect(logs).toHaveAttribute('aria-selected', 'true')
        await page.keyboard.press('Enter')
        await expect(page).toHaveURL(new RegExp(`${ws}/logs`))
        await expect(palette).toBeHidden()
        // Back on the canvas with the palette open again, for the capture.
        await page.goBack()
        await page
          .locator('.react-flow__pane')
          .click({ position: { x: 24, y: 24 }, timeout: 60_000 })
        await openCommandPalette(page)
        await expect(palette).toBeVisible()
      },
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
      ready: shows('Jordan Lee'),
    },
  ]

  const editorStates = workflowEditorSteps(editorWorkflowId)

  /** Record pages, account settings and the pages the first tour missed, with their data. */
  const records: Step[] = [
    {
      area: 'workspace',
      page: 'table-workflow-column',
      state: 'data',
      path: `${ws}/tables/${workflowTableId}`,
      ready: shows('Northwind Traders'),
      act: async (page) => {
        await expect(page.getByRole('button', { name: 'Run row' }).first()).toBeVisible()
      },
    },
    {
      area: 'org',
      page: 'meeting-transcript',
      state: 'data',
      path: `${org}/meetings/${meetingId}?panel=transcript`,
      ready: shows('Launch review'),
      act: async (page) => {
        await expect(
          page.getByRole('button', { name: MEETING_SPEAKER_NAME, exact: true })
        ).toBeVisible()
        await expect(page.getByText('Priya Shah').first()).toBeVisible()
      },
    },
    {
      area: 'workspace',
      page: 'knowledge-base',
      state: 'data',
      path: `${ws}/knowledge/${taggedKnowledgeBaseId}`,
      ready: shows('refund-policy'),
    },
    {
      area: 'workspace',
      page: 'document',
      state: 'data',
      path: `${ws}/knowledge/${taggedKnowledgeBaseId}/${taggedDocumentId}`,
      ready: shows('refund-policy'),
    },
    {
      area: 'workspace',
      page: 'document',
      state: 'empty',
      path: `${ws}/knowledge/${taggedKnowledgeBaseId}/${emptyDocumentId}`,
      ready: shows('escalation-notes'),
    },
    {
      area: 'workspace',
      page: 'table',
      state: 'empty',
      path: `${ws}/tables/${emptyTableId}`,
      ready: shows('Renewals pipeline'),
    },
    {
      area: 'workspace',
      page: 'files-folder',
      state: 'data',
      path: `${ws}/files?folderId=${filesFolderId}`,
      ready: shows('acme-master-agreement'),
    },
    {
      area: 'workspace',
      page: 'files-folder',
      state: 'empty',
      path: `${ws}/files?folderId=${emptyFolderId}`,
    },
    {
      area: 'workspace',
      page: 'integration',
      state: 'data',
      path: `${ws}/integrations/slack`,
    },
    {
      area: 'workspace',
      page: 'connected-account',
      state: 'data',
      path: `${ws}/integrations/connected/${slackCredentialId}`,
      ready: shows(SLACK_CONNECTION_NAME),
    },
    {
      area: 'workspace',
      page: 'skill',
      state: 'data',
      path: `${ws}/skills/${skillId}`,
      ready: shows(SKILL_NAME),
    },
    {
      area: 'workspace',
      page: 'skill',
      state: 'empty',
      path: `${ws}/skills/${generateId()}`,
      ready: shows('Skill not found'),
    },
    {
      area: 'workspace',
      page: 'skill-new',
      state: 'data',
      path: `${ws}/skills/new`,
      ready: shows('New skill'),
    },
    {
      area: 'workspace',
      page: 'connected-account',
      state: 'empty',
      path: `${ws}/integrations/connected/${generateId()}`,
      ready: shows('Account not found'),
    },
    {
      area: 'org',
      page: 'integration',
      state: 'data',
      path: `${org}/integrations?integration=source:google_drive`,
      ready: shows(ORGANIZATION_DRIVE_ACCOUNT),
    },
    {
      area: 'org',
      page: 'integration',
      state: 'empty',
      path: `${org}/integrations?integration=source:not-an-app`,
      ready: shows('Integration not found'),
    },
    {
      area: 'org',
      page: 'meeting',
      state: 'data',
      path: `${org}/meetings/${meetingId}`,
      ready: shows('Launch review'),
    },
    {
      area: 'workspace',
      page: 'table-views',
      state: 'data',
      path: `${ws}/tables/${tableIds[0]}`,
      ready: shows('Acme Corporation'),
      act: async (page) => {
        await page.getByRole('button', { name: 'Views', exact: true }).click()
        await expect(page.getByRole('dialog').filter({ hasText: 'Views' })).toBeVisible()
      },
    },
    {
      area: 'workspace',
      page: 'tests-row-menu',
      state: 'data',
      path: `${ws}/tests`,
      ready: shows(WORKFLOW_TEST_TITLE),
      act: async (page) => {
        await page.getByRole('button', { name: `Actions for ${WORKFLOW_TEST_TITLE}` }).click()
        const menu = page.getByRole('menu').filter({ visible: true }).first()
        await expect(menu.getByRole('menuitem', { name: 'Run', exact: true })).toBeVisible()
        await expect(menu.getByRole('menuitem', { name: 'Copy ID' })).toBeVisible()
      },
    },
    {
      area: 'org',
      page: 'meeting-header',
      state: 'data',
      path: `${org}/meetings/${meetingId}`,
      ready: shows('Launch review'),
      act: async (page) => {
        for (const name of ['Rename', 'Regenerate summary', 'Share', 'Delete']) {
          await expect(page.getByRole('button', { name, exact: true })).toBeVisible()
        }
      },
    },
    {
      area: 'account',
      page: 'general',
      state: 'data',
      path: '/account/settings/general',
      bare: true,
      ready: shows('Avery Chen'),
    },
    {
      area: 'account',
      page: 'personal-api-keys',
      state: 'data',
      path: '/account/settings/personal-api-keys',
      bare: true,
      ready: shows('Local development'),
    },
    { area: 'account', page: 'admin', state: 'data', path: '/account/settings/admin', bare: true },
  ]

  const sidebarButton = (page: Page, name: string | RegExp) =>
    page.locator(SIDEBAR).getByRole('button', { name, exact: typeof name === 'string' })
  const menuOpen = (page: Page) =>
    expect(page.getByRole('menu').filter({ visible: true }).first()).toBeVisible()
  const logDetails = (page: Page) => page.locator('[aria-label="Log details sidebar"]')
  const logDetailsOpen = async (page: Page) => {
    await expect(logDetails(page)).toBeVisible({ timeout: 60_000 })
    await expect(logDetails(page)).toContainText('Customer onboarding')
  }

  /**
   * Panels, menus and dialogs the page captures leave closed, and the pages only a link opens.
   * Optional until a CI run has captured each: a miss is reported, not a failed run.
   */
  const coverage: Step[] = (
    [
      {
        area: 'workspace',
        page: 'log-details',
        state: 'data',
        path: `${ws}/logs?executionId=${tracedExecutionId}`,
        ready: logDetailsOpen,
      },
      {
        area: 'workspace',
        page: 'log-details-trace',
        state: 'data',
        path: `${ws}/logs?executionId=${tracedExecutionId}&tab=trace`,
        ready: async (page) => {
          await expect(logDetails(page)).toBeVisible({ timeout: 60_000 })
          await expect(logDetails(page)).toContainText('Score ticket', { timeout: 60_000 })
        },
      },
      {
        area: 'workspace',
        page: 'log-details-failed',
        state: 'data',
        path: `${ws}/logs?executionId=${failedExecutionId}`,
        ready: async (page) => {
          await expect(logDetails(page)).toBeVisible({ timeout: 60_000 })
          await expect(logDetails(page)).toContainText(FAILED_RUN_ERROR, { timeout: 60_000 })
          await expect(
            logDetails(page).getByRole('button', { name: 'Run again', exact: true })
          ).toBeVisible()
        },
      },
      ...(['collapsed', 'expanded'] as const).map((state) => ({
        area: 'org',
        page: 'agent-chat-activity',
        state,
        path: `${org}/chat/${organizationAgentChatId}`,
        ready: chatReady,
        act: (page: Page) => setActivityExpanded(page, state === 'expanded'),
      })),
      {
        area: 'workspace',
        page: 'table-new-rename',
        state: 'data',
        path: `${ws}/tables/${tableIds[0]}?new=1`,
        ready: shows('Acme Corporation'),
        act: async (page) => {
          await expect(page.locator('input:focus')).toHaveValue('Customer accounts')
        },
      },
      {
        area: 'state',
        page: 'kb-sources-list',
        path: `${ws}/knowledge/${taggedKnowledgeBaseId}`,
        ready: shows('refund-policy.md'),
        act: async (page) => {
          await page.getByRole('button', { name: 'Removed sources', exact: true }).click()
          const dialog = page.getByRole('dialog').filter({ visible: true }).first()
          await expect(dialog).toContainText('Connected sources')
          await expect(dialog).toContainText('Notion')
        },
      },
      {
        area: 'state',
        page: 'kb-source-history',
        path: `${ws}/knowledge/${taggedKnowledgeBaseId}`,
        ready: shows('refund-policy.md'),
        act: async (page) => {
          await page
            .getByRole('button', { name: /^Notion/ })
            .first()
            .click()
          const dialog = page.getByRole('dialog').filter({ visible: true }).first()
          await expect(dialog.getByRole('button', { name: 'Back', exact: true })).toBeVisible()
          await dialog.getByRole('radio', { name: 'History', exact: true }).click()
          await expect(dialog.getByRole('radio', { name: 'History', exact: true })).toBeChecked()
          await expect(dialog.getByText('No sync history yet')).toHaveCount(0)
        },
      },
      {
        area: 'state',
        page: 'file-markdown-insert-menu',
        path: `${ws}/files/${sharedFileId ?? 'not-seeded'}`,
        ready: shows(MARKDOWN_SAMPLE_END),
        act: async (page) => {
          const insert = page.getByRole('button', { name: 'Insert', exact: true })
          await expect(insert).toBeEnabled({ timeout: 30_000 })
          await insert.click()
          await expect(page.getByRole('menu').filter({ visible: true }).first()).toBeVisible()
        },
      },
      {
        area: 'state',
        page: 'settings-save-tooltip',
        path: `${ws}/settings/mcp`,
        // A Mac user agent, so the tooltip reads the ⌘S a Mac user sees.
        setup: (page) =>
          page.addInitScript(() => {
            const mac =
              'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
            Object.defineProperty(Navigator.prototype, 'userAgent', { get: () => mac })
          }),
        ready: shows(MCP_SERVER.name),
        act: async (page) => {
          await openSettingsRecord(MCP_SERVER.name)(page)
          await page.locator('#mcp-server-name').fill(`${MCP_SERVER.name} (EU)`)
          const save = page.getByRole('button', { name: 'Save', exact: true })
          await expect(save).toBeEnabled()
          await save.hover()
          await expect(page.getByRole('tooltip').filter({ hasText: '⌘' }).first()).toBeVisible()
        },
      },
      {
        area: 'state',
        page: 'dropdown-no-matches',
        path: `${ws}/settings/general`,
        act: async (page) => {
          await page.getByRole('button', { name: /^Time zone: / }).click()
          await page.getByPlaceholder('Search time zones…').fill('zzqx no match')
          await expect(page.getByText('No matching options', { exact: true })).toBeVisible()
        },
      },
      ...(
        [
          ['workspace', `${ws}/chat/${workspaceChatId}`, 'Launch readiness summary'],
          ['org', `${org}/chat/${organizationAgentChatId}`, 'Prepare launch checklist'],
        ] as const
      ).map(([where, path, title]) => ({
        area: 'state',
        page: `menu-${where}-chat-header`,
        path,
        ready: chatReady,
        act: async (page: Page) => {
          await page
            .getByRole('button', { name: `Actions for ${title}`, exact: true })
            .and(page.locator(`:not(:is(${SIDEBAR}) *)`))
            .click()
          await expect(page.getByRole('menu').filter({ visible: true }).first()).toBeVisible()
        },
      })),
      {
        area: 'state',
        page: 'menu-workspace-switcher',
        path: `${ws}/home`,
        ready: composerReady,
        act: async (page) => {
          await sidebarButton(page, 'Switch workspace').click()
          await menuOpen(page)
        },
      },
      {
        area: 'state',
        page: 'menu-account',
        path: `${ws}/home`,
        ready: composerReady,
        act: async (page) => {
          await sidebarButton(page, 'Avery Chen').click()
          await menuOpen(page)
        },
      },
      {
        area: 'state',
        page: 'menu-help',
        path: `${ws}/home`,
        ready: composerReady,
        act: async (page) => {
          await sidebarButton(page, /^Help/).click()
          await menuOpen(page)
        },
      },
      {
        area: 'state',
        page: 'dialog-create-workspace',
        path: `${ws}/home`,
        ready: composerReady,
        act: async (page) => {
          await sidebarButton(page, 'Switch workspace').click()
          await chooseMenuItem(page, 'New workspace')
          await expect(page.getByRole('dialog', { name: 'Create workspace' })).toBeVisible()
        },
      },
      {
        area: 'state',
        page: 'menu-workspace-row',
        path: `${ws}/home`,
        ready: composerReady,
        act: async (page) => {
          await sidebarButton(page, 'Switch workspace').click()
          // The row reveals its ⋯ on hover, as a pointer user sees it.
          await page.getByRole('menuitem', { name: WORKSPACE_NAME }).first().hover()
          await page
            .getByRole('button', { name: `Actions for ${WORKSPACE_NAME}`, exact: true })
            .click()
          await expect(page.getByRole('menuitem', { name: 'Open in new tab' })).toBeVisible()
        },
      },
      {
        area: 'state',
        page: 'dialog-rename-workspace',
        path: `${ws}/settings/workspace`,
        ready: shows('Delete workspace'),
        act: async (page) => {
          await page
            .getByRole('button', { name: `Rename workspace: ${WORKSPACE_NAME}`, exact: true })
            .click()
          await expect(page.getByRole('dialog', { name: 'Rename workspace' })).toBeVisible()
        },
      },
      {
        area: 'state',
        page: 'dialog-delete-workspace',
        path: `${ws}/settings/workspace`,
        ready: shows('Delete workspace'),
        act: async (page) => {
          await page.getByRole('button', { name: 'Delete workspace', exact: true }).click()
          await expect(page.getByRole('dialog', { name: `Delete ${WORKSPACE_NAME}` })).toBeVisible()
        },
      },
      {
        area: 'state',
        page: 'dialog-upload-documents',
        path: `${ws}/knowledge/${knowledgeBaseId}`,
        ready: shows('No documents yet'),
        act: async (page) => {
          await page.getByRole('button', { name: 'Upload documents', exact: true }).click()
          await expect(page.getByRole('dialog', { name: 'Upload documents' })).toBeVisible()
        },
      },
      {
        area: 'state',
        page: 'dialog-add-mcp-server',
        path: `${ws}/settings/mcp`,
        ready: shows(MCP_SERVER.name),
        act: async (page) => {
          await page.getByRole('button', { name: 'Add connection', exact: true }).click()
          await expect(page.getByRole('dialog', { name: 'Add MCP connection' })).toBeVisible()
        },
      },
      // Slack's one way to connect in CI is a custom bot: OAuth needs a client the job lacks.
      {
        area: 'state',
        page: 'dialog-connect-integration',
        path: `${ws}/integrations/slack`,
        ready: shows(SLACK_CONNECTION_NAME),
        act: async (page) => {
          await page.getByRole('button', { name: 'Set up a custom bot', exact: true }).click()
          await expect(page.getByRole('dialog').filter({ visible: true }).first()).toBeVisible()
        },
      },
      {
        area: 'settings',
        page: 'secret-detail',
        state: 'data',
        path: `${ws}/settings/secrets`,
        ready: shows('OPENAI_API_KEY'),
        act: async (page) => {
          await page
            .getByRole('button', { name: 'Actions for OPENAI_API_KEY', exact: true })
            .click()
          await chooseMenuItem(page, 'View details')
          await expect(page).toHaveURL(new RegExp(`${ws}/settings/secrets/[^/?]+`))
          await shows('OPENAI_API_KEY')(page)
        },
      },
      {
        area: 'orgsettings',
        page: 'usage-events',
        state: 'data',
        path: `${org}/settings/usage/events`,
      },
      ...(
        [
          ['workflow', `a[href="${ws}/w/${workflowIds[0]}"]`, 'Customer onboarding'],
          ['chat', `a[href="${ws}/chat/${workspaceChatId}"]`, 'Launch readiness summary'],
        ] as const
      ).map(([kind, row, name]) => ({
        area: 'state',
        page: `menu-sidebar-${kind}`,
        path: `${ws}/home`,
        ready: composerReady,
        act: async (page: Page) => {
          // The row reveals its ⋯ on hover, as a pointer user sees it.
          await page.locator(SIDEBAR).locator(row).first().hover()
          await sidebarButton(page, `Actions for ${name}`).click()
          await menuOpen(page)
        },
      })),
      {
        area: 'state',
        page: 'menu-sidebar-folder',
        path: `${ws}/home`,
        ready: composerReady,
        act: async (page) => {
          await sidebarButton(page, new RegExp(`^${WORKFLOW_FOLDER_NAME} folder`)).hover()
          await sidebarButton(page, `Actions for ${WORKFLOW_FOLDER_NAME}`).click()
          await menuOpen(page)
        },
      },
      ...(
        [
          ['tables', `${ws}/tables`, 'Customer accounts'],
          ['knowledge', `${ws}/knowledge`, 'Product handbook'],
          ['documents', `${ws}/knowledge/${taggedKnowledgeBaseId}`, 'refund-policy.md'],
          ['files', `${ws}/files`, 'Contracts'],
          ['logs', `${ws}/logs`, 'Customer onboarding'],
          ['meetings', `${org}/meetings`, 'Launch review'],
          ['links', `${org}/links`, 'roadmap'],
        ] as const
      ).map(([list, path, content]) => ({
        area: 'state',
        page: `row-menu-${list}`,
        path,
        ready: shows(content),
        act: rightClickFirstRow,
      })),
      // The owner connected Drive through this link, so it says so and writes nothing.
      {
        area: 'public',
        page: 'credential-group-connect',
        path: `/credential-groups/${credentialGroupPublicId}/connect?provider=google-drive`,
        bare: true,
        ready: shows('Google Drive already connected'),
      },
    ] satisfies Step[]
  ).map((step) => ({ ...step, optional: true }))

  /** The sidebar collapsed to its rail, and a rail chip's flyout, in a lane signed in collapsed. */
  const collapsed: Step[] = inState('collapsed', [
    { area: 'workspace', page: 'home', path: `${ws}/home`, ready: composerReady },
    { area: 'org', page: 'home', path: `${org}/home`, ready: composerReady },
    {
      area: 'workspace',
      page: 'tables-rail-flyout',
      path: `${ws}/tables`,
      ready: shows('Customer accounts'),
      act: async (page) => {
        await page.locator(`aside[aria-label="Workspace sidebar"] a[href="${ws}/tables"]`).hover()
        await expect(
          page.getByRole('menu').filter({ visible: true, hasText: 'Customer accounts' })
        ).toBeVisible()
      },
    },
  ]).map((step) => ({ ...step, optional: true }))

  /**
   * The auth pages past sign-in and sign-up, signed out. The two-factor code step sets the
   * pending-challenge cookie, so it runs last in its lane.
   */
  const auth: Step[] = (
    [
      {
        area: 'auth',
        page: 'reset-password',
        path: `/reset-password?token=${generateShortId()}`,
        ready: shows('Reset your password'),
      },
      {
        area: 'auth',
        page: 'reset-password-expired',
        path: `/reset-password?token=${generateShortId()}&error=INVALID_TOKEN`,
        ready: shows('Reset link expired'),
      },
      {
        area: 'auth',
        page: 'reset-password-invalid',
        path: '/reset-password',
        ready: shows('Invalid reset link'),
      },
      {
        area: 'auth',
        page: 'sign-in-wrong-password',
        path: '/login',
        act: async (page) => {
          await page.locator('#email').fill(`nobody@${fixtureDomain}`)
          await page.locator('#password').fill('Not-the-password-1')
          await page.getByRole('button', { name: 'Sign in', exact: true }).click()
          await expect(page.getByText('Invalid email or password.')).toBeVisible()
        },
      },
      {
        area: 'auth',
        page: 'two-factor-expired',
        path: '/two-factor',
        ready: shows('Sign in again'),
      },
      {
        area: 'auth',
        page: 'two-factor',
        path: '/two-factor',
        // The page checks only that the cookie is there; nothing reads its value.
        setup: (page) =>
          page.context().addCookies([
            {
              name: 'better-auth.two_factor',
              value: 'visual-tour',
              domain: baseUrl.hostname,
              path: '/',
            },
          ]),
        ready: shows('Two-factor authentication'),
      },
    ] satisfies Step[]
  ).map((step) => ({ ...step, signedOut: true, optional: true }))

  const errors: Step[] = [
    { area: 'error', page: 'workspace-404', path: `${ws}/visual-tour-missing`, notFound: true },
    { area: 'error', page: 'root-404', path: '/visual-tour-missing', notFound: true },
  ]

  const mobile: Step[] = [
    workspace[0],
    workspace[1],
    orgHomeWidgets,
    { area: 'settings', page: 'general', path: `${ws}/settings/general` },
    organization[0],
    ...editorStates.phone,
    // Chats' + on a phone closes the navigation and opens an empty composer, from a chat or Home.
    ...(
      [
        ['workspace', 'chat', `${ws}/chat/${workspaceChatId}`, chatReady],
        ['workspace', 'home', `${ws}/home`, composerReady],
        ['org', 'chat', `${org}/chat/${organizationAgentChatId}`, chatReady],
        ['org', 'home', `${org}/home`, composerReady],
      ] as const
    ).map(([where, from, path, ready]) => ({
      area: 'state',
      page: `${where}-${from}-phone-new-chat`,
      path,
      ready,
      act: async (page: Page) => {
        await page.getByRole('button', { name: 'Open navigation', exact: true }).click()
        const add = page.locator(SIDEBAR).getByRole('button', { name: 'New chat', exact: true })
        await expect(add).toBeVisible()
        await add.click()
        await expect(
          page.getByRole('button', { name: 'Open navigation', exact: true })
        ).toBeVisible()
        await expect(page.locator(SIDEBAR).filter({ visible: true })).toHaveCount(0)
        await expect(page).toHaveURL(/\/home(\?|$)/)
        const composer = page.getByRole('textbox', { name: 'Message', exact: true })
        await expect(composer).toBeVisible()
        await expect(composer).toHaveValue('')
      },
    })),
    // The open records on a phone: a table's grid, a file's editor and a chunk's editor.
    ...inState('data', [
      {
        area: 'workspace',
        page: 'table',
        path: `${ws}/tables/${tableIds[0]}`,
        ready: shows('Acme Corporation'),
      },
      ...(textFileId
        ? [
            {
              area: 'workspace',
              page: 'file-text',
              path: `${ws}/files/${textFileId}`,
              // The code view draws in a shadow root, which `shows` (body.innerText) can't read.
              ready: (page: Page) =>
                expect(page.getByText('Wednesday: 50%').first()).toBeVisible({ timeout: 60_000 }),
            },
          ]
        : []),
      {
        area: 'workspace',
        page: 'chunk-editor',
        path: `${ws}/knowledge/${taggedKnowledgeBaseId}/${taggedDocumentId}`,
        ready: shows('Refunds over $500'),
        act: async (page) => {
          await page.getByText('Refunds over $500', { exact: false }).first().click()
          await expect(page).toHaveURL(/[?&]chunk=/)
        },
      },
    ]),
    ...selectionSteps().filter((step) => step.page === 'files-selection'),
  ]

  /** The deployed chat with its owner's logo, behind each sign-in gate, and switched off. */
  const deployedChatSteps: Step[] = (
    [
      ['chat-branded', deployedChatIdentifiers.branded, publicChatWelcome],
      ['chat-password', deployedChatIdentifiers.password, 'Password required'],
      ['chat-email', deployedChatIdentifiers.email, 'Email verification'],
      ['chat-sso', deployedChatIdentifiers.sso, undefined],
      ['chat-unavailable', deployedChatIdentifiers.off, undefined],
    ] as const
  ).map(([page, identifier, text]) => ({
    area: 'public',
    page,
    path: `/chat/${identifier}`,
    signedOut: true,
    optional: true,
    ready: text ? shows(text) : undefined,
  }))

  const signedOut: Step[] = [
    { area: 'auth', page: 'sign-in', path: '/login', signedOut: true },
    { area: 'auth', page: 'sign-up', path: '/signup', signedOut: true },
    {
      area: 'public',
      page: 'chat',
      path: `/chat/${publicChatIdentifier}`,
      signedOut: true,
      ready: shows(publicChatWelcome),
    },
    {
      area: 'public',
      page: 'chat-markdown',
      path: `/chat/${publicChatIdentifier}`,
      signedOut: true,
      ready: shows(publicChatWelcome),
      setup: answerDeployedChat,
      act: async (page) => {
        await page.getByRole('textbox', { name: 'Message' }).fill('Show the release notes')
        await page.keyboard.press('Enter')
        await shows(MARKDOWN_SAMPLE_END)(page)
        await assertProseGap(page, MARKDOWN_SAMPLE_PARAGRAPHS, 12)
      },
    },
    {
      area: 'public',
      page: 'file',
      path: `/f/${fileShareToken}`,
      signedOut: true,
      ready: shows(MARKDOWN_SAMPLE_END),
      act: (page) => assertProseGap(page, MARKDOWN_SAMPLE_PARAGRAPHS, 16),
    },
    ...deployedChatSteps,
  ]

  /** The settings only Sim Desktop offers, in a lane that opens every page as the desktop app. */
  const desktop: Step[] = inState('data', [
    {
      area: 'settings',
      page: 'desktop',
      path: `${ws}/settings/desktop`,
      ready: shows('Launch Sim at login'),
    },
    {
      area: 'settings',
      page: 'browser',
      path: `${ws}/settings/browser`,
      ready: shows('Web browsing'),
    },
    {
      area: 'settings',
      page: 'browser-passwords',
      path: `${ws}/settings/browser?browserView=passwords`,
      ready: shows(SAVED_LOGIN),
    },
  ])

  /** The meeting window runs last: its desktop bridge stays installed in the lane's page. */
  const standalone: Step[] = [
    /** Signed in: the proxy sends a signed-out invite visit to /login. */
    {
      area: 'public',
      page: 'invite',
      path: `/invite/${invitationId}?token=${invitationToken}`,
      bare: true,
      ready: shows("You've been invited"),
    },
    {
      area: 'public',
      page: 'resume',
      path: `/resume/${workflowIds[0]}/${pausedExecutionId}`,
      bare: true,
      ready: shows('Note for the customer'),
    },
    {
      area: 'public',
      page: 'meeting-window',
      path: `${org}/meetings/${meetingId}/live`,
      bare: true,
      setup: installMeetingWindowBridge,
      ready: shows('Launch review'),
      act: async (page) => {
        await page.getByRole('button', { name: 'Transcript', exact: true }).click()
        await expect(page.getByText('Support needs the refund policy by Friday.')).toBeVisible()
        // The notes editor loads on demand; its placeholder shows once it has.
        await expect(
          page.locator('[data-placeholder^="Only you can see these notes"]')
        ).toBeVisible()
      },
    },
  ]

  return {
    pages: [...inState('data', [...workspace, ...organization]), ...states, ...errors],
    panel: panelSteps(editorWorkflowId),
    panelSizes: panelSizeSteps(editorWorkflowId),
    chatStates: chatStateSteps(),
    desktopChat: desktopChatSteps(),
    elsewhere: elsewhereSteps(),
    settings: [
      ...inState('data', [
        ...settings,
        ...organizationSettings.filter((step) => !UNSEEDED_ORGANIZATION_SETTINGS.has(step.page)),
      ]),
      ...inState(
        'empty',
        organizationSettings.filter((step) => UNSEEDED_ORGANIZATION_SETTINGS.has(step.page))
      ),
    ],
    records: [...records, ...coverage],
    collapsed,
    auth,
    /** The deployed chat and the invite on a phone: the first signed out, the second signed in. */
    phone: {
      signedOut: signedOut.filter(
        (step) =>
          step.area === 'public' && ['chat', 'chat-branded', 'chat-password'].includes(step.page)
      ),
      signedIn: standalone.filter((step) => step.page === 'invite'),
    },
    empty: emptySteps(),
    mobile,
    signedOut,
    standalone,
    desktop,
    editor: editorStates.desktop,
    editorNarrow: editorStates.narrow,
  }
}

/**
 * The PDF and Word viewers with Find open on a matched word, and the image viewer, on the files
 * seeded in {@link seedThroughApp}.
 */
function viewerSteps(): Step[] {
  const pageReady = async (page: Page) => {
    await expect(page.locator('[data-page]').first()).toBeVisible({ timeout: 60_000 })
  }
  const findOpen = async (page: Page) => {
    await page.getByRole('button', { name: 'Find', exact: true }).click()
    const field = page.getByRole('textbox', { name: 'Find in document' })
    await expect(field).toBeFocused()
    await field.fill(VIEWER_FIND_TEXT)
    await expect(page.getByText(/^\d+ of \d+\+?$/).first()).toBeVisible()
  }
  const steps: Step[] = []
  for (const kind of ['pdf', 'docx'] as const) {
    const id = viewerFileIds[kind]
    if (!id) continue
    steps.push(
      { area: 'state', page: `file-${kind}`, path: `${ws}/files/${id}`, ready: pageReady },
      {
        area: 'state',
        page: `file-${kind}-find`,
        path: `${ws}/files/${id}`,
        ready: pageReady,
        act: findOpen,
      }
    )
  }
  if (viewerFileIds.image) {
    steps.push({
      area: 'state',
      page: 'file-image',
      path: `${ws}/files/${viewerFileIds.image}`,
      ready: async (page) => {
        await expect(page.getByRole('img', { name: 'brand-logo.png' }).first()).toBeVisible({
          timeout: 60_000,
        })
      },
    })
  }
  return steps
}

/** Two rows picked in Files: the selection's commands in the control bar's own group. */
function selectionSteps(): Step[] {
  return [
    {
      area: 'state',
      page: 'files-selection',
      path: `${ws}/files`,
      ready: shows('Contracts'),
      act: async (page) => {
        const boxes = page.getByRole('checkbox', { name: /^Select (?!all)/ })
        await boxes.nth(0).check()
        await boxes.nth(1).check()
        const group = page.getByRole('group', { name: 'Selection actions' })
        await expect(group).toBeVisible()
        // The count is announced from the toolbar's always-mounted live region, not inside the group.
        await expect(page.getByRole('status').filter({ hasText: /^2 selected$/ })).toHaveCount(1)
      },
    },
  ]
}

/**
 * The file detail's own commands on its trail and the source editor's context menu, on the seeded
 * text file. The commands follow the file's crumb; Download ends the control bar.
 */
function fileSteps(fileId: string): Step[] {
  const path = `${ws}/files/${fileId}`
  const leafCrumb = (page: Page) =>
    page.getByRole('navigation', { name: 'Location' }).getByText(textFileName, { exact: true })
  const ready = async (page: Page) => {
    await expect(leafCrumb(page)).toBeVisible({ timeout: 60_000 })
    await expect(page.getByText('Wednesday: 50%').first()).toBeVisible()
  }
  return [
    {
      area: 'state',
      page: 'file-trail-actions',
      path,
      ready,
      act: async (page) => {
        for (const name of ['Rename', 'Delete', 'Download']) {
          await expect(page.getByRole('button', { name, exact: true })).toBeVisible()
        }
        await expect(page.getByRole('button', { name: 'Copy link', exact: true })).toHaveCount(0)
        await page.getByRole('button', { name: 'Rename', exact: true }).click()
        await expect(page.locator('input:focus')).toHaveValue(textFileName)
        await page.keyboard.press('Escape')
        await expect(leafCrumb(page)).toBeVisible()
      },
    },
    {
      area: 'state',
      page: 'file-editor-context-menu',
      path,
      ready,
      act: async (page) => {
        await page
          .locator('[data-paste-projects-text-result="true"]')
          .click({ button: 'right', position: { x: 120, y: 40 } })
        const menu = page.getByRole('menu').filter({ visible: true }).first()
        await expect(menu).toBeVisible()
        for (const name of ['Add to chat', 'Cut', 'Copy', 'Copy all', 'Paste', 'Select all']) {
          await expect(menu.getByRole('menuitem', { name, exact: true })).toBeVisible()
        }
        await page.keyboard.press('Escape')
        await expect(menu).toBeHidden()
        await page
          .locator('[data-paste-projects-text-result="true"]')
          .click({ button: 'right', position: { x: 120, y: 40 } })
        await expect(page.getByRole('menu').filter({ visible: true }).first()).toBeVisible()
      },
    },
  ]
}

/** The chat's resource panel, open or closed. */
function resourcePanel(page: Page) {
  return page.locator('[data-mothership-panel]')
}

/** The closed panel's opener in the chat header, marked when the agent touched a resource. */
function panelOpener(page: Page) {
  return page.getByRole('button', { name: /^Open panel/ })
}

/** Where a chat opens with `tab` selected in its panel. */
function panelPath(base: string, tab: PanelTab) {
  return `${base}?resource=${encodeURIComponent(getChatResourceSelectionId(tab.resource))}`
}

/** The chat's turns have rendered, its panel shows `tab` selected, and the tab's content loaded. */
function panelTabReady(tab: PanelTab) {
  return async (page: Page) => {
    await chatReady(page)
    const panel = resourcePanel(page)
    await expect(panel).toBeVisible({ timeout: 60_000 })
    await expect(panel.getByRole('tab', { name: tab.resource.title }).first()).toHaveAttribute(
      'aria-selected',
      'true',
      { timeout: 60_000 }
    )
    await tab.loaded?.(panel)
  }
}

/** The panel opened at least `atLeast` px wide: split beside the chat, whole, or over it on a phone. */
async function panelFillsChat(page: Page, atLeast: number) {
  await expect
    .poll(async () => (await resourcePanel(page).boundingBox())?.width ?? 0, {
      message: 'the panel never reached its open width',
    })
    .toBeGreaterThan(atLeast)
}

/**
 * The chat resource panel, in Home chat and organization chat: each kind of tab open (the
 * workflow, a table, every file viewer, a knowledge base, a folder, a log, a test), expanded to
 * the whole chat and closed, its + menu, loading, a failed load, records that no longer exist, a
 * record the viewer cannot reach, long titles, and Home before a chat with the empty panel. At
 * 1024 px the panel folds the sidebar to its rail and opens beside the chat; on a phone it covers
 * the chat. Optional until a CI run has captured each.
 */
function panelSteps(editorWorkflowId: string | undefined): {
  wide: Step[]
  narrow: Step[]
  phone: Step[]
} {
  const every = everyKindTabs(editorWorkflowId)
  const table = every.find((tab) => tab.kind === 'table')
  assert(table, 'Every panel chat has the table tab')
  const knowledge = every.find((tab) => tab.kind === 'knowledge-base')
  assert(knowledge, 'Every panel chat has the knowledge base tab')
  const everyChat = `${ws}/chat/${resourceChatIds.every}`
  const missingChat = `${ws}/chat/${resourceChatIds.missing}`
  const organizationChat = `${org}/chat/${resourceChatIds.organization}`
  const organization = organizationTabs(editorWorkflowId)
  const organizationTable = organization.find((tab) => tab.kind === 'table')
  assert(organizationTable, 'The organization panel chat has the table tab')
  const menuOpen = (page: Page) =>
    expect(page.getByRole('menu').filter({ visible: true }).first()).toBeVisible()
  const closedReady = async (page: Page) => {
    await chatReady(page)
    await expect(panelOpener(page)).toBeVisible()
  }
  const openWhole = async (page: Page) => {
    await panelOpener(page).click()
    await expect(resourcePanel(page)).toBeVisible()
    await panelFillsChat(page, page.viewportSize()?.width === 390 ? 380 : 400)
  }
  const wide: Step[] = [
    ...every.map((tab) => ({
      area: 'workspace',
      page: `chat-panel-${tab.kind}`,
      state: 'data',
      path: panelPath(everyChat, tab),
      ready: panelTabReady(tab),
    })),
    {
      area: 'workspace',
      page: 'chat-panel-knowledge-document',
      state: 'data',
      // Optional until opening a document inside the panel ships: until then it is a failed
      // optional capture, reported with what the panel did instead.
      optional: true,
      path: panelPath(everyChat, knowledge),
      ready: panelTabReady(knowledge),
      act: async (page) => {
        const chatPath = new URL(page.url()).pathname
        const panel = resourcePanel(page)
        await panel.getByText('refund-policy').first().click()
        await expect(panel.getByRole('button', { name: 'Back', exact: true }), {
          message: 'the document did not open inside the panel with a Back control',
        }).toBeVisible()
        expect(new URL(page.url()).pathname, 'opening the document left the chat').toBe(chatPath)
      },
    },
    {
      area: 'workspace',
      page: 'chat-panel-table',
      state: 'expanded',
      path: panelPath(everyChat, table),
      ready: panelTabReady(table),
      act: async (page) => {
        await resourcePanel(page).getByRole('button', { name: 'Expand panel', exact: true }).click()
        await panelFillsChat(page, 900)
      },
    },
    {
      area: 'workspace',
      page: 'chat-panel-table',
      state: 'closed',
      path: panelPath(everyChat, table),
      ready: panelTabReady(table),
      act: async (page) => {
        await resourcePanel(page).getByRole('button', { name: 'Close panel', exact: true }).click()
        await expect(panelOpener(page)).toBeVisible()
        await expect(resourcePanel(page)).toBeHidden()
      },
    },
    {
      area: 'workspace',
      page: 'chat-panel-add-resource',
      state: 'data',
      path: panelPath(everyChat, table),
      ready: panelTabReady(table),
      act: async (page) => {
        await resourcePanel(page).getByRole('button', { name: 'Add resource', exact: true }).click()
        await menuOpen(page)
      },
    },
    {
      area: 'workspace',
      page: 'chat-panel-add-resource-no-match',
      state: 'data',
      path: panelPath(everyChat, table),
      ready: panelTabReady(table),
      act: async (page) => {
        await resourcePanel(page).getByRole('button', { name: 'Add resource', exact: true }).click()
        await menuOpen(page)
        await page.getByPlaceholder('Search resources…').fill('visual-tour-no-such-resource')
        await expect(page.getByText('No matching resources', { exact: true })).toBeVisible()
      },
    },
    {
      area: 'workspace',
      page: 'chat-panel-open-hover',
      state: 'data',
      path: panelPath(everyChat, table),
      ready: panelTabReady(table),
      act: async (page) => {
        const open = resourcePanel(page).getByRole('link', { name: /^Open / })
        await open
          .or(resourcePanel(page).getByRole('button', { name: /^Open / }))
          .first()
          .hover()
      },
    },
    {
      area: 'workspace',
      page: 'chat-panel-table',
      state: 'loading',
      path: panelPath(everyChat, table),
      setup: stalled(READS.tableRows),
      loading: true,
      ready: async (page) => {
        await chatReady(page)
        await expect(resourcePanel(page)).toBeVisible({ timeout: 60_000 })
        await stalledRequestPending(page)
      },
    },
    {
      area: 'workspace',
      page: 'chat-panel-table',
      state: 'error',
      path: panelPath(everyChat, table),
      setup: failing(READS.tableRows),
      expectedServerErrors: serverErrorsOn(READS.tableRows),
      ready: async (page) => {
        await chatReady(page)
        await expect(resourcePanel(page)).toBeVisible({ timeout: 60_000 })
        await visibleIn(page.getByText(/Couldn't load/))
      },
    },
    ...missingTabs().map((tab) => ({
      area: 'workspace',
      page: `chat-panel-${tab.kind}`,
      state: 'not-found',
      path: panelPath(missingChat, tab),
      ready: panelTabReady(tab),
    })),
    {
      area: 'workspace',
      page: 'chat-panel',
      state: 'long-titles',
      path: `${ws}/chat/${resourceChatIds.longTitles}`,
      ready: async (page) => {
        await chatReady(page)
        await expect(resourcePanel(page)).toBeVisible({ timeout: 60_000 })
        await visibleIn(resourcePanel(page).getByText('Acme Corporation'))
      },
    },
    {
      area: 'workspace',
      page: 'home-panel',
      state: 'empty',
      path: `${ws}/home`,
      ready: composerReady,
      act: async (page) => {
        await panelOpener(page).click()
        await visibleIn(resourcePanel(page).getByText('No resource open'))
      },
    },
    {
      area: 'workspace',
      page: 'home-panel-add-resource',
      state: 'empty',
      path: `${ws}/home`,
      ready: composerReady,
      act: async (page) => {
        await panelOpener(page).click()
        await resourcePanel(page).getByRole('button', { name: 'Add resource', exact: true }).click()
        await menuOpen(page)
      },
    },
    ...organization.map((tab) => ({
      area: 'org',
      page: `chat-panel-${tab.kind}`,
      state: 'data',
      path: panelPath(organizationChat, tab),
      ready: panelTabReady(tab),
    })),
    {
      area: 'org',
      page: 'chat-panel-table',
      state: 'expanded',
      path: panelPath(organizationChat, organizationTable),
      ready: panelTabReady(organizationTable),
      act: async (page) => {
        await resourcePanel(page).getByRole('button', { name: 'Expand panel', exact: true }).click()
        await panelFillsChat(page, 900)
      },
    },
  ]
  const narrowSteps = (area: string, base: string, tab: PanelTab): Step[] => [
    {
      area,
      page: 'chat-panel-table',
      state: 'closed',
      path: panelPath(base, tab),
      ready: closedReady,
    },
    {
      area,
      page: 'chat-panel-table',
      state: 'open',
      path: panelPath(base, tab),
      ready: closedReady,
      act: async (page) => {
        await openWhole(page)
        await tab.loaded?.(resourcePanel(page))
      },
    },
  ]
  return {
    wide: wide.map((step) => ({ ...step, optional: true })),
    narrow: [
      ...narrowSteps('workspace', everyChat, table),
      ...narrowSteps('org', organizationChat, organizationTable),
    ].map((step) => ({ ...step, optional: true })),
    phone: (
      [
        ...narrowSteps('workspace', everyChat, table),
        // The panel covers the chat on a phone, so its close reads as the way back.
        {
          area: 'workspace',
          page: 'chat-panel-table',
          state: 'back-to-chat',
          path: panelPath(everyChat, table),
          ready: closedReady,
          act: async (page) => {
            await openWhole(page)
            await expect(
              resourcePanel(page).getByRole('button', { name: 'Back to chat', exact: true })
            ).toBeVisible()
          },
        },
      ] satisfies Step[]
    ).map((step) => ({ ...step, optional: true })),
  }
}

/** The widths the panel's open and fullscreen states are captured at. */
const PANEL_SIZE_WIDTHS = [390, 768, 1024, 1440] as const

/**
 * A file, a table and a test in the chat resource panel, open and fullscreen, at each of
 * {@link PANEL_SIZE_WIDTHS}. Narrow widths open the panel from its header opener; where the chat
 * has no room for a split there is no Expand, so fullscreen captures the panel already whole.
 * Optional until a CI run has captured each.
 */
function panelSizeSteps(editorWorkflowId: string | undefined): Step[] {
  const everyChat = `${ws}/chat/${resourceChatIds.every}`
  const tabs = everyKindTabs(editorWorkflowId).filter((tab) =>
    ['file-markdown', 'table', 'test'].includes(tab.kind)
  )
  const opened = (tab: PanelTab) => async (page: Page) => {
    await chatReady(page)
    const panel = resourcePanel(page)
    // Wide chats open the panel from the URL; narrower ones show only its opener.
    await expect
      .poll(async () => (await panel.isVisible()) || (await panelOpener(page).isVisible()), {
        message: 'neither the panel nor its opener showed',
        timeout: 60_000,
      })
      .toBe(true)
    if (!(await panel.isVisible())) await panelOpener(page).click()
    await expect(panel).toBeVisible({ timeout: 60_000 })
    await expect(panel.getByRole('tab', { name: tab.resource.title }).first()).toHaveAttribute(
      'aria-selected',
      'true',
      { timeout: 60_000 }
    )
    await tab.loaded?.(panel)
  }
  return tabs
    .flatMap((tab): Step[] => [
      {
        area: 'workspace',
        page: `panel-${tab.kind}`,
        state: 'open',
        path: panelPath(everyChat, tab),
        ready: opened(tab),
      },
      {
        area: 'workspace',
        page: `panel-${tab.kind}`,
        state: 'fullscreen',
        path: panelPath(everyChat, tab),
        ready: opened(tab),
        act: async (page) => {
          const panel = resourcePanel(page)
          const expand = panel.getByRole('button', { name: 'Expand panel', exact: true })
          if (await expand.isVisible()) {
            await expand.click()
            await expect(
              panel.getByRole('button', { name: 'Restore split panel', exact: true })
            ).toBeVisible()
            // The capture shows the panel at rest, not the control under the pointer.
            await page.mouse.move(0, 0)
          }
          const width = page.viewportSize()?.width ?? 0
          await panelFillsChat(page, width <= 390 ? 380 : Math.min(900, width - 300))
          await tab.loaded?.(panel)
        },
      },
    ])
    .map((step) => ({ ...step, optional: true }))
}

/**
 * The transcript's states, one seeded chat each: a turn the user stopped, a failed turn with its
 * inline error, an answer citing sources, a question with an image attached, an open question
 * card, the usage-limit card, a long thread scrolled away from its latest turn (Jump to latest),
 * and, with the send held open, the working line and a message queued behind it. On a phone, the
 * states whose rows reflow most.
 */
function chatStateSteps(): { wide: Step[]; phone: Step[] } {
  const chat = (id: string) => `${ws}/chat/${id}`
  const composer = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true })
  const heldSend = stalled(/^\/api\/mothership\/chat$/)
  const sendWhileHeld = async (page: Page) => {
    await composer(page).fill('Draft the launch announcement for Friday')
    // The send button rather than Enter: on a touch screen Enter adds a line.
    await page.getByRole('button', { name: 'Send message', exact: true }).click()
    await stalledRequestPending(page)
    await expect(page.getByText(/^(Thinking|Working)…$/).first()).toBeVisible()
  }
  const turn = (state: string, id: string, ready: Step['ready']): Step => ({
    area: 'workspace',
    page: 'chat-turn',
    state,
    path: chat(id),
    ready,
  })
  const stopped = turn('stopped', stateChatIds.stopped, shows('Stopped by user'))
  const failed = turn('failed', stateChatIds.failed, shows(FAILED_TURN_ERROR))
  const sources = turn('sources', stateChatIds.sources, shows(SOURCES_ANSWER_START))
  const image = turn('image', stateChatIds.image, async (page) => {
    await shows(IMAGE_QUESTION)(page)
    const thumbnail = page.locator('img[src*="/api/files/serve/"]').first()
    await expect(thumbnail).toBeVisible({ timeout: 60_000 })
    await expect
      .poll(
        () =>
          thumbnail.evaluate((element) =>
            element instanceof HTMLImageElement && element.complete ? element.naturalWidth : 0
          ),
        { message: 'the attached image never loaded' }
      )
      .toBeGreaterThan(0)
  })
  const question = turn('question', stateChatIds.question, shows(QUESTION_PROMPT))
  const usage = turn('usage-limit', stateChatIds.usage, shows(USAGE_LIMIT_MESSAGE))
  const jumpToLatest: Step = {
    area: 'workspace',
    page: 'chat-long',
    state: 'jump-to-latest',
    path: chat(stateChatIds.long),
    ready: shows(LONG_THREAD_LAST_QUESTION),
    act: async (page) => {
      const viewport = page.viewportSize()
      assert(viewport, 'The lane sets a viewport')
      await page.mouse.move(viewport.width / 2, viewport.height / 2)
      await page.mouse.wheel(0, -8_000)
      await expect(page.getByRole('button', { name: 'Jump to latest', exact: true })).toBeVisible()
    },
  }
  const working: Step = {
    ...turn('working', stateChatIds.live, shows(LIVE_CHAT_ANSWER)),
    setup: heldSend,
    loading: true,
    act: sendWhileHeld,
  }
  const queued: Step = {
    ...turn('queued', stateChatIds.live, shows(LIVE_CHAT_ANSWER)),
    setup: heldSend,
    loading: true,
    act: async (page) => {
      await sendWhileHeld(page)
      await composer(page).fill('Also list the owner of each open item')
      await page.keyboard.press('Enter')
      await expect(page.getByText('1 queued', { exact: true })).toBeVisible()
    },
  }
  return {
    wide: [stopped, failed, sources, image, question, usage, jumpToLatest, working, queued],
    // A phone queues nothing: Enter adds a line and the button stops the run while it works.
    phone: [failed, sources, image, question, working],
  }
}

/**
 * The agent browser and terminal in a chat's resource panel, in the desktop lane, each from a
 * scene {@link installDesktopBridge} plays: the browser's start page, a loaded page with its
 * toolbar, the omnibox's suggestions, a failed load, recent downloads, a camera and microphone
 * request, and a sign-in waiting in Chrome; two shells with coloured output, one running a build,
 * and closing the running one.
 */
function desktopChatSteps(): Step[] {
  const tabReady =
    (tab: RegExp, shown?: (panel: Locator, page: Page) => Promise<void>) => async (page: Page) => {
      await shows(DESKTOP_CHAT_ANSWER)(page)
      const panel = resourcePanel(page)
      await expect(panel.or(panelOpener(page)).first()).toBeVisible({ timeout: 60_000 })
      if (!(await panel.isVisible())) await panelOpener(page).click()
      const target = panel.getByRole('tab', { name: tab }).first()
      await expect(target).toBeVisible({ timeout: 60_000 })
      if ((await target.getAttribute('aria-selected')) !== 'true') await target.click()
      await expect(target).toHaveAttribute('aria-selected', 'true')
      await shown?.(panel, page)
    }
  const scene = (
    page: string,
    state: string,
    name: DesktopScene,
    resourceId: string,
    ready: Step['ready'],
    act?: Step['act']
  ): Step => ({
    area: 'workspace',
    page,
    state,
    path: `${ws}/chat/${stateChatIds.desktop}?resource=${encodeURIComponent(resourceId)}`,
    setup: desktopScene(name),
    ready,
    act,
  })
  const omnibox = (panel: Locator) =>
    panel.getByRole('combobox', { name: 'Search or enter a URL', exact: true })
  const loadedPage = tabReady(/Launch checklist/, (panel) => visibleIn(omnibox(panel)))
  const runningShell = /^(docs|bun run build)$/
  const openDialog = (page: Page) =>
    page.getByRole('dialog').or(page.getByRole('alertdialog')).filter({ visible: true }).first()
  return [
    scene(
      'chat-browser',
      'start',
      'browser-start',
      'tab-1',
      tabReady(/New tab/, (panel) => visibleIn(panel.getByText('Recently visited')))
    ),
    scene('chat-browser', 'page', 'browser-page', 'tab-1', loadedPage),
    scene(
      'chat-browser',
      'suggestions',
      'browser-suggestions',
      'tab-1',
      tabReady(/New tab/, (panel) => visibleIn(omnibox(panel))),
      async (page) => {
        await omnibox(resourcePanel(page)).click()
        await page.keyboard.type('lin')
        await expect(page.getByRole('option').first()).toBeVisible()
      }
    ),
    scene(
      'chat-browser',
      'error',
      'browser-error',
      'tab-1',
      tabReady(/status\.northwind/, (panel) =>
        visibleIn(panel.locator('#browser-page-issue-heading'))
      )
    ),
    scene('chat-browser', 'downloads', 'browser-downloads', 'tab-1', loadedPage, async (page) => {
      await resourcePanel(page)
        .getByRole('button', { name: /^Downloads/ })
        .click()
      await expect(page.getByRole('menu').getByText('q4-renewals.csv')).toBeVisible()
    }),
    scene('chat-browser', 'permission', 'browser-permission', 'tab-1', async (page) => {
      // The request's modal hides the rest of the page from the accessibility tree, tabs
      // included, so the step waits for the modal itself.
      await shows(DESKTOP_CHAT_ANSWER)(page)
      await expect(openDialog(page)).toBeVisible({ timeout: 60_000 })
    }),
    scene(
      'chat-browser',
      'sign-in',
      'browser-sign-in',
      'tab-1',
      tabReady(/Log in to Linear/, (panel) =>
        visibleIn(panel.getByText(/^Sign in to linear\.app in Chrome/))
      )
    ),
    scene(
      'chat-terminal',
      'output',
      'terminal',
      'terminal:1',
      tabReady(/^northwind$/, (panel) =>
        visibleIn(panel.locator('.xterm').filter({ visible: true }))
      )
    ),
    scene(
      'chat-terminal',
      'running',
      'terminal-running',
      'terminal:2',
      tabReady(runningShell, (panel) =>
        visibleIn(panel.locator('.xterm').filter({ visible: true }))
      )
    ),
    scene(
      'chat-terminal',
      'close-confirm',
      'terminal-running',
      'terminal:2',
      tabReady(runningShell, (panel) =>
        visibleIn(panel.locator('.xterm').filter({ visible: true }))
      ),
      async (page) => {
        const panel = resourcePanel(page)
        await panel.getByRole('tab', { name: runningShell }).first().hover()
        await panel
          .getByRole('button', { name: /^Close (docs|bun run build)$/ })
          .first()
          .click()
        await expect(openDialog(page).getByText('Close terminal').first()).toBeVisible()
      }
    ),
  ]
}

/**
 * Pages only a link, a redirect or another app opens, captured wherever each lands: optional,
 * since several redirect away or answer only with the right handoff parameters.
 */
function elsewhereSteps(): { signedIn: Step[]; signedOut: Step[] } {
  const signedIn: [string, string][] = [
    ['root-home', '/home'],
    ['root-organization', '/o'],
    ['root-workspace', '/workspace'],
    ['workspace-root', ws],
    ['workflows-root', `${ws}/w`],
    ['changelog', `${ws}/changelog`],
    ['dashboards', `${ws}/dashboards`],
    ['knowledge-review', `${ws}/knowledge/review`],
    ['workspace-access-requests', `${ws}/access-requests`],
    ['organization-access-requests', `${org}/access-requests`],
    ['access-requests', '/access-requests'],
    ['organization-root', org],
    ['organization-search', `${org}/search?q=Launch%20readiness`],
    ['organization-settings-secrets', `${org}/settings/integrations/secrets`],
    ['account-credit-usage', '/account/settings/billing/credit-usage'],
    ['workspace-credit-usage', `${ws}/settings/billing/credit-usage`],
    ['selfhost-settings', '/selfhost/settings'],
    ['sim-link-missing', '/sim/visual-tour-missing'],
    ['cli-auth', '/cli/auth'],
    ['desktop-auth', '/desktop/auth'],
    ['desktop-connect', '/desktop/connect'],
    ['extension', '/extension'],
    ['extension-create-link', '/extension/create-link'],
    ['credential-connected', '/oauth/credential-connected?result=connected'],
    ['credential-groups-complete', '/credential-groups/complete'],
    ...(sharedFileId
      ? ([['file-view', `${ws}/files/${sharedFileId}/view`]] as [string, string][])
      : []),
  ]
  const signedOut: [string, string][] = [
    ['sso', '/sso'],
    ['verify', '/verify'],
    ['oauth-error', '/oauth-error'],
    ['unsubscribe', '/unsubscribe'],
    ['desktop-done', '/desktop/done'],
  ]
  const step = ([page, path]: [string, string]): Step => ({
    area: 'route',
    page,
    path,
    bare: true,
    landAnywhere: true,
    optional: true,
  })
  return {
    signedIn: signedIn.map(step),
    signedOut: signedOut.map((entry) => ({ ...step(entry), area: 'auth', signedOut: true })),
  }
}

/**
 * Scrolls the page's tallest scrolling region `fraction` of the way down, to show its fades. The
 * sidebar is skipped: with the stress fixture's chats and workflows it outgrows the page. A
 * virtualized list has no height until its rows mount, and a list that refetches can briefly drop
 * them, so this retries until a region is long enough to scroll.
 */
async function scrollLongestList(page: Page, fraction = 0.5) {
  const scrollOnce = () =>
    page.evaluate((share) => {
      const scrollers = [...document.querySelectorAll<HTMLElement>('*')].filter((element) => {
        const { overflowY } = getComputedStyle(element)
        return (
          !element.closest('aside') &&
          (overflowY === 'auto' || overflowY === 'scroll') &&
          element.scrollHeight > element.clientHeight + 40
        )
      })
      const longest = scrollers.sort((a, b) => b.scrollHeight - a.scrollHeight)[0]
      if (!longest) return false
      longest.scrollTop = (longest.scrollHeight - longest.clientHeight) * share
      return true
    }, fraction)
  await expect
    .poll(scrollOnce, { message: 'The page has no list long enough to scroll', timeout: 30_000 })
    .toBe(true)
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

/**
 * Answers the deployed chat with the markdown sample, as one streamed chunk and the run's end: CI
 * runs no model, and a canned reply is what puts the sample through the public chat's renderer.
 */
function answerDeployedChat(page: Page) {
  return page.route(`${baseUrl.origin}/api/chat/${publicChatIdentifier}`, (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    const frames = [
      { blockId: 'agent', chunk: MARKDOWN_SAMPLE },
      { event: 'final', data: { success: true, output: {} } },
    ]
    return route.fulfill({
      contentType: 'text/event-stream',
      body: frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(''),
    })
  })
}

/** The UTC instant of midnight on `date` (`YYYY-MM-DD`) in `timeZone`. */
function zonedMidnight(date: string, timeZone: string) {
  const guess = Date.parse(`${date}T00:00:00Z`)
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(new Date(guess))
      .map((part) => [part.type, part.value])
  )
  const wall = Date.parse(
    `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:00Z`
  )
  return guess - (wall - guess)
}

const TOUR_MAIL_ACCOUNT = { credentialId: 'tour-gmail', displayName: 'avery@northwind.test' }
const TOUR_CALENDAR_ACCOUNT = {
  credentialId: 'tour-calendar',
  displayName: 'avery@northwind.test',
}

/**
 * Gives the viewer a connected Gmail and Google Calendar account, and answers Home's Email and
 * Calendar reads with a day of mail and meetings: CI has no Google accounts to read, and this is
 * what puts the account widgets on Home.
 */
function connectedMailAndCalendar(page: Page) {
  return Promise.all([
    page.route(appPath(/^\/api\/organizations\/[^/]+\/connected-accounts$/), async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      const response = await route.fetch()
      const body = toRecord(await response.json())
      const viewerAccounts = Array.isArray(body.viewerAccounts) ? body.viewerAccounts : []
      const assistantProviders = Array.isArray(body.assistantProviders)
        ? body.assistantProviders
        : []
      return route.fulfill({
        response,
        json: {
          ...body,
          assistantProviders: [...new Set([...assistantProviders, 'gmail', 'google-calendar'])],
          viewerAccounts: [
            ...viewerAccounts,
            ...(
              [
                [TOUR_MAIL_ACCOUNT, 'gmail'],
                [TOUR_CALENDAR_ACCOUNT, 'google-calendar'],
              ] as const
            ).map(([account, provider]) => ({
              ...account,
              providerId: getCredentialGroupProviderId(provider),
              groupId: 'tour-group',
              optionId: `tour-${provider}`,
              status: 'active',
              sites: [],
            })),
          ],
        },
      })
    }),
    page.route(appPath(/^\/api\/organizations\/[^/]+\/home\/email$/), (route) => {
      const now = Date.now()
      const threads = (
        [
          ['Jordan Lee', 'Launch review notes and the open questions for Friday'],
          ['Morgan Patel', 'Re: Refund policy update'],
          ['Riley Chen', 'Quarterly planning handbook comments'],
          ['Support digest', 'Weekly support summary'],
          ['Taylor Brooks', 'Contract renewal for Contoso'],
        ] as const
      ).map(([sender, subject], index) => ({
        id: `tour-thread-${index}`,
        credentialId: TOUR_MAIL_ACCOUNT.credentialId,
        sender,
        subject,
        receivedAt: new Date(now - (index * 3 + 1) * 60 * 60 * 1000).toISOString(),
        ...(index === 1 ? { messageCount: 3 } : {}),
        url: `https://mail.google.com/mail/u/0/#inbox/tour-thread-${index}`,
      }))
      return route.fulfill({
        json: { accounts: [{ ...TOUR_MAIL_ACCOUNT, state: 'ready' }], threads },
      })
    }),
    page.route(appPath(/^\/api\/organizations\/[^/]+\/home\/calendar$/), (route) => {
      const query = new URL(route.request().url()).searchParams
      const date = query.get('date') ?? new Date().toISOString().slice(0, 10)
      const start = zonedMidnight(date, query.get('timeZone') ?? 'UTC')
      const at = (hours: number) => new Date(start + hours * 60 * 60 * 1000).toISOString()
      const events = (
        [
          ['Launch review', 9, 10],
          ['Design sync', 11, 11.5],
          ['Customer call: Contoso', 13, 14],
          ['Planning', 15.5, 16.5],
        ] as const
      ).map(([title, from, to], index) => ({
        id: `tour-event-${index}`,
        credentialId: TOUR_CALENDAR_ACCOUNT.credentialId,
        title,
        allDay: false,
        startAt: at(from),
        endAt: at(to),
      }))
      return route.fulfill({
        json: {
          accounts: [{ ...TOUR_CALENDAR_ACCOUNT, state: 'ready' }],
          window: { startAt: at(0), endAt: at(24) },
          events,
        },
      })
    }),
  ])
}

/** Pages whose stalled request the app has sent, so a loading capture knows it is mid-load. */
const stalledRequestSent = new WeakSet<Page>()

/** Holds matching requests unanswered, so the page stays on its loading state. */
function stalled(path: RegExp) {
  return (page: Page) => {
    stalledRequestSent.delete(page)
    return page.route(appPath(path), () => {
      stalledRequestSent.add(page)
      return new Promise<void>(() => {})
    })
  }
}

/** Waits until the page has sent the request `stalled` holds open, so it is showing its load. */
async function stalledRequestPending(page: Page) {
  await expect
    .poll(() => stalledRequestSent.has(page), {
      message: 'the page never sent the request the step holds open',
    })
    .toBe(true)
}

/** Matches the observer's `<status> <path>` server-error lines for a pathname pattern. */
function serverErrorsOn(read: RegExp) {
  return new RegExp(`^5\\d\\d ${read.source.replace(/^\^/, '')}`)
}

/** Visible "No … yet" lines outside the sidebars: a list claiming to be empty. */
async function emptyLinesShown(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('body *')]
      .filter(
        (element) =>
          element.children.length === 0 &&
          !element.closest('aside') &&
          element.getClientRects().length > 0 &&
          /^No .+ yet\.?$/.test((element.textContent ?? '').trim())
      )
      .map((element) => (element.textContent ?? '').trim())
  )
}

/**
 * The page's main read answers 500 on both tries: the shell's load-failure notification must
 * show its own "Couldn't load …" text (never the server's 500 body), and the list must not paint
 * an empty line that reads as "you have none".
 */
function loadFails(read: RegExp): Pick<Step, 'setup' | 'expectedServerErrors' | 'ready'> {
  return {
    setup: failing(read),
    expectedServerErrors: serverErrorsOn(read),
    ready: async (page) => {
      await expect(
        page
          .getByRole('list', { name: 'Notifications' })
          .getByRole('listitem')
          .filter({ hasText: /Couldn't load/ })
          .first()
      ).toBeVisible({ timeout: 60_000 })
      const misleading = await emptyLinesShown(page)
      if (misleading.length) {
        throw new BreakageError(`A failed load painted an empty line: ${misleading.join(', ')}`)
      }
    },
  }
}

/** The page's main read is held unanswered, so the capture shows its loading state. */
function loadHeld(read: RegExp): Pick<Step, 'setup' | 'loading' | 'ready'> {
  return { setup: stalled(read), loading: true, ready: stalledRequestPending }
}

/**
 * Opens the first row's menu and waits for it to sit beside the row. Under the stress lane's load
 * its failure captures show the pointer left over the sidebar, where an item of a menu opened at
 * the window's top-left corner sits, so the click missed the menu once it moved to the row.
 */
async function rightClickFirstRow(page: Page) {
  const row = page.getByRole('row').nth(1)
  await row.click({ button: 'right' })
  const menu = page.getByRole('menu').filter({ visible: true }).first()
  await expect(menu).toBeVisible()
  const rowTop = (await row.boundingBox())?.y ?? 0
  await expect
    .poll(async () => (await menu.boundingBox())?.y ?? 0, {
      message: 'the row menu never moved to the row it opened on',
    })
    .toBeGreaterThanOrEqual(rowTop)
}

async function chooseMenuItem(page: Page, name: string) {
  await page.getByRole('menuitem', { name, exact: true }).filter({ visible: true }).click()
}

/** Opens one of the Logs toolbar's labelled dropdowns (`Time range`, `Workflow`, `Status`). */
async function openLogsFilter(page: Page, name: string) {
  await page.getByRole('button', { name, exact: true }).click()
  await expect(page.getByRole('menu').filter({ visible: true }).first()).toBeVisible()
}

interface LaneRun {
  lane: Lane
  steps: Step[]
}

/**
 * The stress tour as queues: each runs its lanes in order, and the queues run at once, four per
 * theme. `cookies` signs in the owner and each seeded person.
 */
function buildStressQueues(
  editorWorkflowId: string | undefined,
  cookies: Record<'owner' | StressPerson | Person, string>
): LaneRun[][] {
  const homeReady = async (page: Page) => {
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible()
  }
  const logsReady = shows('Pipeline 06')
  /** The workflow editor drew its panel and canvas, past the canvas's own loader. */
  const editorReady = async (page: Page) => {
    await expect(
      page.getByRole('complementary', { name: 'Workflow panel', exact: true })
    ).toBeVisible({ timeout: 90_000 })
    await expect(page.locator('.react-flow__pane')).toBeVisible({ timeout: 60_000 })
  }
  /**
   * The tables and knowledge lists virtualize their rows, and the crowded workspace sorts any
   * one seeded name out of view, so this waits for rows rather than one name.
   */
  const rowsReady = async (page: Page) => {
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
      await page.getByRole('button', { name: /^Theme: / }).click()
      await expect(page.getByRole('menu').filter({ visible: true }).first()).toBeVisible()
    },
  }
  const media: Step[] = [
    { area: 'media', page: 'home', path: `${ws}/home`, ready: homeReady },
    { area: 'media', page: 'settings-general', path: `${ws}/settings/general` },
  ]

  /**
   * The "lots of data" workspace's lists, each with hundreds of rows and the awkward names among
   * them, captured at every width. Tables, knowledge and files are server-rendered populated, so
   * the shell's settled state is their ready; the client-read lists wait for a seeded name.
   */
  const lots: Step[] = inState('lots', [
    { area: 'workspace', page: 'logs', path: `${ws}/logs`, ready: logsReady },
    { area: 'workspace', page: 'tables', path: `${ws}/tables` },
    { area: 'workspace', page: 'knowledge', path: `${ws}/knowledge` },
    { area: 'workspace', page: 'files', path: `${ws}/files` },
    // There is no chats page: the 150 chats show in Home's Recents.
    { area: 'workspace', page: 'home', path: `${ws}/home`, ready: homeReady },
    {
      area: 'settings',
      page: 'teammates',
      path: `${ws}/settings/teammates`,
      ready: shows('Jordan Lee'),
    },
    {
      area: 'settings',
      page: 'apikeys',
      path: `${ws}/settings/apikeys`,
      ready: shows('Deploy key'),
    },
    {
      area: 'settings',
      page: 'secrets',
      path: `${ws}/settings/secrets`,
      ready: shows('SERVICE_TOKEN_001'),
    },
    // A phone opens on the viewer's own team, so the ready check is anyone drawn in the chart.
    {
      area: 'org',
      page: 'people',
      path: `${org}/people`,
      ready: (page) =>
        expect(
          page.getByRole('region', { name: 'Org chart' }).getByRole('button').first()
        ).toBeVisible(),
    },
    {
      area: 'org',
      page: 'people-search',
      path: `${org}/people?search=Teammate`,
      // A phone frames only the best match, so the ready check is the match count, not a name.
      ready: (page: Page) =>
        expect(
          page.getByRole('status').filter({ hasText: /^(?:\d[\d,]* of )?\d[\d,]* people$/ })
        ).toBeAttached({
          timeout: 60_000,
        }),
    },
    // The member list pages, so the seeded crowd's addresses mark it loaded, not one name.
    {
      area: 'orgsettings',
      page: 'members',
      path: `${org}/settings/members`,
      ready: shows('crowd-'),
    },
  ])
  /** The crowded lists scrolled halfway, to show their fades, and the crowded record pages. */
  const lotsDesktop: Step[] = [
    ...[lots[0], { ...lots[1], ready: rowsReady }, lots[5]].map((step) => ({
      ...step,
      state: 'lots-scrolled',
      act: (page: Page) => scrollLongestList(page),
    })),
    ...inState('lots', [
      {
        area: 'workspace',
        page: 'table',
        path: `${ws}/tables/${crowdedTableId}`,
        ready: shows('ACCT-0001'),
      },
      {
        area: 'workspace',
        page: 'knowledge-base',
        path: `${ws}/knowledge/${crowdedKnowledgeBaseId}`,
        ready: shows('Support archive'),
      },
      {
        area: 'workspace',
        page: 'document',
        path: `${ws}/knowledge/${crowdedKnowledgeBaseId}/${crowdedDocumentId}`,
        ready: shows('Chunk 1.'),
      },
    ]),
  ]
  const data: Step[] = [
    {
      area: 'data',
      page: 'workflow-html-name',
      path: `${ws}/w/${stressWorkflowIds[4]}`,
      ready: async (page) => {
        await editorReady(page)
        await shows('<b>x</b>')(page)
      },
    },
    {
      area: 'data',
      page: 'workflow-one-word-name',
      path: `${ws}/w/${stressWorkflowIds[0]}`,
      ready: async (page) => {
        await editorReady(page)
        await shows(ONE_WORD)(page)
      },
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
  /** The empty workspace and organization on a phone; the pages tour has them at 1440. */
  const emptyPhone = emptySteps().filter(
    (step) =>
      ['workspace', 'org'].includes(step.area) &&
      ['home', 'logs', 'tables', 'knowledge', 'files'].includes(step.page)
  )

  /** Sasha's personal workspace: the pages as someone outside any organization sees them. */
  const solo: Step[] = inState('no-org', [
    { area: 'workspace', page: 'home', path: `${soloWs}/home`, ready: homeReady },
    { area: 'workspace', page: 'logs', path: `${soloWs}/logs` },
    { area: 'workspace', page: 'tables', path: `${soloWs}/tables` },
    { area: 'settings', page: 'general', path: `${soloWs}/settings/general` },
    { area: 'settings', page: 'workspace', path: `${soloWs}/settings/workspace` },
    { area: 'settings', page: 'teammates', path: `${soloWs}/settings/teammates` },
    { area: 'settings', page: 'apikeys', path: `${soloWs}/settings/apikeys` },
    // Someone outside any organization has no Organization page: its link lands on Preferences.
    {
      area: 'settings',
      page: 'organization-redirect',
      path: `${soloWs}/settings/organization`,
      landAnywhere: true,
      ready: async (page) => {
        await expect(page).toHaveURL(new RegExp(`${soloWs}/settings/general([?#]|$)`))
      },
    },
  ])

  const reader: Step[] = [
    { area: 'read-only', page: 'home', path: `${ws}/home`, ready: composerReady },
    { area: 'read-only', page: 'settings-general', path: `${ws}/settings/general` },
    { area: 'read-only', page: 'settings-workspace', path: `${ws}/settings/workspace` },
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
        if (editorWorkflowId) {
          await expect(page.locator('.react-flow__node').first()).toBeVisible({ timeout: 60_000 })
        }
      },
    },
    { area: 'read-only', page: 'tables', path: `${ws}/tables`, ready: rowsReady },
    { area: 'read-only', page: 'logs', path: `${ws}/logs`, ready: logsReady },
    { area: 'read-only', page: 'knowledge', path: `${ws}/knowledge` },
    { area: 'read-only', page: 'files', path: `${ws}/files` },
    {
      area: 'read-only',
      page: 'settings-apikeys',
      path: `${ws}/settings/apikeys`,
      landAnywhere: true,
    },
    {
      area: 'read-only',
      page: 'settings-secrets',
      path: `${ws}/settings/secrets`,
      landAnywhere: true,
    },
    {
      area: 'read-only',
      page: 'settings-custom-tools',
      path: `${ws}/settings/custom-tools`,
      landAnywhere: true,
    },
    // Read-only hides commands by role: no Add key, New server or New sandbox here.
    ...(['byok', 'mcp', 'workflow-mcp-servers', 'sandboxes'] as const).map((section) => {
      // Waits on the seeded record, so the capture shows the list and not the loading body.
      const content = SETTINGS_CONTENT[section]
      return {
        area: 'read-only',
        page: `settings-${section}`,
        path: `${ws}/settings/${section}`,
        landAnywhere: true,
        ready: content ? shows(content) : undefined,
      }
    }),
    // Forks is admins' only, so a reader's link lands on General.
    {
      area: 'read-only',
      page: 'settings-forks-redirect',
      path: `${ws}/settings/forks`,
      landAnywhere: true,
      ready: async (page) => {
        await expect(page).toHaveURL(new RegExp(`${ws}/settings/general([?#]|$)`))
      },
    },
  ]
  const member: Step[] = [
    { area: 'org-member', page: 'home', path: `${org}/home`, ready: composerReady },
    {
      area: 'org-member',
      page: 'meeting-summary',
      path: `${org}/meetings/${meetingId}`,
      ready: shows('Support owns the refund policy'),
      act: (page) =>
        assertProseGap(page, ['The rollout starts', 'Support owns the refund policy'], 16),
    },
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
      page: 'dialog-edit-name',
      path: `${ws}/settings/general`,
      act: async (page) => {
        await page.getByRole('button', { name: /^Edit name: / }).click()
        await expect(page.getByRole('dialog', { name: 'Edit name' })).toBeVisible()
      },
    },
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
        const dialog = page.getByRole('dialog', { name: /^Invite teammates/ })
        await expect(dialog).toBeVisible()
        const address = `new.teammate@${fixtureDomain}`
        const field = dialog.getByRole('textbox').first()
        await field.fill(address)
        await field.press('Enter')
        // Enter turns the typed address into a chip and empties the field.
        await expect(field).toHaveValue('')
        await expect(dialog).toContainText(address)
        await expect(page.getByRole('button', { name: 'Send invites' })).toBeEnabled()
      },
    },
    {
      area: 'state',
      page: 'dialog-delete-table',
      path: `${ws}/tables`,
      ready: rowsReady,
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
      ready: rowsReady,
      act: async (page) => {
        await rightClickFirstRow(page)
        await chooseMenuItem(page, 'Rename')
        // Two conditions, so a failure says whether the field never opened or opened and lost focus.
        const field = page.locator('input[maxlength="100"]')
        await expect(field).toBeVisible()
        await expect(field).toBeFocused()
      },
    },
    {
      area: 'state',
      page: 'rename-knowledge-base-inline',
      path: `${ws}/knowledge`,
      ready: rowsReady,
      act: async (page) => {
        await rightClickFirstRow(page)
        await chooseMenuItem(page, 'Rename')
        const field = page.locator('input[maxlength="100"]')
        await expect(field).toBeVisible()
        await expect(field).toBeFocused()
      },
    },
    {
      area: 'state',
      page: 'dialog-edit-knowledge-base-description',
      path: `${ws}/knowledge/${taggedKnowledgeBaseId}`,
      ready: shows('refund-policy.md'),
      act: async (page) => {
        await page.getByRole('button', { name: 'Edit description', exact: true }).click()
        await expect(page.getByRole('dialog', { name: 'Edit description' })).toBeVisible()
      },
    },
    {
      area: 'state',
      page: 'rename-document-inline',
      path: `${ws}/knowledge/${taggedKnowledgeBaseId}`,
      ready: shows('refund-policy.md'),
      act: async (page) => {
        await page
          .getByRole('row')
          .filter({ hasText: 'refund-policy.md' })
          .click({ button: 'right' })
        await chooseMenuItem(page, 'Rename')
        await expect(page.locator('input[maxlength="100"]')).toBeFocused()
      },
    },
    {
      area: 'state',
      page: 'dialog-create-knowledge-base',
      path: `${ws}/knowledge`,
      ready: rowsReady,
      act: async (page) => {
        await page.getByRole('button', { name: 'New knowledge base', exact: true }).click()
        await expect(page.getByRole('dialog', { name: 'Create knowledge base' })).toBeVisible()
      },
    },
    {
      area: 'state',
      page: 'menu-workflow-section',
      path: `${ws}/home`,
      ready: homeReady,
      act: async (page) => {
        await page.getByRole('button', { name: 'Add workflows', exact: true }).click()
        await expect(page.getByRole('menu').filter({ visible: true }).first()).toBeVisible()
      },
    },
    {
      area: 'state',
      page: 'context-menu-table',
      path: `${ws}/tables`,
      ready: rowsReady,
      act: rightClickFirstRow,
    },
    {
      area: 'state',
      page: 'toast-stack',
      path: `${ws}/tables`,
      ready: rowsReady,
      setup: async (page) => {
        await failing(/^\/api\/folders$/, 'POST')(page)
        await failing(/^\/api\/table$/, 'POST')(page)
      },
      expectedServerErrors: /\/api\/(folders|table)$/,
      act: async (page) => {
        // A repeated failure keeps one toast; a different one stacks beside it.
        const toasts = page.getByRole('list', { name: 'Notifications' }).getByRole('listitem')
        for (let attempt = 1; attempt <= 3; attempt++) {
          await page.getByRole('button', { name: 'New folder', exact: true }).click()
          await expect(toasts).toHaveCount(1)
        }
        await page.getByRole('button', { name: 'New table', exact: true }).click()
        await expect(toasts).toHaveCount(2)
        await expect(toasts.filter({ hasText: "Couldn't create folder" })).toHaveCount(1)
        await expect(toasts.filter({ hasText: "Couldn't create table" })).toHaveCount(1)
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
      page: 'logs-search',
      path: `${ws}/logs`,
      ready: logsReady,
      act: async (page) => {
        await page.getByPlaceholder('Search logs…').fill('Customer onboarding')
        await expect(
          page.getByRole('row').filter({ hasText: 'Customer onboarding' }).first()
        ).toBeVisible()
      },
    },
    {
      area: 'state',
      page: 'date-picker',
      path: `${ws}/logs`,
      ready: logsReady,
      act: async (page) => {
        await openLogsFilter(page, 'Time range')
        await page.getByRole('menuitemradio', { name: 'Custom range' }).click()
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
      /* The server seeds the list, so only a refresh reaches the failing route: once the seeded
         list is stale, a reconnect refetches it and the load error shows. Reconnect until the
         list is asked for again, unless a refetch already showed the error. */
      ready: async (page) => {
        let refetched = false
        const onRequest = (request: Request) => {
          if (new URL(request.url()).pathname === '/api/table') refetched = true
        }
        page.on('request', onRequest)
        try {
          await expect
            .poll(
              async () => {
                if (refetched || (await page.getByText("Couldn't load").count()) > 0) return true
                try {
                  await page.context().setOffline(true)
                } finally {
                  await page.context().setOffline(false)
                }
                return refetched
              },
              {
                message: 'a reconnect never refetched the stale tables list',
                timeout: TABLE_LIST_STALE_TIME + 90_000,
                intervals: [2_000],
              }
            )
            .toBe(true)
        } finally {
          page.off('request', onRequest)
        }
        await shows("Couldn't load")(page)
      },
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
        await paintSettled(page)
        await sidebarFadesSettled(page)
      },
    },
    {
      area: 'state',
      // The tables list renders from the server's prefetch and never asks GET /api/table on
      // load; a table's rows are what a page waits on in the browser.
      page: 'slow-table-rows',
      path: `${ws}/tables/${tableIds[0]}`,
      setup: stalled(new RegExp(`^/api/table/${tableIds[0]}/rows$`)),
      loading: true,
      ready: stalledRequestPending,
    },
    {
      area: 'state',
      page: 'command-palette-no-results',
      path: `${ws}/home`,
      ready: homeReady,
      act: async (page) => {
        await openCommandPalette(page)
        await page
          .getByRole('dialog', { name: 'Search' })
          .getByRole('combobox')
          .fill('zzqx no match')
        await expect(page.getByText('No matching results', { exact: true })).toBeVisible()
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
        await expect(
          page.getByRole('dialog', { name: 'Search' }).getByPlaceholder('Search your sources…')
        ).toBeVisible()
      },
    },
  ]
  /** Each page whose main read the browser sends, failing: the notification, no empty line. */
  const failed = (area: string, page: string, path: string, read: RegExp): Step => ({
    area,
    page,
    state: 'error',
    path,
    ...loadFails(read),
  })
  const documentPath = `${ws}/knowledge/${taggedKnowledgeBaseId}/${taggedDocumentId}`
  const errorsPhone: Step[] = [
    failed('workspace', 'logs', `${ws}/logs`, READS.logs),
    failed('settings', 'teammates', `${ws}/settings/teammates`, READS.teammates),
    failed('orgsettings', 'members', `${org}/settings/members`, READS.members),
    failed('org', 'meetings', `${org}/meetings`, READS.meetings),
  ]
  const errors: Step[] = [
    ...errorsPhone,
    failed('workspace', 'chat', `${ws}/chat/${workspaceChatId}`, READS.chat),
    failed('workspace', 'document', documentPath, READS.chunks),
    failed('workspace', 'skills', `${ws}/skills`, READS.skills),
    failed('settings', 'secrets', `${ws}/settings/secrets`, READS.secrets),
    failed('settings', 'apikeys', `${ws}/settings/apikeys`, READS.apiKeys),
    failed('settings', 'custom-tools', `${ws}/settings/custom-tools`, READS.customTools),
    failed('settings', 'mcp', `${ws}/settings/mcp`, READS.mcp),
    failed(
      'settings',
      'recently-deleted',
      `${ws}/settings/recently-deleted`,
      READS.recentlyDeleted
    ),
    failed('org', 'people', `${org}/people`, READS.peopleGraph),
    failed('org', 'person', `${org}/people/${teammateMemberIds[0]}`, READS.person),
    failed('org', 'links', `${org}/links`, READS.links),
    failed('orgsettings', 'workspaces', `${org}/settings/workspaces`, READS.orgWorkspaces),
    {
      ...failed(
        'account',
        'personal-api-keys',
        '/account/settings/personal-api-keys',
        READS.personalApiKeys
      ),
      bare: true,
    },
    {
      // The grid paints its own failed-rows cell, not the shell's notification.
      area: 'workspace',
      page: 'table',
      state: 'error',
      path: `${ws}/tables/${tableIds[0]}`,
      setup: failing(READS.tableRows),
      expectedServerErrors: serverErrorsOn(READS.tableRows),
      ready: async (page) => {
        await expect(page.getByRole('alert').filter({ visible: true }).first()).toBeVisible({
          timeout: 60_000,
        })
      },
    },
  ]
  /** Each page's main read held open, so the capture shows what it paints while loading. */
  const held = (area: string, page: string, path: string, read: RegExp): Step => ({
    area,
    page,
    state: 'loading',
    path,
    ...loadHeld(read),
  })
  const loading: Step[] = [
    held('workspace', 'logs', `${ws}/logs`, READS.logs),
    held('workspace', 'document', documentPath, READS.chunks),
    held('settings', 'teammates', `${ws}/settings/teammates`, READS.teammates),
    held('settings', 'apikeys', `${ws}/settings/apikeys`, READS.apiKeys),
    held('org', 'people', `${org}/people`, READS.peopleGraph),
    held('org', 'person', `${org}/people/${teammateMemberIds[0]}`, READS.person),
    held('org', 'meetings', `${org}/meetings`, READS.meetings),
    held('orgsettings', 'members', `${org}/settings/members`, READS.members),
  ]

  const keyboard: Step[] = [
    {
      area: 'keyboard',
      page: 'focus-switch',
      path: `${ws}/settings/general`,
      act: (page) => tabTo(page, page.getByRole('switch', { name: 'Auto-connect on drop' })),
    },
    {
      area: 'keyboard',
      page: 'focus-button',
      path: `${ws}/settings/general`,
      act: (page) => tabTo(page, page.getByRole('button', { name: /^Edit name: / })),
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

  const height = (width: number) => (width === 2560 ? 1440 : undefined)
  return (['light', 'dark'] as const).flatMap((theme): LaneRun[][] => {
    const owner = cookies.owner
    const at = (width: number, steps: Step[], cookie = owner): LaneRun => ({
      lane: { theme, width, height: height(width), cookie },
      steps,
    })
    return [
      [
        ...[390, 768, 2560].map((width) => at(width, core)),
        at(390, lots),
        at(390, emptyPhone, cookies.emptyOwner),
        at(1440, member, cookies.member),
      ],
      [
        at(768, lots),
        at(2560, lots),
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
        at(1440, nameless, cookies.nameless),
        at(1440, reader, cookies.reader),
        at(390, errorsPhone),
      ],
      [
        at(1440, [...lots, ...lotsDesktop, ...data, ...keyboard, ...loading]),
        at(1440, solo, cookies.solo),
      ],
      [at(1440, [...states, ...errors])],
    ]
  })
}

/** Steps per batch: each batch opens one browser context, so this trades setup cost for balance. */
const PAGES_BATCH_SIZE = 6
/** Workers per theme, each pulling the next batch, so no fixed lane decides when the tour ends. */
const PAGES_WORKERS_PER_THEME = 3

/**
 * The page tour: every surface with its data and empty, in light and dark at 1440, plus a phone
 * pass over the core pages. Each theme's lanes are cut into small batches on one queue that three
 * workers drain, so the tour fits its budget however the steps are spread across lanes.
 */
async function runPagesTour(
  cookie: string,
  emptyOwnerCookie: string,
  editorWorkflowId: string | undefined
) {
  const steps = buildSteps(editorWorkflowId)
  await Promise.all(
    (['light', 'dark'] as const).map(async (theme) => {
      const runs: LaneRun[] = [
        { lane: { theme, width: 1440, cookie }, steps: steps.pages },
        { lane: { theme, width: 1440, cookie }, steps: steps.settings },
        { lane: { theme, width: 1440, cookie: emptyOwnerCookie }, steps: steps.empty },
        { lane: { theme, width: 1440, cookie }, steps: [...steps.records, ...steps.standalone] },
        { lane: { theme, width: 1440, cookie, desktop: true }, steps: steps.desktop },
        { lane: { theme, width: 1440, cookie, desktop: true }, steps: steps.desktopChat },
        { lane: { theme, width: 1440, cookie }, steps: steps.chatStates.wide },
        { lane: { theme, width: 390, cookie }, steps: steps.chatStates.phone },
        { lane: { theme, width: 1440, cookie }, steps: steps.editor },
        { lane: { theme, width: 500, cookie }, steps: steps.editorNarrow },
        { lane: { theme, width: 390, cookie }, steps: steps.mobile },
        { lane: { theme, width: 1440, cookie: null }, steps: steps.signedOut },
        { lane: { theme, width: 1440, cookie, sidebarCollapsed: true }, steps: steps.collapsed },
        { lane: { theme, width: 1440, cookie: null }, steps: steps.auth },
        { lane: { theme, width: 390, cookie: null }, steps: steps.phone.signedOut },
        { lane: { theme, width: 390, cookie }, steps: steps.phone.signedIn },
        { lane: { theme, width: 1440, cookie }, steps: steps.panel.wide },
        { lane: { theme, width: 1024, cookie }, steps: steps.panel.narrow },
        { lane: { theme, width: 390, cookie }, steps: steps.panel.phone },
        ...PANEL_SIZE_WIDTHS.map((width) => ({
          lane: { theme, width, cookie },
          steps: steps.panelSizes,
        })),
        { lane: { theme, width: 1440, cookie }, steps: steps.elsewhere.signedIn },
        { lane: { theme, width: 1440, cookie: null }, steps: steps.elsewhere.signedOut },
      ]
      const queue = runs.flatMap(({ lane, steps: laneSteps }) =>
        Array.from({ length: Math.ceil(laneSteps.length / PAGES_BATCH_SIZE) }, (_, index) => ({
          lane,
          steps: laneSteps.slice(index * PAGES_BATCH_SIZE, (index + 1) * PAGES_BATCH_SIZE),
        }))
      )
      await Promise.all(
        Array.from({ length: PAGES_WORKERS_PER_THEME }, async () => {
          for (let next = queue.shift(); next; next = queue.shift()) {
            await runSteps(next.lane, next.steps)
          }
        })
      )
    })
  )
}

let fatal: string | undefined
try {
  await mkdir(artifactDirectory, { recursive: true })
  const cookie = await seedDatabase()
  browser = await chromium.launch()
  const editorWorkflowId = await seedThroughApp(cookie)
  const emptyOwnerCookie = await signedCookie(personTokens.emptyOwner)
  if (suite === 'stress') {
    const cookies = {
      owner: cookie,
      reader: await signedCookie(stressTokens.reader),
      member: await signedCookie(stressTokens.member),
      nameless: await signedCookie(stressTokens.nameless),
      emptyOwner: emptyOwnerCookie,
      solo: await signedCookie(personTokens.solo),
    }
    await Promise.all(
      buildStressQueues(editorWorkflowId, cookies).map(async (queue) => {
        for (const { lane, steps } of queue) await runSteps(lane, steps)
      })
    )
  } else {
    await runPagesTour(cookie, emptyOwnerCookie, editorWorkflowId)
  }
} catch (error) {
  fatal = getErrorMessage(error)
  logger.error('Visual tour crashed', { error: fatal })
} finally {
  for (const [label, cleanup] of [
    ['browser', async () => browser?.close()],
    [
      'uploaded file bytes',
      async () => {
        const { deleteFile } = await import('@/lib/uploads/core/storage-service')
        for (const key of uploadedFileKeys) await deleteFile({ key, context: 'workspace' })
      },
    ],
    [
      'fixtures',
      () => {
        const organizationIds = [organizationId, emptyOrganizationId, invitingOrganizationId]
        const userIds = [
          ownerId,
          ...teammateIds,
          inviterId,
          ...crowdIds,
          readerId,
          memberId,
          namelessId,
          emptyOwnerId,
          soloId,
        ]
        // Projects restrict deletes of their organization and owner, and workspaces of their
        // project; the stress lanes create more of each, so delete by owner and organization.
        return sql.begin(async (tx) => {
          await tx`delete from workspace where id = ${workspaceId}
            or organization_id in ${tx(organizationIds)} or owner_id in ${tx(userIds)}`
          await tx`delete from project where organization_id in ${tx(organizationIds)}
            or owner_id in ${tx(userIds)}`
          await tx`delete from organization where id in ${tx(organizationIds)}`
          await tx`delete from "user" where id in ${tx(userIds)}`
        })
      },
    ],
    ['database connection', () => sql.end({ timeout: 5 })],
    ['socket-token buckets', () => redis.del(...socketTokenBuckets())],
    ['Redis connection', async () => redis.disconnect()],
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
      .filter((result) => result.status === 'failed' && !result.optional)
      .map((result) => `${result.name}: ${truncate(result.reason ?? '', 300)}`),
    failedOptionalPages: results
      .filter((result) => result.status === 'failed' && result.optional)
      .map((result) => `${result.name}: ${truncate(result.reason ?? '', 300)}`),
    skippedRequiredPages: results
      .filter((result) => result.status === 'skipped' && !result.optional)
      .map((result) => `${result.name}: ${result.reason ?? ''}`),
  }
  await mkdir(dirname(reportPath), { recursive: true })
  await mkdir(artifactDirectory, { recursive: true })
  for (const [key, entries] of alignment) {
    await writeFile(
      resolve(artifactDirectory, `alignment-${key}.json`),
      JSON.stringify({ lane: key, entries }, null, 2)
    )
  }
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
    logger.error('Failed pages', { count: summary.failedPages.length, pages: summary.failedPages })
  }
  if (summary.failedOptionalPages.length) {
    logger.warn('Failed optional pages', {
      count: summary.failedOptionalPages.length,
      pages: summary.failedOptionalPages,
    })
  }
  if (summary.skippedRequiredPages.length) {
    logger.error('Skipped required pages', {
      count: summary.skippedRequiredPages.length,
      pages: summary.skippedRequiredPages,
    })
  }
  if (
    fatal ||
    summary.broken ||
    summary.failedPages.length ||
    summary.skippedRequiredPages.length
  ) {
    process.exitCode = 1
  }
}
