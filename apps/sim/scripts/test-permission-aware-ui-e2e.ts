import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect as browserExpect, type Page } from '@playwright/test'
import { assertDisposableTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId, generateShortId } from '@sim/utils/id'
import { escapeRegExp } from '@sim/utils/string'
import { makeSignature } from 'better-auth/crypto'
import postgres from 'postgres'
import { getAccessRequestTargetKey } from '@/lib/access-requests/targets'
import { CONNECTOR_META_REGISTRY } from '@/connectors/registry'
import { requestOnOwnConnection } from '@/scripts/e2e-api-request'

/**
 * Proves that a page offers a member only what their permission group allows, in a real browser
 * against a running local app (with `NEXT_PUBLIC_FORCE_HOSTED=true`, since BYOK is hosted only)
 * and a disposable local PostgreSQL database. Two members each get a workspace of their own with a
 * knowledge base: one workspace governed by a restrictive group, one by none. Every check runs for
 * both, so a control missing for everyone cannot pass as hidden.
 */
const logger = createLogger('PermissionAwareUiE2E')
const expect = browserExpect.configure({ timeout: 60_000 })

function requiredEnvironment(name: string): string {
  const value = process.env[name]
  assert(value, `${name} must be explicitly provided`)
  return value
}

const baseUrl = new URL(requiredEnvironment('PERMISSION_UI_E2E_BASE_URL'))
const databaseUrl = assertDisposableTestDatabaseUrl(
  requiredEnvironment('PERMISSION_UI_E2E_DATABASE_URL')
)
const authSecret = requiredEnvironment('PERMISSION_UI_E2E_AUTH_SECRET')
const screenshotDir = process.env.PERMISSION_UI_E2E_SCREENSHOT_DIR
assert(
  ['localhost', '127.0.0.1', '[::1]'].includes(baseUrl.hostname),
  'The app must use a loopback host'
)

const sql = postgres(databaseUrl.toString(), { max: 2 })
const organizationId = generateId()
const workspaceIds: string[] = []
const userIds: string[] = []
const checks: { name: string; status: 'passed' | 'failed'; durationMs: number; error?: string }[] =
  []
const startedAt = new Date().toISOString()

/** Connectors named here take API keys: one that needs an OAuth app is requestable only where the app exists. */
const RESTRICTIONS = {
  disableKnowledgeBaseFileUpload: true,
  allowedKnowledgeConnectors: ['notion'],
  allowedModelProviders: ['anthropic'],
  disableTableCreation: true,
  disableLogExport: true,
  hideCostInfo: true,
}

interface Viewer {
  cookie: string
  apiKey: string
  workspaceId: string
  knowledgeBaseId: string
}

async function seedMember(
  name: string,
  role: 'owner' | 'member'
): Promise<{ userId: string; cookie: string; apiKey: string }> {
  const userId = generateId()
  const token = generateShortId(40)
  const apiKey = `sk-sim-fixture-${generateId()}`
  const email = `${userId}@e2e.example`
  await sql.begin(async (tx) => {
    await tx`insert into "user" (id, name, email, normalized_email, email_verified, created_at, updated_at)
      values (${userId}, ${name}, ${email}, ${email}, true, now(), now())`
    await tx`insert into user_stats (id, user_id) values (${generateId()}, ${userId})`
    await tx`insert into member (id, user_id, organization_id, role)
      values (${generateId()}, ${userId}, ${organizationId}, ${role})`
    await tx`insert into session (id, token, user_id, active_organization_id, expires_at, created_at, updated_at)
      values (${generateId()}, ${token}, ${userId}, ${organizationId}, now() + interval '1 day', now(), now())`
    await tx`insert into api_key (id, user_id, name, key, key_hash, type)
      values (${generateId()}, ${userId}, 'Fixture', ${apiKey}, ${sha256Hex(apiKey)}, 'personal')`
  })
  userIds.push(userId)
  return {
    userId,
    cookie: encodeURIComponent(`${token}.${await makeSignature(token, authSecret)}`),
    apiKey,
  }
}

