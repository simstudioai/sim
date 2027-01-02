import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { chromium, expect, type Page } from '@playwright/test'
import { assertDisposableTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { createLogger } from '@sim/logger'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId, generateShortId } from '@sim/utils/id'
import { makeSignature } from 'better-auth/crypto'
import postgres from 'postgres'

/**
 * Proves the organization home's chat box loads nothing once per workspace until someone reaches
 * for it, and that `/` and `@` then read the whole organization in one request each, in a real
 * browser against a running local app and a disposable PostgreSQL database. One owner of an
 * organization with 70 workspaces, each holding skills and a workflow, opens the home page; every
 * request the page makes is recorded. Requires ORG_COMPOSER_E2E_BASE_URL,
 * ORG_COMPOSER_E2E_DATABASE_URL, ORG_COMPOSER_E2E_AUTH_SECRET and ORG_COMPOSER_E2E_REPORT_PATH.
 */
const logger = createLogger('OrganizationComposerRequestsE2E')

function requiredEnvironment(name: string): string {
  const value = process.env[name]
  assert(value, `${name} must be explicitly provided`)
  return value
}

const baseUrl = new URL(requiredEnvironment('ORG_COMPOSER_E2E_BASE_URL'))
assert(['localhost', '127.0.0.1', '[::1]'].includes(baseUrl.hostname), 'Use a local app')
assert.equal(baseUrl.protocol, 'http:')
const databaseUrl = assertDisposableTestDatabaseUrl(
  requiredEnvironment('ORG_COMPOSER_E2E_DATABASE_URL')
)
const authSecret = requiredEnvironment('ORG_COMPOSER_E2E_AUTH_SECRET')
const reportPath = resolve(requiredEnvironment('ORG_COMPOSER_E2E_REPORT_PATH'))
const artifactDirectory = `${reportPath}.artifacts`

const WORKSPACE_COUNT = 70
const SKILLS_PER_WORKSPACE = 2

const sql = postgres(databaseUrl.toString(), { max: 2 })
const userId = generateId()
const organizationId = generateId()
const workspaceIds = Array.from({ length: WORKSPACE_COUNT }, () => generateId())
const workflowIds = workspaceIds.map(() => generateId())
const checks: { name: string; status: 'passed' | 'failed'; durationMs: number; error?: string }[] =
  []
const startedAt = new Date().toISOString()

interface RecordedRequest {
  method: string
  path: string
  query: string
  atMs: number
}

/**
 * The reads one workspace's skills or `+`/`@` menu lists take: the shapes that multiply with the
 * number of workspaces when a page loads them for every workspace.
 */
const PER_WORKSPACE_PATH =
  /^\/api\/(skills|folders|workflows|table|knowledge|logs|permission-groups\/user|mothership\/chats|workspaces\/[^/]+\/files)(\/|$)/

function isPerWorkspaceRead(request: RecordedRequest) {
  return (
    PER_WORKSPACE_PATH.test(request.path) &&
    /(^|&)workspaceId=|\/workspaces\//.test(`${request.query}&${request.path}`)
  )
}

const organizationSkillsPath = `/api/organizations/${organizationId}/skills`
const organizationMentionsPath = `/api/organizations/${organizationId}/mentions`
const CHAT_SEND_PATH = '/api/mothership/chat'

function workflowName(index: number) {
  return `fixture-flow-${String(index).padStart(2, '0')}`
}

async function seed(): Promise<string> {
  const token = generateShortId(40)
  const email = `${userId}@org-composer-e2e.test`
  await sql.begin(async (tx) => {
    await tx`insert into "user" (id, name, email, normalized_email, email_verified, created_at, updated_at)
      values (${userId}, 'Org composer E2E', ${email}, ${email}, true, now(), now())`
    await tx`insert into user_stats (id, user_id) values (${generateId()}, ${userId})`
    await tx`insert into organization (id, name, slug, created_at)
      values (${organizationId}, 'Org composer fixture', ${organizationId}, now())`
    await tx`insert into member (id, user_id, organization_id, role)
      values (${generateId()}, ${userId}, ${organizationId}, 'owner')`
    await tx`insert into session (id, token, user_id, active_organization_id, expires_at, created_at, updated_at)
      values (${generateId()}, ${token}, ${userId}, ${organizationId}, now() + interval '1 day', now(), now())`
    for (const [index, workspaceId] of workspaceIds.entries()) {
      const name = `Fixture workspace ${String(index).padStart(2, '0')}`
      await tx`insert into project (id, name, owner_id, organization_id)
        values (${workspaceId}, ${name}, ${userId}, ${organizationId})`
      await tx`insert into workspace (id, project_id, organization_id, name, owner_id, billed_account_user_id)
        values (${workspaceId}, ${workspaceId}, ${organizationId}, ${name}, ${userId}, ${userId})`
      await tx`insert into permissions (id, user_id, entity_type, entity_id, permission_type)
        values (${generateId()}, ${userId}, 'workspace', ${workspaceId}, 'admin')`
      await tx`insert into workflow (id, user_id, workspace_id, name, last_synced, created_at, updated_at)
        values (${workflowIds[index]}, ${userId}, ${workspaceId}, ${workflowName(index)}, now(), now(), now())`
      for (let skillIndex = 0; skillIndex < SKILLS_PER_WORKSPACE; skillIndex++) {
        const skillName = `fixture-${String(index).padStart(2, '0')}-${skillIndex}`
        await tx`insert into skill (id, workspace_id, user_id, name, description, content, created_at, updated_at)
          values (${generateId()}, ${workspaceId}, ${userId}, ${skillName}, 'Fixture skill',
            ${'Follow the fixture steps. '.repeat(1_000)}, now(), now())`
      }
    }
  })
  return encodeURIComponent(`${token}.${await makeSignature(token, authSecret)}`)
}

