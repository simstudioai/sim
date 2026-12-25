import type { Browser, Locator, Page, Request } from '@playwright/test'

/**
 * How long a form's script stays behind the rest of the page. The session request, sent when the
 * root layout mounts, ends it sooner if the layout mounts without the form.
 */
const FORM_SCRIPT_HOLD_MS = 3_000
const LAYOUT_UPDATE_MS = 200
const SETTLE_MS = 1_000
const ACCEPT_TIMEOUT_MS = 15_000
const PAGE_TIMEOUT_MS = 60_000

interface EarlyInputForm {
  path: string
  /** Text only this form's own script contains; it picks out the script to delay. */
  marker: string
  fields: Record<string, string>
  /** Appears once the form's own state holds the text, not only the input element. */
  accepted: (page: Page) => Locator
  cookie?: string
}

const enabledButton = (name: string) => (page: Page) =>
  page.getByRole('button', { name, exact: true, disabled: false })

/** Every sign-in page a person types on. Each must keep what they type before its script arrives. */
export const EARLY_INPUT_FORMS: readonly EarlyInputForm[] = [
  {
    path: '/login',
    marker: 'login_page_viewed',
    fields: { '#email': 'early@example.test', '#password': 'Early-input-1' },
    accepted: enabledButton('Sign in'),
  },
  {
    path: '/signup',
    marker: 'signup_page_viewed',
    fields: {
      '#name': 'Early Typist',
      '#email': 'early@example.test',
      '#password': 'Early-input-1',
    },
    accepted: enabledButton('Create account'),
  },
  {
    path: '/sso',
    marker: 'ask your admin to check the SSO setup',
    fields: { '#email': 'early@example.test' },
    accepted: enabledButton('Continue with SSO'),
  },
  {
    path: '/reset-password?token=early-input',
    marker: 'Passwords do not match',
    fields: { '#password': 'Early-input-1', '#confirmPassword': 'Early-input-1' },
    accepted: enabledButton('Reset password'),
  },
  {
    path: '/two-factor',
    marker: 'Enter one of your saved backup codes.',
    /** One digit short, because a complete code submits itself. */
    fields: { '#two-factor-code': '12345' },
    accepted: (page) => page.locator('form').getByText('5', { exact: true }),
    cookie: 'better-auth.two_factor',
  },
  {
    path: '/verify',
    marker: 'Email verification is disabled. Redirecting…',
    fields: { 'input[aria-label="Verification code"]': '123456' },
    accepted: enabledButton('Verify email'),
  },
]

interface EarlyInputResult {
  /** The form's own scripts, held back; none means the marker matched nothing. */
  heldScripts: string[]
  /** Every script the server's HTML lists for the page. */
  pageScripts: string[]
  kept: boolean
  accepted: boolean
}

interface EarlyPage {
  page: Page
  /** Lets the page's scripts through; until then the person has only the server's HTML. */
  releaseScripts: () => void
}

/**
 * Opens a page in its own context with every script held back, and passes each script's text to
 * `beforeDelivery`, which may hold it longer.
 */
async function withEarlyPage<Result>(
  browser: Browser,
  origin: string,
  { path, cookie }: { path: string; cookie?: string },
  run: (early: EarlyPage) => Promise<Result>,
  beforeDelivery?: (page: Page, url: string, body: string) => Promise<void>
): Promise<Result> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  let releaseScripts = () => {}
  const released = new Promise<void>((resolve) => {
    releaseScripts = resolve
  })
  try {
    if (cookie) await context.addCookies([{ name: cookie, value: 'pending', url: origin }])
    page.setDefaultTimeout(PAGE_TIMEOUT_MS)
    await page.route('**/_next/static/chunks/**', async (route) => {
      if (route.request().resourceType() !== 'script') return route.continue()
      await released
      const response = await route.fetch()
      const body = await response.text()
      await beforeDelivery?.(page, route.request().url(), body)
      await route.fulfill({ response, body })
    })
    await page.goto(new URL(path, origin).href, { waitUntil: 'commit', timeout: PAGE_TIMEOUT_MS })
    return await run({ page, releaseScripts })
  } finally {
    /** A script still in the handler would otherwise reject, unhandled, once the context closes. */
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    releaseScripts()
    await context.close()
  }
}

/**
 * Fills a form while none of the page's scripts have run, delivers its own script last, and reports
 * whether the text survived and the form knows about it.
 */
export async function fillBeforeFormScript(
  browser: Browser,
  origin: string,
  form: EarlyInputForm
): Promise<EarlyInputResult> {
  const heldScripts: string[] = []
  let sessionAnswered = () => {}
  const session = new Promise<void>((resolve) => {
    sessionAnswered = resolve
  })
  return withEarlyPage(
    browser,
    origin,
    form,
    async ({ page, releaseScripts }) => {
      page.on('requestfinished', (request: Request) => {
        if (new URL(request.url()).pathname === '/api/auth/get-session') sessionAnswered()
      })
      for (const [selector, value] of Object.entries(form.fields)) {
        await page.locator(selector).fill(value)
      }
      await page.waitForFunction(() => document.readyState !== 'loading')
      const pageScripts = await page.evaluate(() =>
        [...document.querySelectorAll('script')].flatMap((script) => (script.src ? script.src : []))
      )
      releaseScripts()
      await page.waitForLoadState('load', { timeout: PAGE_TIMEOUT_MS })
      /** A form that was going to be replaced has been by now. */
      await page.waitForTimeout(SETTLE_MS)
      const accepted = await form
        .accepted(page)
        .waitFor({ timeout: ACCEPT_TIMEOUT_MS })
        .then(
          () => true,
          () => false
        )
      const values = await Promise.all(
        Object.keys(form.fields).map((selector) => page.locator(selector).inputValue())
      )
      return {
        heldScripts,
        pageScripts,
        kept: Object.values(form.fields).every((value, index) => values[index] === value),
        accepted,
      }
    },
    async (page, url, body) => {
      if (!body.includes(form.marker)) return
      heldScripts.push(url)
      await Promise.race([session, page.waitForTimeout(FORM_SCRIPT_HOLD_MS)])
      await page.waitForTimeout(LAYOUT_UPDATE_MS)
    }
  )
}

/**
 * Presses Enter in the SSO email field before any script has run, and returns where that took the
 * page: the address it was opened at, unless the browser submitted the form itself.
 */
export function enterBeforeScripts(browser: Browser, origin: string, path: string) {
  return withEarlyPage(browser, origin, { path }, async ({ page }) => {
    const email = page.locator('#email')
    await email.fill('early@example.test')
    await email.press('Enter')
    await page.waitForTimeout(SETTLE_MS)
    const { pathname, search } = new URL(page.url())
    return `${pathname}${search}`
  })
}

/** Ticks "Don't ask again" before any script has run and returns what the form then sends. */
export function trustDeviceBeforeScripts(browser: Browser, origin: string): Promise<unknown> {
  const twoFactor = { path: '/two-factor', cookie: 'better-auth.two_factor' }
  return withEarlyPage(browser, origin, twoFactor, async ({ page, releaseScripts }) => {
    await page.getByRole('checkbox').check()
    releaseScripts()
    await page.waitForLoadState('load', { timeout: PAGE_TIMEOUT_MS })
    const verify = page.waitForRequest((request) => request.url().includes('/verify-totp'))
    await page.locator('#two-factor-code').fill('123456')
    return (await verify).postDataJSON().trustDevice
  })
}
