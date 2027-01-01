import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type Browser, chromium, expect as browserExpect, type Page } from '@playwright/test'
import { assertDisposableTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId, generateShortId } from '@sim/utils/id'
import { makeSignature } from 'better-auth/crypto'
import postgres from 'postgres'
import { getAccessRequestTargetKey } from '@/lib/access-requests/targets'

/**
 * Proves a request for a workspace end to end, in a real browser against a running local app and a
 * disposable local PostgreSQL database: a schedule the group withholds fails although its owner has
 * a grant of their own, the owner and a colleague ask for the workspace, an administrator approves
 * once for both, and the next due schedule runs. Schedules fire through the cron endpoint, as they
 * do in production.
 */
const logger = createLogger('WorkspaceAccessRequestsE2E')
const expect = browserExpect.configure({ timeout: 60_000 })

function requiredEnvironment(name: string): string {
  const value = process.env[name]
  assert(value, `${name} must be explicitly provided`)
  return value
}

const baseUrl = new URL(requiredEnvironment('WORKSPACE_REQUESTS_E2E_BASE_URL'))
const databaseUrl = assertDisposableTestDatabaseUrl(
  requiredEnvironment('WORKSPACE_REQUESTS_E2E_DATABASE_URL')
)
const authSecret = requiredEnvironment('WORKSPACE_REQUESTS_E2E_AUTH_SECRET')
const cronSecret = requiredEnvironment('WORKSPACE_REQUESTS_E2E_CRON_SECRET')
const reportPath = process.env.WORKSPACE_REQUESTS_E2E_REPORT_PATH
const screenshotDir = process.env.WORKSPACE_REQUESTS_E2E_SCREENSHOT_DIR
assert(
  ['localhost', '127.0.0.1', '[::1]'].includes(baseUrl.hostname),
  'The app must use a loopback host'
)

const sql = postgres(databaseUrl.toString(), { max: 2 })
const organizationId = generateId()
const workspaceId = generateId()
const otherWorkspaceId = generateId()
const workspaceIds = [workspaceId, otherWorkspaceId]
const workflowIds: string[] = []
const userIds: string[] = []
const checks: { name: string; status: 'passed' | 'failed'; durationMs: number; error?: string }[] =
  []
const startedAt = new Date().toISOString()

const CRON = '0 0 * * *'
const SCHEDULE = { kind: 'integration', id: 'schedule' } as const
const DEPLOYED_STATE = {
  blocks: {
    trigger: {
      id: 'trigger',
      type: 'schedule',
      name: 'Schedule',
      enabled: true,
      position: { x: 0, y: 0 },
      outputs: {},
      subBlocks: {
        scheduleType: { id: 'scheduleType', type: 'dropdown', value: 'custom' },
        cronExpression: { id: 'cronExpression', type: 'short-input', value: CRON },
      },
    },
    respond: {
      id: 'respond',
      type: 'response',
      name: 'Respond',
      enabled: true,
      position: { x: 300, y: 0 },
      outputs: {},
      subBlocks: {
        dataMode: { id: 'dataMode', type: 'dropdown', value: 'json' },
        data: { id: 'data', type: 'code', value: '{"ran": true}' },
        status: { id: 'status', type: 'short-input', value: '200' },
      },
    },
  },
  edges: [{ id: 'trigger-respond', source: 'trigger', target: 'respond' }],
  loops: {},
  parallels: {},
}

async function seedPerson(name: string, role: 'owner' | 'member') {
  const userId = generateId()
  const token = generateShortId(40)
  const email = `${name.toLowerCase()}-${userId}@e2e.example`
  await sql.begin(async (tx) => {
    await tx`insert into "user" (id, name, email, normalized_email, email_verified, created_at, updated_at)
      values (${userId}, ${name}, ${email}, ${email}, true, now(), now())`
    await tx`insert into user_stats (id, user_id) values (${generateId()}, ${userId})`
    await tx`insert into member (id, user_id, organization_id, role)
      values (${generateId()}, ${userId}, ${organizationId}, ${role})`
    await tx`insert into session (id, token, user_id, active_organization_id, expires_at, created_at, updated_at)
      values (${generateId()}, ${token}, ${userId}, ${organizationId}, now() + interval '1 day', now(), now())`
  })
  userIds.push(userId)
  return {
    userId,
    cookie: encodeURIComponent(`${token}.${await makeSignature(token, authSecret)}`),
  }
}