async function check(page: Page, name: string, run: () => Promise<void>) {
  const started = performance.now()
  const durationMs = () => Math.round(performance.now() - started)
  try {
    await run()
    checks.push({ name, status: 'passed', durationMs: durationMs() })
  } catch (error) {
    checks.push({ name, status: 'failed', durationMs: durationMs(), error: getErrorMessage(error) })
    logger.error('Check failed', { name, error: getErrorMessage(error) })
    await page
      .screenshot({ path: `${artifactDirectory}/${name.replace(/[^a-z0-9]+/gi, '-')}.png` })
      .catch(() => {})
    process.exitCode = 1
  }
}

const requests: RecordedRequest[] = []

async function run() {
  const cookie = await seed()
  await mkdir(artifactDirectory, { recursive: true })
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
    await context.addCookies([
      { name: 'better-auth.session_token', value: cookie, url: baseUrl.origin },
    ])
    const page = await context.newPage()
    const opened = performance.now()
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (url.origin !== baseUrl.origin || !url.pathname.startsWith('/api/')) return
      requests.push({
        method: request.method(),
        path: url.pathname,
        query: url.search.slice(1),
        atMs: Math.round(performance.now() - opened),
      })
    })
    const skillsGate = createDeferred<void>()
    let holdSkills = false
    await page.route(`**${organizationSkillsPath}`, async (route) => {
      if (holdSkills) await skillsGate.promise
      await route.continue()
    })
    const mentionsGate = createDeferred<void>()
    let holdMentions = false
    await page.route(
      (url) => url.pathname === organizationMentionsPath,
      async (route) => {
        if (holdMentions) await mentionsGate.promise
        await route.continue()
      }
    )
    const mentionRequests = () =>
      requests.filter((request) => request.path === organizationMentionsPath)
    const chatSends = () =>
      requests.filter((request) => request.method === 'POST' && request.path === CHAT_SEND_PATH)

    const input = page.getByLabel('Message', { exact: true })

    await check(page, 'opening the org home loads nothing per workspace', async () => {
      await page.goto(new URL(`/o/${organizationId}/home`, baseUrl).href, {
        waitUntil: 'domcontentloaded',
        timeout: 240_000,
      })
      await expect(input).toBeFocused({ timeout: 120_000 })
      await page.waitForLoadState('networkidle', { timeout: 60_000 })
      const perWorkspace = requests.filter(isPerWorkspaceRead)
      assert.deepEqual(
        perWorkspace.map((request) => `${request.method} ${request.path}`),
        [],
        'the home page and its focused chat box read no workspace lists'
      )
      assert.equal(
        requests.filter((request) => request.path === organizationSkillsPath).length,
        0,
        'skills wait for `/`'
      )
      assert.equal(mentionRequests().length, 0, 'the `@` search waits for `@`')
    })

    await check(page, '/name with Enter while skills load sends nothing', async () => {
      holdSkills = true
      await input.fill('')
      await input.pressSequentially('/not-a-skill')
      await expect
        .poll(() => requests.filter((request) => request.path === organizationSkillsPath).length)
        .toBe(1)
      await page
        .getByRole('status')
        .filter({ hasText: /^Loading$/ })
        .waitFor()
      await input.press('Enter')
      skillsGate.resolve()
      await page.getByText('No matching skills or MCP servers', { exact: true }).waitFor()
      assert.equal(chatSends().length, 0, 'Enter is held while the skills load')
      await expect(input).toHaveValue('/not-a-skill')
      await input.fill('')
    })

    await check(page, '/ finds a skill in any workspace without loading each one', async () => {
      await input.pressSequentially('/fixture-69-1')
      await expect(page.getByRole('option', { name: /fixture-69-1/ })).toBeVisible()
      assert.deepEqual(
        requests.filter(isPerWorkspaceRead).map((request) => `${request.method} ${request.path}`),
        [],
        'every skill came from the organization list'
      )
      await input.press('Escape')
      await input.fill('')
    })

    await check(page, '@name with Enter while the search loads sends nothing', async () => {
      holdMentions = true
      await input.pressSequentially('@zz-no-such-thing')
      await expect.poll(() => mentionRequests().length).toBeGreaterThan(0)
      await input.press('Enter')
      mentionsGate.resolve()
      holdMentions = false
      await page.waitForLoadState('networkidle', { timeout: 60_000 })
      assert.equal(chatSends().length, 0, 'Enter is held while the search loads')
      await expect(input).toHaveValue('@zz-no-such-thing')
      await input.press('Escape')
      await input.fill('')
    })

    await check(page, '@ finds a workflow in any workspace in one request per search', async () => {
      const before = requests.length
      await input.pressSequentially(`@${workflowName(69)}`)
      await expect(page.getByRole('listbox', { name: 'Resources' })).toHaveAttribute(
        'aria-busy',
        'false'
      )
      await expect(page.getByRole('option', { name: new RegExp(workflowName(69)) })).toBeVisible()
      const sent = requests.slice(before)
      assert.deepEqual(
        sent.filter(isPerWorkspaceRead).map((request) => `${request.method} ${request.path}`),
        [],
        'the search read no workspace list'
      )
      const searchedQueries = sent
        .filter((request) => request.path === organizationMentionsPath)
        .map((request) => new URLSearchParams(request.query).get('q'))
      assert.ok(searchedQueries.length >= 1, 'the organization search ran')
      assert.equal(
        new Set(searchedQueries).size,
        searchedQueries.length,
        `each settled query is searched once: ${JSON.stringify(searchedQueries)}`
      )
    })

    await check(page, 'attaching a result sends it with the message', async () => {
      let sentContexts: unknown
      await page.route(
        (url) => url.pathname === CHAT_SEND_PATH,
        async (route) => {
          if (route.request().method() !== 'POST') return route.continue()
          sentContexts = route.request().postDataJSON()?.contexts
          await route.abort()
        }
      )
      await input.press('Enter')
      await expect(input).toHaveValue(`@${workflowName(69)} `)
      await input.press('Enter')
      await expect.poll(() => sentContexts).toBeTruthy()
      assert.ok(
        Array.isArray(sentContexts) &&
          sentContexts.some(
            (context: { kind?: string; workflowId?: string; workspaceId?: string }) =>
              context.kind === 'workflow' &&
              context.workflowId === workflowIds[69] &&
              context.workspaceId === workspaceIds[69]
          ),
        `the workflow and its workspace travel with the message: ${JSON.stringify(sentContexts)}`
      )
    })

    await context.close()
  } finally {
    await browser.close()
  }
}

