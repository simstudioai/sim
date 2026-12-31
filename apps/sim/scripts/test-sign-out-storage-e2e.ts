import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { type Browser, chromium, expect as browserExpect, type Page } from '@playwright/test'
import { assertDisposableTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId, generateShortId } from '@sim/utils/id'
import { toRecord } from '@sim/utils/object'
import { truncate } from '@sim/utils/string'
import { makeSignature } from 'better-auth/crypto'
import postgres from 'postgres'

/**
 * Sign-out erases the signed-in user's IndexedDB data, as a person meets it: Chromium against a
 * local app (`next start`), its realtime server and a disposable database. User A edits a text file
 * in one tab while the server holds the save, and a second tab edits the same file with its save
 * never answered; synthetic code history, terminal rows and live-document edits sit beside the
 * draft the editor wrote. A signs out from the first tab. The held save must still reach the
 * server, both tabs must land on `/login`, and the store must hold none of A's records, not after
 * the second tab reloads, not after a reload, and not once user B signs in. The report lists key
 * names and checks only; it never holds a stored value or a session token.
 *
 *   SIGN_OUT_STORAGE_E2E_BASE_URL=http://127.0.0.1:3028 \
 *   SIGN_OUT_STORAGE_E2E_DATABASE_URL=postgres://…/sim_test \
 *   SIGN_OUT_STORAGE_E2E_AUTH_SECRET=… \
 *   SIGN_OUT_STORAGE_E2E_REPORT_PATH=/tmp/sign-out-storage-report.json \
 *   bun run test:sign-out-storage:e2e
 */
const logger = createLogger('SignOutStorageE2E')
const startedAt = new Date().toISOString()
const expect = browserExpect.configure({ timeout: 60_000 })
const PAGE_LOAD_TIMEOUT_MS = 180_000
/** The idb-keyval default store, which holds only the signed-in user's data. */
const IDB_NAME = 'keyval-store'
const IDB_STORE = 'keyval'

function requiredEnvironment(name: string): string {
  const value = process.env[name]
  assert(value, `${name} must be explicitly provided`)
  return value
}

const baseUrl = new URL(requiredEnvironment('SIGN_OUT_STORAGE_E2E_BASE_URL'))
assert(new Set(['localhost', '127.0.0.1', '[::1]']).has(baseUrl.hostname), 'Use a loopback app')
assert.equal(baseUrl.protocol, 'http:', 'Use local HTTP')
const databaseUrl = assertDisposableTestDatabaseUrl(
  requiredEnvironment('SIGN_OUT_STORAGE_E2E_DATABASE_URL')
)
const authSecret = requiredEnvironment('SIGN_OUT_STORAGE_E2E_AUTH_SECRET')
const reportPath = resolve(requiredEnvironment('SIGN_OUT_STORAGE_E2E_REPORT_PATH'))
const artifactDirectory = `${reportPath}.artifacts`

const sql = postgres(databaseUrl.toString(), { max: 2 })

interface Fixture {
  userId: string
  name: string
  workspaceId: string
  sessionToken: string
  cookie: string
}

async function fixture(label: string): Promise<Fixture> {
  const sessionToken = generateShortId()
  return {
    userId: generateId(),
    name: `Sign-out storage proof ${label}`,
    workspaceId: generateId(),
    sessionToken,
    cookie: encodeURIComponent(`${sessionToken}.${await makeSignature(sessionToken, authSecret)}`),
  }
}

const userA = await fixture('A')
const userB = await fixture('B')
/** Distinct text in each of A's records, searched for afterwards and never reported. */
const marker = `confidential-${generateShortId()}`
const firstTabEdit = ` first-tab-${marker}`
const secondTabEdit = ` second-tab-${marker}`
let fileId = ''

const checks: {
  name: string
  status: 'passed' | 'failed'
  durationMs: number
  error?: string
  screenshot?: string
}[] = []
const storage: Record<string, string[]> = {}
let browser: Browser | undefined

function failureMessage(error: unknown): string {
  let message = getErrorMessage(error)
  for (const secret of [userA.sessionToken, userB.sessionToken, userA.cookie, userB.cookie]) {
    message = message.replaceAll(secret, '[redacted]')
  }
  return truncate(message, 2000)
}