async function seed() {
  await sql`insert into organization (id, name, slug, created_at)
    values (${organizationId}, 'Workspace requests fixture', ${organizationId}, now())`
  await sql`insert into subscription (id, plan, reference_id, status, seats, metadata, period_start, period_end)
    values (${generateId()}, 'enterprise', ${organizationId}, 'active', 5,
      ${sql.json({ plan: 'enterprise', referenceId: organizationId, seats: 5, monthlyPrice: 100 })},
      now(), now() + interval '1 month')`
  const admin = await seedPerson('Admin', 'owner')
  const antti = await seedPerson('Antti', 'member')
  const dana = await seedPerson('Dana', 'member')
  const vera = await seedPerson('Vera', 'member')
  for (const [id, name] of [
    [workspaceId, 'Finance'],
    [otherWorkspaceId, 'Research'],
  ]) {
    await sql`insert into project (id, name, owner_id, organization_id)
      values (${id}, ${name}, ${admin.userId}, ${organizationId})`
    await sql`insert into workspace (id, project_id, name, owner_id, billed_account_user_id, organization_id, workspace_mode)
      values (${id}, ${id}, ${name}, ${admin.userId}, ${admin.userId}, ${organizationId}, 'organization')`
    for (const [person, permission] of [
      [admin, 'admin'],
      [antti, 'write'],
      [dana, 'write'],
      [vera, 'read'],
    ] as const)
      await sql`insert into permissions (id, user_id, entity_type, entity_id, permission_type)
        values (${generateId()}, ${person.userId}, 'workspace', ${id}, ${permission})`
  }
  await sql`insert into permission_group (id, organization_id, name, config, created_by, is_default)
    values (${generateId()}, ${organizationId}, 'Basic',
      ${sql.json({ allowedIntegrations: ['agent', 'response'] })}, ${admin.userId}, true)`
  const grantId = generateId()
  await sql`insert into access_grant (id, organization_id, name, reason, applies_everywhere, personal_user_id, created_by)
    values (${grantId}, ${organizationId}, 'Schedule for Antti', '', true, ${antti.userId}, ${admin.userId})`
  await sql`insert into access_grant_item (id, grant_id, target_key)
    values (${generateId()}, ${grantId}, ${getAccessRequestTargetKey(SCHEDULE)})`
  await sql`insert into access_grant_member (id, grant_id, user_id, added_by)
    values (${generateId()}, ${grantId}, ${antti.userId}, ${admin.userId})`
  return { admin, antti, dana, vera }
}

/** Deploys a schedule that is due, fires the cron endpoint, and returns how its run ended. */
async function fireDueSchedule(ownerId: string, inWorkspace = workspaceId) {
  const workflowId = generateId()
  const versionId = generateId()
  workflowIds.push(workflowId)
  await sql`insert into workflow (id, user_id, workspace_id, name, is_deployed, deployed_at, last_synced, created_at, updated_at)
    values (${workflowId}, ${ownerId}, ${inWorkspace}, ${`Nightly close ${workflowIds.length}`}, true, now(), now(), now(), now())`
  await sql`insert into workflow_deployment_version (id, workflow_id, version, state, is_active)
    values (${versionId}, ${workflowId}, 1, ${sql.json(DEPLOYED_STATE)}, true)`
  await sql`insert into workflow_schedule (id, workflow_id, deployment_version_id, block_id, cron_expression, trigger_type, next_run_at, created_at, updated_at)
    values (${generateId()}, ${workflowId}, ${versionId}, 'trigger', ${CRON}, 'schedule',
      now() at time zone 'utc' - interval '1 minute', now(), now())`
  // boundary-raw-fetch: calls the cron endpoint the way the scheduler does
  const response = await fetch(new URL('/api/schedules/execute', baseUrl), {
    headers: { authorization: `Bearer ${cronSecret}` },
  })
  assert(response.ok, `The cron endpoint answered ${response.status}`)
  let status = ''
  await expect
    .poll(
      async () => {
        const [log] = await sql`select status, level from workflow_execution_logs
          where workflow_id = ${workflowId} and ended_at is not null`
        status = log ? `${log.status}/${log.level}` : ''
        return status
      },
      { timeout: 90_000 }
    )
    .not.toBe('')
  return status
}