async function cleanup() {
  await sql`delete from skill where workspace_id in ${sql(workspaceIds)}`
  await sql`delete from workflow where workspace_id in ${sql(workspaceIds)}`
  await sql`delete from permissions where user_id = ${userId}`
  await sql`delete from workspace where id in ${sql(workspaceIds)}`
  await sql`delete from project where id in ${sql(workspaceIds)}`
  await sql`delete from organization where id = ${organizationId}`
  await sql`delete from "user" where id = ${userId}`
}

try {
  await run()
} catch (error) {
  logger.error('Org composer requests E2E failed', { error: getErrorMessage(error) })
  process.exitCode = 1
} finally {
  try {
    await cleanup()
  } catch (error) {
    logger.error('Fixture cleanup failed', { error: getErrorMessage(error) })
    process.exitCode = 1
  }
  await sql.end()
  const report = {
    startedAt,
    completedAt: new Date().toISOString(),
    status: process.exitCode ? 'failed' : 'passed',
    transport: 'Real browser against a local Next.js app and PostgreSQL',
    workspaces: WORKSPACE_COUNT,
    checks,
    apiRequests: requests,
  }
  await mkdir(dirname(reportPath), { recursive: true })
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`)
  logger.info('Org composer requests E2E finished', {
    status: report.status,
    passed: checks.filter((item) => item.status === 'passed').length,
    total: checks.length,
    apiRequests: requests.length,
  })
}