async function screenshot(page: Page, name: string): Promise<string> {
  const path = resolve(artifactDirectory, name)
  await page.screenshot({ path, fullPage: true, timeout: 10_000 })
  return path
}

async function check(name: string, page: Page | undefined, run: () => Promise<void>) {
  const started = performance.now()
  try {
    await run()
    checks.push({ name, status: 'passed', durationMs: Math.round(performance.now() - started) })
    logger.info(`PASS ${name}`)
  } catch (error) {
    const failure = page
      ? await screenshot(page, `${checks.length + 1}.png`).catch(() => undefined)
      : undefined
    checks.push({
      name,
      status: 'failed',
      durationMs: Math.round(performance.now() - started),
      error: failureMessage(error),
      screenshot: failure,
    })
    throw error
  }
}

async function seedUser(user: Fixture) {
  await sql.begin(async (tx) => {
    const email = `${user.userId}@sign-out-storage.test`
    await tx`insert into "user" (id, name, email, normalized_email, email_verified, created_at, updated_at)
      values (${user.userId}, ${user.name}, ${email}, ${email}, true, now(), now())`
    await tx`insert into user_stats (id, user_id) values (${generateId()}, ${user.userId})`
    await tx`insert into project (id, name, owner_id) values (${user.workspaceId}, ${user.name}, ${user.userId})`
    await tx`insert into workspace (id, project_id, name, owner_id, billed_account_user_id)
      values (${user.workspaceId}, ${user.workspaceId}, ${user.name}, ${user.userId}, ${user.userId})`
    await tx`insert into permissions (id, user_id, entity_type, entity_id, permission_type)
      values (${generateId()}, ${user.userId}, 'workspace', ${user.workspaceId}, 'admin')`
    await tx`insert into session (id, token, user_id, expires_at, created_at, updated_at)
      values (${generateId()}, ${user.sessionToken}, ${user.userId}, now() + interval '1 day', now(), now())`
  })
}