async function open(browser: Browser, { cookie }: { cookie: string }) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await context.addCookies([
    { name: 'better-auth.session_token', value: cookie, url: baseUrl.origin },
  ])
  const page = await context.newPage()
  page.setDefaultTimeout(60_000)
  const prompt = page.getByRole('region', { name: 'Cookie preferences' })
  await page.addLocatorHandler(prompt, () =>
    prompt
      .getByRole('button', { name: /^(Reject all|Accept all)$/ })
      .first()
      .click()
  )
  return page
}

async function capture(page: Page, name: string) {
  if (screenshotDir) await page.screenshot({ path: join(screenshotDir, `${name}.png`) })
}

async function check(name: string, page: Page | null, run: () => Promise<void>) {
  const started = performance.now()
  const durationMs = () => Math.round(performance.now() - started)
  try {
    await run()
    checks.push({ name, status: 'passed', durationMs: durationMs() })
    logger.info('Check passed', { name })
  } catch (error) {
    if (page) await capture(page, `failed-${checks.length}`)
    checks.push({ name, status: 'failed', durationMs: durationMs(), error: getErrorMessage(error) })
    logger.error('Check failed', { name, error: getErrorMessage(error) })
    process.exitCode = 1
  }
}

const go = (page: Page, path: string) =>
  page.goto(new URL(path, baseUrl).href, { waitUntil: 'domcontentloaded', timeout: 240_000 })

/** Opens the request dialog for an item from Settings → Requests → Browse access. */
async function openRequest(page: Page, label: string, inWorkspace = workspaceId) {
  await go(page, `/workspace/${inWorkspace}/settings/requests?view=catalog&search=${label}`)
  await page.getByRole('button', { name: `Request access to ${label}`, exact: true }).click()
  return page.getByRole('dialog')
}

/** Opens the oldest pending request for an item as an administrator. */
async function openReview(page: Page, title: string) {
  await go(page, `/o/${organizationId}/settings/requests?view=review`)
  await page
    .getByRole('button', { name: /^Review/ })
    .last()
    .click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText(title, { exact: true }).first()).toBeVisible()
  return dialog
}