/** A workspace of the organization where only `adminId` has access, with one knowledge base. */
async function seedWorkspace(ownerId: string, adminId: string, permissionGroupId?: string) {
  const workspaceId = generateId()
  const knowledgeBaseId = generateId()
  workspaceIds.push(workspaceId)
  await sql.begin(async (tx) => {
    await tx`insert into project (id, name, owner_id, organization_id)
      values (${workspaceId}, 'Fixture', ${ownerId}, ${organizationId})`
    await tx`insert into workspace (id, project_id, name, owner_id, billed_account_user_id, organization_id, workspace_mode)
      values (${workspaceId}, ${workspaceId}, 'Fixture', ${ownerId}, ${ownerId}, ${organizationId}, 'organization')`
    await tx`insert into permissions (id, user_id, entity_type, entity_id, permission_type)
      values (${generateId()}, ${adminId}, 'workspace', ${workspaceId}, 'admin')`
    await tx`insert into knowledge_base (id, user_id, workspace_id, name)
      values (${knowledgeBaseId}, ${ownerId}, ${workspaceId}, 'Handbook')`
    if (permissionGroupId)
      await tx`insert into permission_group_workspace (id, permission_group_id, workspace_id, organization_id)
        values (${generateId()}, ${permissionGroupId}, ${workspaceId}, ${organizationId})`
  })
  return { workspaceId, knowledgeBaseId }
}

async function seed() {
  await sql`insert into organization (id, name, slug, created_at)
    values (${organizationId}, 'Permission UI fixture', ${organizationId}, now())`
  await sql`insert into subscription (id, plan, reference_id, status, seats, metadata, period_start, period_end)
    values (${generateId()}, 'enterprise', ${organizationId}, 'active', 5,
      ${sql.json({ plan: 'enterprise', referenceId: organizationId, seats: 5, monthlyPrice: 100 })},
      now(), now() + interval '1 month')`
  const { userId: ownerId, ...openSession } = await seedMember('Open Member', 'owner')
  const { userId: restrictedId, ...restrictedSession } = await seedMember(
    'Restricted Member',
    'member'
  )
  await sql`insert into permission_group (id, organization_id, name, config, created_by)
    values (${organizationId}, ${organizationId}, 'Connectors only', ${JSON.stringify(RESTRICTIONS)}::text::jsonb, ${ownerId})`
  const open: Viewer = { ...openSession, ...(await seedWorkspace(ownerId, ownerId)) }
  const restricted: Viewer = {
    ...restrictedSession,
    ...(await seedWorkspace(ownerId, restrictedId, organizationId)),
  }
  return { open, restricted }
}

async function check(name: string, run: () => Promise<void>) {
  const started = performance.now()
  const durationMs = () => Math.round(performance.now() - started)
  try {
    await run()
    checks.push({ name, status: 'passed', durationMs: durationMs() })
  } catch (error) {
    checks.push({ name, status: 'failed', durationMs: durationMs(), error: getErrorMessage(error) })
    logger.error('Check failed', { name, error: getErrorMessage(error) })
    process.exitCode = 1
  }
}

async function visit(page: Page, workspaceId: string, path: string) {
  await page.goto(new URL(`/workspace/${workspaceId}${path}`, baseUrl).href, {
    waitUntil: 'domcontentloaded',
    timeout: 240_000,
  })
}

async function capture(page: Page, name: string) {
  if (screenshotDir) await page.screenshot({ path: join(screenshotDir, `${name}.png`) })
}

