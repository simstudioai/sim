import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import {
  type Browser,
  chromium,
  expect as browserExpect,
  type Page,
  type Response,
} from '@playwright/test'
import { assertDisposableTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { toRecord } from '@sim/utils/object'
import { generateRandomHex } from '@sim/utils/random'
import { truncate } from '@sim/utils/string'
import postgres from 'postgres'
import {
  EARLY_INPUT_FORMS,
  enterBeforeScripts,
  fillBeforeFormScript,
  trustDeviceBeforeScripts,
} from '@/scripts/early-form-input'

/**
 * The sign-in lockout as a person meets it: a real Chromium page on `/login` against a local app
 * (`next start`), its Redis and a disposable database. An account signed up over HTTP is sent wrong
 * passwords through the form until the server refuses the address; the refusal must be a 429 with
 * `TOO_MANY_FAILED_SIGN_INS` and a Retry-After, and the form's alert must show the server's message
 * word for word. The report carries that response (status, Retry-After, JSON body) and the
 * artifacts folder a screenshot of the locked form; neither holds the address or a password.
 *
 * First, every page a person types on while signing in or up is filled before its script arrives,
 * and must keep the text (`early-form-input.ts`).
 *
 *   SIGN_IN_LOCKOUT_E2E_BASE_URL=http://127.0.0.1:3030 \
 *   SIGN_IN_LOCKOUT_E2E_DATABASE_URL=postgres://…/sim_test \
 *   SIGN_IN_LOCKOUT_E2E_REPORT_PATH=/tmp/sign-in-lockout-ui-report.json \
 *   bun run test:sign-in-lockout:e2e
 */
const logger = createLogger('SignInLockoutE2E')
const startedAt = new Date().toISOString()
const expect = browserExpect.configure({ timeout: 60_000 })
const PAGE_LOAD_TIMEOUT_MS = 180_000
const LOCKOUT_CODE = 'TOO_MANY_FAILED_SIGN_INS'
/** Comfortably past the lockout's six failures, so a lock that never comes fails rather than hangs. */
const MAX_ATTEMPTS = 10
/**
 * Better Auth's own limiter, on under `next start`, allows three `/sign-in*` requests per client
 * within 10 seconds of the last allowed one. Pausing past that window after every third attempt
 * keeps its generic 429 out of the way, so the refusal seen is the lockout's.
 */
const BETTER_AUTH_SIGN_IN_BURST = 3
const BETTER_AUTH_WINDOW_PAUSE_MS = 11_000

function requiredEnvironment(name: string): string {
  const value = process.env[name]
  assert(value, `${name} must be explicitly provided`)
  return value
}

function loopbackOrigin(name: string): URL {
  const url = new URL(requiredEnvironment(name))
  assert(new Set(['localhost', '127.0.0.1', '[::1]']).has(url.hostname), `${name}: use loopback`)
  assert.equal(url.protocol, 'http:', `${name}: use local HTTP`)
  assert.equal(url.pathname, '/', `${name}: use an origin without a path`)
  assert(!url.username && !url.password, `${name}: no credentials in the URL`)
  return url
}

const baseUrl = loopbackOrigin('SIGN_IN_LOCKOUT_E2E_BASE_URL')
const databaseUrl = assertDisposableTestDatabaseUrl(
  requiredEnvironment('SIGN_IN_LOCKOUT_E2E_DATABASE_URL')
)
const reportPath = requiredEnvironment('SIGN_IN_LOCKOUT_E2E_REPORT_PATH')
const artifactDirectory = `${reportPath}.artifacts`

const sql = postgres(databaseUrl.toString(), { max: 1 })
const email = `lockout-${generateId()}@example.test`
const password = generateRandomHex(32)
const wrongPassword = generateRandomHex(32)
const checks: {
  name: string
  status: 'passed' | 'failed'
  durationMs: number
  error?: string
  screenshot?: string
}[] = []
const attempts: { attempt: number; status: number; code: unknown }[] = []
let lockout:
  { attempt: number; retryAfter: string | null; body: Record<string, unknown> } | undefined
let renderedMessage: string | undefined
let browser: Browser | undefined

function failureMessage(error: unknown): string {
  let message = getErrorMessage(error)
  for (const secret of [email, password, wrongPassword]) {
    message = message.replaceAll(secret, '[redacted]')
  }
  return truncate(message, 2000)
}

/** Screenshots the page with the email field masked, so the artifact never shows the address. */
async function screenshot(page: Page, name: string): Promise<string> {
  const path = resolve(artifactDirectory, name)
  await page.screenshot({ path, fullPage: true, mask: [page.locator('#email')], timeout: 10_000 })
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

async function signUp() {
  // boundary-raw-fetch: the E2E signs up through a separately running local app over real HTTP
  const response = await fetch(new URL('/api/auth/sign-up/email', baseUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: baseUrl.origin },
    body: JSON.stringify({ name: 'Lockout fixture', email, password }),
    redirect: 'error',
    signal: AbortSignal.timeout(60_000),
  })
  assert.equal(response.status, 200, `Sign-up failed: ${truncate(await response.text(), 500)}`)
}

function signInButton(page: Page) {
  return page.getByRole('button', { name: 'Sign in', exact: true })
}

const isSignIn = (response: Response) =>
  response.request().method() === 'POST' &&
  new URL(response.url()).pathname === '/api/auth/sign-in/email'

/** Fills the form with the wrong password; the button enables once React holds both values. */
async function fillForm(page: Page) {
  await page.locator('#email').fill(email)
  await page.locator('#password').fill(wrongPassword)
  await expect(signInButton(page)).toBeEnabled({ timeout: PAGE_LOAD_TIMEOUT_MS })
}

async function submit(page: Page): Promise<{ response: Response; body: Record<string, unknown> }> {
  const pending = page.waitForResponse(isSignIn)
  await signInButton(page).click()
  const response = await pending
  return { response, body: toRecord(await response.json()) }
}

/** Records every failure and fails the suite, but lets the lockout checks run either way. */
async function checkEarlyInput(browser: Browser) {
  const origin = baseUrl.origin
  const scripts = new Map<string, { held: string[]; listed: string[] }>()
  const results = await Promise.allSettled([
    ...EARLY_INPUT_FORMS.map((form) =>
      check(`${form.path} keeps what was typed before its script arrives`, undefined, async () => {
        const result = await fillBeforeFormScript(browser, origin, form)
        scripts.set(form.path, { held: result.heldScripts, listed: result.pageScripts })
        assert(result.heldScripts.length > 0, 'No script holds the marker, so nothing was delayed')
        assert(result.kept, 'The page lost the typed text')
        assert(result.accepted, 'The fields show the text but the form does not have it')
      })
    ),
    ...['/sso?callbackUrl=%2Fhome', '/sso?email=early%40example.test&callbackUrl=%2Fhome'].map(
      (path) =>
        check(`Enter on ${path} before scripts run stays on the page`, undefined, async () => {
          assert.equal(await enterBeforeScripts(browser, origin, path), path)
        })
    ),
    check('a device trusted before scripts run is sent as trusted', undefined, async () => {
      assert.equal(await trustDeviceBeforeScripts(browser, origin), true)
    }),
  ])
  results.push(
    ...(await Promise.allSettled([
      check('each form is held back by a script no other page loads', undefined, async () => {
        for (const [path, { held }] of scripts) {
          for (const [other, { listed }] of scripts) {
            if (other === path) continue
            const shared = held.filter((url) => listed.includes(url))
            assert.deepEqual(shared, [], `${path} was held back by a script ${other} also loads`)
          }
        }
      }),
    ]))
  )
  for (const result of results) {
    if (result.status === 'fulfilled') continue
    logger.error(failureMessage(result.reason))
    process.exitCode = 1
  }
}

try {
  await mkdir(artifactDirectory, { recursive: true })
  browser = await chromium.launch()
  await check('sign up a password account', undefined, async () => {
    await signUp()
    /** The app runs with email verification on for `/verify`; the lockout is about a usable account. */
    await sql`update "user" set email_verified = true where email = ${email}`
  })

  await checkEarlyInput(browser)

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  page.setDefaultTimeout(60_000)

  await check('a form filled before the page finishes loading can be submitted', page, async () => {
    let releaseScripts = () => {}
    const scriptsHeld = new Promise<void>((resolve) => {
      releaseScripts = resolve
    })
    await page.route('**/_next/static/chunks/**', async (route) => {
      if (route.request().resourceType() === 'script') await scriptsHeld
      await route.continue()
    })
    try {
      await page.goto(new URL('/login', baseUrl).href, {
        waitUntil: 'commit',
        timeout: PAGE_LOAD_TIMEOUT_MS,
      })
      await page.locator('#email').fill(email)
      await page.locator('#password').fill(wrongPassword)
      releaseScripts()
      await expect(signInButton(page)).toBeEnabled({ timeout: PAGE_LOAD_TIMEOUT_MS })
    } finally {
      releaseScripts()
      await page.unrouteAll({ behavior: 'ignoreErrors' })
    }
  })

  await check('wrong passwords lock the address with the lockout response', page, async () => {
    await page.goto(new URL('/login', baseUrl).href, {
      waitUntil: 'domcontentloaded',
      timeout: PAGE_LOAD_TIMEOUT_MS,
    })
    await fillForm(page)
    for (let attempt = 1; attempt <= MAX_ATTEMPTS && !lockout; attempt++) {
      if (attempt > 1 && (attempt - 1) % BETTER_AUTH_SIGN_IN_BURST === 0) {
        await page.waitForTimeout(BETTER_AUTH_WINDOW_PAUSE_MS)
      }
      const { response, body } = await submit(page)
      attempts.push({ attempt, status: response.status(), code: body.code })
      if (response.status() === 429) {
        lockout = {
          attempt,
          retryAfter: response.headers()['retry-after'] ?? null,
          body,
        }
      } else {
        assert.equal(response.status(), 401, `Attempt ${attempt} before the lockout`)
        assert.equal(
          body.code,
          'INVALID_EMAIL_OR_PASSWORD',
          `Attempt ${attempt} before the lockout`
        )
      }
    }
    assert(lockout, `No lockout within ${MAX_ATTEMPTS} wrong passwords`)
    assert.equal(lockout.body.code, LOCKOUT_CODE, 'The 429 is the lockout, not a generic limit')
    assert.equal(typeof lockout.body.message, 'string', 'The lockout carries a message')
    assert.match(lockout.retryAfter ?? '', /^[1-9]\d*$/, 'Retry-After is a positive integer')
  })

  await check('the form shows the lockout message as an alert', page, async () => {
    assert(lockout, 'The lockout response must be captured first')
    const alert = page.locator('form [role="alert"]')
    await expect(alert).toHaveCount(1)
    await expect(alert).toHaveText(String(lockout.body.message))
    renderedMessage = (await alert.innerText()).trim()
    await screenshot(page, 'lockout.png')
  })
  await context.close()
} catch (error) {
  logger.error(failureMessage(error))
  process.exitCode = 1
} finally {
  await browser?.close()
  try {
    await check('remove the disposable account', undefined, async () => {
      await sql`delete from "user" where email = ${email}`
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
          transport: 'Chromium against a local Next.js app, Redis and PostgreSQL',
          checks,
          attempts,
          lockout,
          renderedMessage,
        },
        null,
        2
      )}\n`
    )
  }
}