async function run() {
  const { admin, antti, dana, vera } = await seed()
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true })
  const browser = await chromium.launch({
    executablePath: process.env.WORKSPACE_REQUESTS_E2E_BROWSER_PATH,
  })
  try {
    const pages = {
      admin: await open(browser, admin),
      antti: await open(browser, antti),
      dana: await open(browser, dana),
      vera: await open(browser, vera),
    }

    await check(
      'a due schedule fails though its owner has a grant of their own',
      null,
      async () => {
        assert.equal(await fireDueSchedule(antti.userId), 'failed/error')
      }
    )

    await check('the builder locks Schedule for that owner too', pages.antti, async () => {
      await go(pages.antti, `/workspace/${workspaceId}/w/${workflowIds[0]}`)
      const locked = pages.antti.getByRole('button', { name: 'View or request access to Schedule' })
      const dialog = pages.antti.getByRole('dialog')
      /** Rows move while the toolbar loads, so a click can land where Schedule no longer is. */
      await expect(async () => {
        if (!(await dialog.isVisible())) await locked.click({ timeout: 5_000 })
        await expect(dialog).toBeVisible({ timeout: 2_000 })
      }).toPass({ timeout: 60_000 })
      await expect(
        dialog.getByText('Everyone in Finance and its automated runs', { exact: true })
      ).toBeVisible()
      await capture(pages.antti, '0-builder-locked')
    })

    await check(
      'an administrator sees that grant does nothing for the runs',
      pages.admin,
      async () => {
        const grants = `/o/${organizationId}/settings/grants?access-workspace=${workspaceId}`
        const item = encodeURIComponent(getAccessRequestTargetKey(SCHEDULE))
        for (const [view, name] of [
          [`access-user=${antti.userId}`, 'check-access'],
          [`access-item=${item}`, 'who-has-this'],
        ]) {
          await go(pages.admin, `${grants}&${view}`)
          await expect(pages.admin.getByText('Schedule for Antti').first()).toBeVisible()
          await capture(pages.admin, `0-${name}`)
          await expect(
            pages.admin.getByText('Has no effect on automated runs', { exact: true })
          ).toBeVisible({ timeout: 10_000 })
        }
      }
    )

    await check('a member asks for Schedule, only for the workspace', pages.antti, async () => {
      const dialog = await openRequest(pages.antti, 'Schedule')
      await expect(
        dialog.getByText('Everyone in Finance and its automated runs', { exact: true })
      ).toBeVisible()
      await expect(dialog.getByRole('radio')).toHaveCount(0)
      await dialog.getByRole('textbox').fill('Nightly close needs to run on its own')
      await capture(pages.antti, '1-request-schedule')
      await dialog.getByRole('button', { name: 'Send request' }).click()
      await expect(dialog).toHaveCount(0)
    })

    await check('a colleague joins the open request', pages.dana, async () => {
      const dialog = await openRequest(pages.dana, 'Schedule')
      await expect(dialog.getByText('Antti', { exact: true })).toBeVisible()
      await capture(pages.dana, '2-join-request')
      await dialog.getByRole('button', { name: 'Add my request' }).click()
      await expect(dialog).toHaveCount(0)
    })

    await check('someone who can only view is told whom to ask', pages.vera, async () => {
      const slack = await openRequest(pages.vera, 'Slack')
      await expect(slack.getByText('Just you, in all your workspaces')).toBeVisible()
      await expect(slack.getByRole('radio')).toHaveCount(0)
      await go(
        pages.vera,
        `/workspace/${workspaceId}/settings/requests?view=catalog&search=Schedule`
      )
      await expect(
        pages.vera.getByRole('button', { name: /^Request access to .+: / }).first()
      ).toBeVisible()
      await expect(
        pages.vera.getByRole('button', { name: 'Request access to Schedule', exact: true })
      ).toHaveCount(0)
      const discovery = await pages.vera.request.get(
        new URL(
          `/api/access-requests/discovery?kind=workspace&workspaceId=${workspaceId}&targetKey=${encodeURIComponent(getAccessRequestTargetKey(SCHEDULE))}&limit=1&offset=0`,
          baseUrl
        ).href
      )
      assert(discovery.ok(), `Discovery answered ${discovery.status()}`)
      const [entry] = (await discovery.json()).entries
      assert.equal(entry.state, 'unavailable')
      assert.equal(entry.reason, 'Ask someone who can edit this workspace to request this.')
      await capture(pages.vera, '3-view-only')
    })

    await check('an administrator approves one entry for both people', pages.admin, async () => {
      const dialog = await openReview(pages.admin, 'Schedule for Finance')
      await expect(dialog.getByText('Requested by 2 people')).toBeVisible()
      await expect(dialog.getByText('Nightly close needs to run on its own')).toBeVisible()
      await expect(dialog.getByRole('button', { name: 'Approve', exact: true })).toBeEnabled()
      await capture(pages.admin, '4-review')
      await dialog.getByRole('button', { name: 'Approve', exact: true }).click()
      await expect(dialog).toHaveCount(0)
      const requests = await sql`select status from permission_access_request
        where organization_id = ${organizationId}`
      assert.deepEqual(
        requests.map(({ status }) => status),
        ['fulfilled', 'fulfilled']
      )
    })

    await check('the next due schedule runs, in that workspace only', null, async () => {
      assert.equal(await fireDueSchedule(antti.userId), 'completed/info')
      assert.equal(await fireDueSchedule(antti.userId, otherWorkspaceId), 'failed/error')
    })

    await check('both people read that the workspace can use it', pages.dana, async () => {
      for (const page of [pages.antti, pages.dana]) {
        await go(page, `/workspace/${workspaceId}/settings/requests`)
        await page.getByText('Schedule', { exact: true }).first().click()
        await expect(page.getByText(/Finance can now use Schedule/)).toBeVisible()
      }
      await capture(pages.dana, '5-approved')
    })

    await check('the grant names who asked for it', pages.admin, async () => {
      const [grant] = await sql`select id from access_grant
        where organization_id = ${organizationId} and from_requests`
      await go(pages.admin, `/o/${organizationId}/settings/grants?grant=${grant.id}`)
      await expect(pages.admin.getByText('Antti, Dana', { exact: true })).toBeVisible()
      await capture(pages.admin, '6-grant')
    })

    await check('an administrator edits that grant and saves it', pages.admin, async () => {
      await pages.admin.getByPlaceholder(/^e\.g\., Quarter-end/).fill('Runs the nightly close')
      await pages.admin.getByRole('button', { name: 'Save', exact: true }).click()
      await expect
        .poll(async () => {
          const [grant] = await sql`select reason, audience from access_grant
            where organization_id = ${organizationId} and from_requests`
          return [grant.reason, grant.audience]
        })
        .toEqual(['Runs the nightly close', 'workspaces'])
    })

    await check('a member chooses who needs Slack', pages.dana, async () => {
      const dialog = await openRequest(pages.dana, 'Slack')
      await expect(dialog.getByRole('radio', { name: /This workspace/ })).toBeChecked()
      await capture(pages.dana, '7-request-slack')
      await dialog.getByRole('button', { name: 'Send request' }).click()
      await expect(dialog).toHaveCount(0)
    })

    await check('approving it for the person warns, with a note', pages.admin, async () => {
      const dialog = await openReview(pages.admin, 'Slack for Finance')
      await dialog.getByRole('button', { name: /Grant to this workspace/ }).click()
      await pages.admin.getByRole('menuitem', { name: 'Grant to this person' }).click()
      await expect(dialog.getByText(/won’t make automated runs work/)).toBeVisible()
      await dialog.getByRole('textbox').last().fill('Start with yourself')
      await capture(pages.admin, '8-changed-choice')
      await dialog.getByRole('button', { name: 'Approve', exact: true }).click()
      await expect(dialog).toHaveCount(0)
    })

    await check('the requester sees what changed and asks again', pages.dana, async () => {
      await go(pages.dana, `/workspace/${workspaceId}/settings/requests`)
      await pages.dana.getByText('Slack', { exact: true }).first().click()
      await expect(pages.dana.getByText('Start with yourself')).toBeVisible()
      await expect(pages.dana.getByText('Just you, in Finance', { exact: true })).toBeVisible()
      const askAgain = pages.dana.getByRole('button', { name: 'Request for this workspace' })
      await expect(askAgain).toBeVisible()
      await capture(pages.dana, '9-approved-with-change')
      await askAgain.click()
      const dialog = pages.dana.getByRole('dialog').last()
      await expect(dialog.getByRole('button', { name: 'Send request' })).toBeEnabled()
      await capture(pages.dana, '10-ask-again')
      await dialog.getByRole('button', { name: 'Send request' }).click()
      await expect
        .poll(async () =>
          (
            await sql`select requested_for from permission_access_request
              where organization_id = ${organizationId} and status = 'pending'`
          ).map(({ requested_for }) => requested_for)
        )
        .toEqual(['workspace'])
    })
  } finally {
    await browser.close()
  }
}