async function run() {
  const viewers = await seed()
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true })
  const browser = await chromium.launch()
  try {
    for (const [viewer, { cookie, apiKey, workspaceId, knowledgeBaseId }] of Object.entries(
      viewers
    )) {
      const offered = viewer === 'open' ? 1 : 0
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

      await check(`${viewer}: knowledge base uploads`, async () => {
        await visit(page, workspaceId, `/knowledge/${knowledgeBaseId}`)
        await expect(page.getByText('No documents yet')).toBeVisible({ timeout: 180_000 })
        await expect(page.getByRole('button', { name: 'New connector' })).toBeVisible()
        await expect(page.getByRole('button', { name: 'New documents' })).toHaveCount(offered * 2)
        await capture(page, `${viewer}-knowledge-base`)
      })

      await check(`${viewer}: connector choices`, async () => {
        await page.getByRole('button', { name: 'New connector' }).click()
        const dialog = page.getByRole('dialog')
        await expect(dialog.getByText('Notion', { exact: true })).toBeVisible()
        await expect(dialog.getByRole('button', { name: 'Discord', exact: true })).toHaveCount(
          offered
        )
        await capture(page, `${viewer}-connectors`)
      })

      await check(`${viewer}: a request in place of a blocked connector's form`, async () => {
        const dialog = page
          .getByRole('dialog')
          .filter({ has: page.getByPlaceholder('Search sources...') })
        const request = dialog.getByRole('button', { name: 'Request access to Discord' })
        await expect(request).toHaveCount(1 - offered)
        await expect(dialog.getByRole('button', { name: 'Request access to Notion' })).toHaveCount(
          0
        )
        if (viewer === 'open') return
        await request.click()
        await page.getByRole('button', { name: 'Send request' }).click()
        const pending = dialog.getByRole('link', { name: 'View request for Discord' })
        await expect(pending).toBeVisible()
        await expect(request).toHaveCount(0)
        await dialog.getByPlaceholder('Search sources...').fill('discord')
        await expect(pending).toBeVisible()
        await capture(page, `${viewer}-requested-connector`)
      })

      await check(`${viewer}: a link to one connector`, async () => {
        await visit(page, workspaceId, `/knowledge/${knowledgeBaseId}?addConnector=discord`)
        const dialog = page.getByRole('dialog')
        await expect(dialog).toBeVisible()
        await expect(dialog.getByPlaceholder('Search sources...')).toHaveCount(1 - offered)
      })

      await check(`${viewer}: upload field when creating a base`, async () => {
        await visit(page, workspaceId, '/knowledge')
        await expect(page.getByText('Handbook')).toBeVisible({ timeout: 180_000 })
        await page.getByRole('button', { name: 'New base' }).first().click()
        const dialog = page.getByRole('dialog')
        await expect(dialog.getByText('Chunking strategy')).toBeVisible()
        await expect(dialog.getByText('Upload documents')).toHaveCount(offered)
      })

      await check(`${viewer}: model providers on BYOK`, async () => {
        await visit(page, workspaceId, '/settings/byok')
        /** Provider icons carry an SVG title with the same text as the row. */
        const provider = (name: string) =>
          page
            .locator('span[data-overflow-text]')
            .filter({ hasText: new RegExp(`^${escapeRegExp(name)}$`) })
        await expect(provider('Anthropic')).toBeVisible({ timeout: 180_000 })
        /** The open member blocks Fal.ai for the group below, before the restricted one arrives. */
        for (const name of ['OpenAI', 'Mistral', 'Fal.ai']) {
          await expect(provider(name)).toHaveCount(offered)
        }
        await expect(provider('Cohere')).toBeVisible()
        await expect(provider('Firecrawl')).toBeVisible()
        await expect(page.getByRole('link', { name: 'Request access' })).toHaveCount(1 - offered)
        await capture(page, `${viewer}-byok`)
      })

      if (viewer === 'open') {
        await check('open: an admin can block Fal.ai', async () => {
          await page.goto(
            new URL(
              `/o/${organizationId}/settings/access-control?group-id=${organizationId}&group-tab=providers`,
              baseUrl
            ).href,
            { waitUntil: 'domcontentloaded', timeout: 240_000 }
          )
          const access = page.getByLabel(/^Fal\.ai: /)
          await access.scrollIntoViewIfNeeded({ timeout: 180_000 })
          await expect(access).toHaveAccessibleName('Fal.ai: Allowed')
          await access.click()
          await page.getByRole('menuitemradio', { name: 'Unavailable' }).click()
          await capture(page, 'admin-providers')
          await page.getByRole('button', { name: 'Save' }).click()
          await expect
            .poll(async () => {
              const [group] =
                await sql`select config from permission_group where id = ${organizationId}`
              return group.config.deniedModelVendors
            })
            .toEqual(['falai'])
        })
      }

      await check(`${viewer}: table creation`, async () => {
        await visit(page, workspaceId, '/tables')
        await expect(page.getByText('No tables yet')).toBeVisible({ timeout: 180_000 })
        await expect(page.getByRole('button', { name: 'New folder' })).toBeVisible()
        await expect(page.getByRole('button', { name: 'New table' })).toHaveCount(offered * 2)
        await expect(page.getByRole('button', { name: 'Import CSV' })).toHaveCount(offered)
      })

      await check(`${viewer}: log export and cost`, async () => {
        await visit(page, workspaceId, '/logs')
        await expect(page.getByRole('button', { name: 'Dashboard' })).toBeVisible({
          timeout: 180_000,
        })
        await expect(page.getByRole('button', { name: 'Export' })).toHaveCount(offered)
        await expect(page.getByText('Cost', { exact: true })).toHaveCount(offered)
      })

      await check(`${viewer}: adding workspace files to a base`, async () => {
        const response = await requestOnOwnConnection(
          context.request,
          new URL(`/api/v2/knowledge/${knowledgeBaseId}/documents/from-workspace-files`, baseUrl)
            .href,
          {
            method: 'POST',
            headers: { 'X-API-Key': apiKey },
            data: { workspaceId, fileReferences: ['files/missing.pdf'] },
          }
        )
        const body = await response.text()
        assert.equal(response.status(), viewer === 'restricted' ? 403 : 200, body)
        assert.equal(
          body.includes("not available under your organization's permission group"),
          viewer === 'restricted',
          `${response.status()} ${body}`
        )
      })
      if (viewer === 'restricted') {
        const deniedAccessRequests = Object.keys(CONNECTOR_META_REGISTRY).map((id) =>
          getAccessRequestTargetKey({ kind: 'knowledge_connector', id })
        )
        const restrict = (changes: Record<string, string[]>) =>
          sql`update permission_group
            set config = ${sql.json({ ...RESTRICTIONS, ...changes })}
            where id = ${organizationId}`
        /** Leaves the page first, so the answer read is the new page's and not an earlier poll. */
        const openBase = async () => {
          await page.goto('about:blank')
          const [discovered] = await Promise.all([
            page.waitForResponse(
              (response) => response.url().includes('targetKind=knowledge_connector'),
              { timeout: 240_000 }
            ),
            visit(page, workspaceId, `/knowledge/${knowledgeBaseId}`),
          ])
          await expect(page.getByText('No documents yet')).toBeVisible({ timeout: 180_000 })
          return discovered.json()
        }
        const newConnector = page.getByRole('button', { name: 'New connector' })
        const picker = page
          .getByRole('dialog')
          .filter({ has: page.getByPlaceholder('Search sources...') })

        await check('restricted: an approval while the list is open', async () => {
          await restrict({})
          await openBase()
          await newConnector.click()
          const row = picker.getByText('Discord', { exact: true })
          const setUp = picker.getByRole('button', { name: 'Discord', exact: true })
          await expect(row).toHaveCount(1)
          await expect(setUp).toHaveCount(0)
          await restrict({ allowedKnowledgeConnectors: ['notion', 'discord'] })
          const deadline = Date.now() + 90_000
          while ((await setUp.count()) === 0) {
            assert.equal(await row.count(), 1, 'Discord left the list or was listed twice')
            assert(Date.now() < deadline, 'The approval never reached the open list')
            await page.waitForTimeout(100)
          }
          await setUp.click()
          await expect(page.getByRole('heading', { name: 'Configure Discord' })).toBeVisible()
        })

        await check('restricted: connectors to request when none are allowed', async () => {
          await restrict({ allowedKnowledgeConnectors: [] })
          await openBase()
          await newConnector.click()
          await expect(picker.getByRole('button', { name: 'Request access to Gong' })).toBeVisible()
        })

        await check('restricted: retrying when the choices fail to load', async () => {
          const discovery = '**/api/access-requests/discovery?*targetKind=knowledge_connector*'
          await page.goto('about:blank')
          await page.route(discovery, (route) => route.abort())
          await visit(page, workspaceId, `/knowledge/${knowledgeBaseId}`)
          await expect(page.getByText('No documents yet')).toBeVisible({ timeout: 180_000 })
          await newConnector.click()
          const retry = picker.getByRole('button', { name: 'Try again' })
          await expect(retry).toBeVisible()
          await page.unroute(discovery)
          await page.route(discovery, async (route) => {
            await page.waitForTimeout(2_000)
            await route.continue()
          })
          await retry.click()
          await expect(picker.getByRole('button', { name: 'Retrying…' })).toBeVisible()
          await expect(picker.getByRole('button', { name: 'Request access to Gong' })).toBeVisible()
          await page.unroute(discovery)
        })

        await check('restricted: an earlier request while new ones are paused', async () => {
          await sql`insert into organization_access_request_settings (organization_id, allow_requests)
            values (${organizationId}, false)
            on conflict (organization_id) do update set allow_requests = false`
          await openBase()
          await newConnector.click()
          await expect(picker.getByRole('link', { name: 'View request for Discord' })).toBeVisible()
          await expect(picker.getByRole('button', { name: /^Request access to / })).toHaveCount(0)
          await sql`delete from organization_access_request_settings
            where organization_id = ${organizationId}`
        })

        await check('restricted: no connectors when all are unavailable', async () => {
          await restrict({ allowedKnowledgeConnectors: [], deniedAccessRequests })
          const { entries } = await openBase()
          assert(entries.length > 0)
          assert(entries.every(({ state }: { state: string }) => state === 'unavailable'))
          /** The button is also absent until the answer renders, so give a wrong one time to show. */
          await page.waitForTimeout(3_000)
          await expect(newConnector).toHaveCount(0)
        })

        await check('restricted: an unavailable connector is not listed', async () => {
          await restrict({ deniedAccessRequests })
          await openBase()
          await newConnector.click()
          await expect(picker.getByText('Notion', { exact: true })).toBeVisible()
          await picker.getByPlaceholder('Search sources...').fill('discord')
          await expect(picker.getByText('No sources found')).toBeVisible()
        })
      }
      await context.close()
    }
  } finally {
    await browser.close()
  }
}

async function cleanup() {
  await sql`delete from subscription where reference_id = ${organizationId}`
  await sql`delete from permission_group where organization_id = ${organizationId}`
  if (workspaceIds.length) {
    await sql`delete from workspace where id in ${sql(workspaceIds)}`
    await sql`delete from project where id in ${sql(workspaceIds)}`
  }
  await sql`delete from organization where id = ${organizationId}`
  if (userIds.length) await sql`delete from "user" where id in ${sql(userIds)}`
}

try {
  await run()
} catch (error) {
  logger.error('Permission-aware UI E2E failed', { error: getErrorMessage(error) })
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
    checks,
  }
  if (process.env.PERMISSION_UI_E2E_REPORT_PATH) {
    await writeFile(
      process.env.PERMISSION_UI_E2E_REPORT_PATH,
      `${JSON.stringify(report, null, 2)}\n`
    )
  }
  logger.info('Permission-aware UI E2E finished', {
    status: report.status,
    passed: checks.filter((item) => item.status === 'passed').length,
    total: checks.length,
  })
}