async function api(user: Fixture, path: string, body?: Record<string, unknown>) {
  // boundary-raw-fetch: the E2E calls a separately running local app over real HTTP as its fixture user
  const response = await fetch(new URL(path, baseUrl), {
    method: body ? 'POST' : 'GET',
    headers: {
      cookie: `better-auth.session_token=${user.cookie}`,
      origin: baseUrl.origin,
      'content-type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(120_000),
  })
  assert(response.ok, `${path}: HTTP ${response.status}: ${truncate(await response.text(), 500)}`)
  return response
}

/** Every key and whether any stored value holds A's marker, read in the page's own origin. */
async function readStore(page: Page): Promise<{ keys: string[]; holdsMarker: boolean }> {
  return page.evaluate(
    ({ name, store, marker }) =>
      new Promise<{ keys: string[]; holdsMarker: boolean }>((resolveRead, rejectRead) => {
        const open = indexedDB.open(name)
        open.onupgradeneeded = () => open.result.createObjectStore(store)
        open.onerror = () => rejectRead(open.error)
        open.onsuccess = () => {
          const db = open.result
          const transaction = db.transaction(store, 'readonly')
          const keys = transaction.objectStore(store).getAllKeys()
          const values = transaction.objectStore(store).getAll()
          transaction.oncomplete = () => {
            db.close()
            const text = values.result.map((value) =>
              value instanceof Uint8Array ? new TextDecoder().decode(value) : JSON.stringify(value)
            )
            resolveRead({
              keys: keys.result.map(String).sort(),
              holdsMarker: text.some((value) => value.includes(marker)),
            })
          }
          transaction.onerror = () => {
            db.close()
            rejectRead(transaction.error)
          }
        }
      }),
    { name: IDB_NAME, store: IDB_STORE, marker }
  )
}

/** Synthetic records under the keys the app's code history, terminal and live documents use. */
async function seedConfidentialRecords(page: Page) {
  const records: Record<string, unknown> = {
    'code-undo-redo-store': JSON.stringify({ state: { stacks: { proof: { undo: [marker] } } } }),
    'terminal-console-store': JSON.stringify({
      storageVersion: 1,
      workflowEntries: { proof: [{ output: marker }] },
    }),
    [`sim:file-doc-pending:1:${baseUrl.origin}:${userA.userId}:${userA.workspaceId}:${fileId}`]:
      new TextEncoder().encode(marker),
  }
  await page.evaluate(
    ({ name, store, records }) =>
      new Promise<void>((resolveWrite, rejectWrite) => {
        const open = indexedDB.open(name)
        open.onupgradeneeded = () => open.result.createObjectStore(store)
        open.onerror = () => rejectWrite(open.error)
        open.onsuccess = () => {
          const db = open.result
          const transaction = db.transaction(store, 'readwrite')
          for (const [key, value] of Object.entries(records)) {
            transaction.objectStore(store).put(value, key)
          }
          transaction.oncomplete = () => {
            db.close()
            resolveWrite()
          }
          transaction.onerror = () => {
            db.close()
            rejectWrite(transaction.error)
          }
        }
      }),
    { name: IDB_NAME, store: IDB_STORE, records }
  )
}

const fileContentPath = () => `/api/workspaces/${userA.workspaceId}/files/${fileId}/content`

/** Holds the editor's saves of the file until `release` is called. */
async function holdSaves(page: Page): Promise<() => void> {
  let release = () => {}
  const released = new Promise<void>((resolveRelease) => {
    release = resolveRelease
  })
  await page.route(`**${fileContentPath()}`, async (route) => {
    if (route.request().method() === 'PUT') await released
    await route.continue().catch(() => {})
  })
  return release
}

async function openFile(page: Page) {
  await page.goto(new URL(`/workspace/${userA.workspaceId}/files/${fileId}`, baseUrl).href, {
    waitUntil: 'domcontentloaded',
    timeout: PAGE_LOAD_TIMEOUT_MS,
  })
  await expect(page.locator('[data-code-editor] [data-content] [data-line]').first()).toBeVisible({
    timeout: PAGE_LOAD_TIMEOUT_MS,
  })
}

async function typeAtEnd(page: Page, text: string) {
  await page.locator('[data-code-editor] [data-content] [data-line]').last().click()
  await page.keyboard.press('End')
  await page.keyboard.type(text)
}

async function draftWritten(page: Page): Promise<boolean> {
  const { keys } = await readStore(page)
  return keys.includes(`autosave-draft:${userA.workspaceId}:${fileId}`)
}

try {
  await mkdir(artifactDirectory, { recursive: true })
  browser = await chromium.launch()

  await check('seed two users, each with a workspace and a session', undefined, async () => {
    await seedUser(userA)
    await seedUser(userB)
    const created = toRecord(
      toRecord(
        await (
          await api(userA, `/api/workspaces/${userA.workspaceId}/files`, {
            name: 'sign-out-notes.txt',
            content: 'Synthetic notes for the sign-out proof.',
            contentType: 'text/plain',
          })
        ).json()
      ).file
    )
    assert.equal(typeof created.id, 'string', 'The file was created')
    fileId = String(created.id)
  })

  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await context.addCookies([
    { name: 'better-auth.session_token', value: userA.cookie, url: baseUrl.origin },
  ])
  const firstTab = await context.newPage()
  firstTab.setDefaultTimeout(60_000)
  const secondTab = await context.newPage()
  secondTab.setDefaultTimeout(60_000)
  secondTab.on('dialog', (dialog) => void dialog.accept())

  const releaseFirstTabSave = await holdSaves(firstTab)
  await holdSaves(secondTab)

  await check(
    'the editor keeps an unsaved draft in IndexedDB beside other records',
    firstTab,
    async () => {
      await openFile(firstTab)
      await typeAtEnd(firstTab, firstTabEdit)
      await expect.poll(() => draftWritten(firstTab)).toBe(true)
      await seedConfidentialRecords(firstTab)
      const before = await readStore(firstTab)
      storage.beforeSignOut = before.keys
      assert(before.holdsMarker, "A's records hold the marker before sign-out")
    }
  )

  await check(
    'a second tab has its own unsaved edit when the first signs out',
    secondTab,
    async () => {
      await openFile(secondTab)
      await typeAtEnd(secondTab, secondTabEdit)
      await expect.poll(() => draftWritten(secondTab)).toBe(true)
    }
  )

  await check(
    'signing out saves the held edit, then lands both tabs on /login',
    firstTab,
    async () => {
      await firstTab.bringToFront()
      const heldSave = firstTab.waitForResponse(
        (response) =>
          response.request().method() === 'PUT' &&
          new URL(response.url()).pathname === fileContentPath() &&
          (response.request().postData() ?? '').includes(firstTabEdit.trim())
      )
      await firstTab.getByRole('button', { name: userA.name }).click()
      await firstTab.getByRole('menuitem', { name: 'Sign out' }).click()
      // Sign-out waits for the held save; releasing it shortly after shows the edit still lands.
      await firstTab.waitForTimeout(700)
      releaseFirstTabSave()
      assert.equal(
        (await heldSave).status(),
        200,
        'The server accepted the edit made before sign-out'
      )
      await firstTab.waitForURL((url) => url.pathname === '/login', {
        timeout: PAGE_LOAD_TIMEOUT_MS,
      })
      await secondTab.waitForURL((url) => url.pathname === '/login', {
        timeout: PAGE_LOAD_TIMEOUT_MS,
      })
      const [session] = await sql`select 1 from session where token = ${userA.sessionToken}`
      assert.equal(session, undefined, "A's session is gone")
    }
  )

  await check("no record of A's is left after sign-out", firstTab, async () => {
    const after = await readStore(firstTab)
    storage.afterSignOut = after.keys
    assert.deepEqual(after.keys, [], 'The store is empty')
    assert.equal(after.holdsMarker, false)
  })

  await check('reloading the signed-out pages restores nothing', firstTab, async () => {
    await firstTab.reload({ waitUntil: 'domcontentloaded', timeout: PAGE_LOAD_TIMEOUT_MS })
    await secondTab.reload({ waitUntil: 'domcontentloaded', timeout: PAGE_LOAD_TIMEOUT_MS })
    const after = await readStore(firstTab)
    storage.afterReload = after.keys
    assert.equal(after.holdsMarker, false)
    assert(!after.keys.some((key) => key.startsWith('autosave-draft:')), 'No draft came back')
  })

  await check("user B signs in and finds none of A's records", firstTab, async () => {
    await context.clearCookies()
    await context.addCookies([
      { name: 'better-auth.session_token', value: userB.cookie, url: baseUrl.origin },
    ])
    await firstTab.goto(new URL(`/workspace/${userB.workspaceId}/home`, baseUrl).href, {
      waitUntil: 'domcontentloaded',
      timeout: PAGE_LOAD_TIMEOUT_MS,
    })
    await expect(firstTab.getByRole('button', { name: userB.name })).toBeVisible({
      timeout: PAGE_LOAD_TIMEOUT_MS,
    })
    const after = await readStore(firstTab)
    storage.afterNextUser = after.keys
    assert.equal(after.holdsMarker, false)
    assert(
      !after.keys.some((key) => key.includes(userA.userId) || key.includes(userA.workspaceId)),
      "No key names A's account or workspace"
    )
    await screenshot(firstTab, 'next-user.png')
  })
  await context.close()
} catch (error) {
  logger.error(failureMessage(error))
  process.exitCode = 1
} finally {
  await browser?.close()
  try {
    await check('remove the disposable users', undefined, async () => {
      for (const user of [userA, userB]) {
        await sql`delete from workspace where owner_id = ${user.userId}`
        await sql`delete from project where owner_id = ${user.userId}`
        await sql`delete from "user" where id = ${user.userId}`
      }
    })
  } catch (error) {
    logger.error(failureMessage(error))
    process.exitCode = 1
  } finally {
    await sql.end()
    await writeFile(
      reportPath,
      `${JSON.stringify(
        {
          startedAt,
          finishedAt: new Date().toISOString(),
          status: process.exitCode ? 'failed' : 'passed',
          transport: 'Chromium against a local Next.js app, its realtime server and PostgreSQL',
          checks,
          storage,
        },
        null,
        2
      )}\n`
    )
  }
}