async function cleanup() {
  if (workflowIds.length) {
    await sql`delete from async_jobs where payload->>'workflowId' in ${sql(workflowIds)}`
    await sql`delete from workflow_execution_logs where workflow_id in ${sql(workflowIds)}`
    await sql`delete from workflow_execution_snapshots where workflow_id in ${sql(workflowIds)}`
  }
  await sql`delete from subscription where reference_id = ${organizationId}`
  await sql`delete from access_grant where organization_id = ${organizationId}`
  await sql`delete from permission_group where organization_id = ${organizationId}`
  await sql`delete from workspace where id in ${sql(workspaceIds)}`
  await sql`delete from project where id in ${sql(workspaceIds)}`
  await sql`delete from organization where id = ${organizationId}`
  if (userIds.length) await sql`delete from "user" where id in ${sql(userIds)}`
}

try {
  await run()
} catch (error) {
  logger.error('Workspace access requests E2E failed', { error: getErrorMessage(error) })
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
    transport: 'Real browser and cron endpoint against a local Next.js app and PostgreSQL',
    checks,
  }
  if (reportPath) await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`)
  logger.info('Workspace access requests E2E finished', {
    status: report.status,
    passed: checks.filter((item) => item.status === 'passed').length,
    total: checks.length,
  })
}
