import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { getErrorMessage } from '@sim/utils/errors'
import { inPage, panelAction, userInput } from './browser-page'
import {
  attachBrowserPanel,
  type DesktopBridge,
  expect,
  type FixtureServer,
  focusFirstWindow,
  hideBrowserPanel,
  test,
  ToolAuthorizer,
} from './harness'
import { serveSignedIn } from './session-fixture'

const SCOPE = 'password-fixture'
/** A chat whose agent has not run a browser tool yet. */
const FRESH_SCOPE = 'password-fixture-fresh'
const PICKER_PAGE = 'credential-picker.html'
const LOGIN = `<!doctype html><html><head><title>Account sign in</title><style>
body { font: 16px system-ui; color: #222; background: #fafafa; padding: 60px }
form { width: 340px; margin: auto } input { display: block; box-sizing: border-box; width: 100%; height: 42px; margin: 8px 0 24px; padding: 8px; border: 1px solid #aaa; border-radius: 6px } button { padding: 10px 16px } h1 { font-size: 24px }
</style></head><body><form onsubmit="event.preventDefault();document.body.dataset.submitted='yes'"><h1>Sign in to your account</h1><label>Email<input id="user" autocomplete="username"></label><label>Password<input id="pass" type="password" autocomplete="current-password"></label><button>Sign in</button></form></body></html>`

/** A sign-in that repeats what is typed as its password in the page's own text. */
const ECHO_LOGIN = LOGIN.replace(
  '</form>',
  '</form><p id="echo"></p><script>document.getElementById("pass").addEventListener("input",(event)=>{document.getElementById("echo").textContent="Your password is "+event.target.value})</script>'
)

/** A sign-in that posts with fetch and replaces the form, leaving the page where it is. */
const FETCH_LOGIN = `<!doctype html><html><head><title>Account sign in</title></head><body><div id="app"><label>Email<input id="user" autocomplete="username"></label><label>Password<input id="pass" type="password"></label><button id="go" type="button">Sign in</button></div><script>document.getElementById('go').onclick=()=>{document.getElementById('app').innerHTML='<h1>Welcome</h1>'}</script></body></html>`

/** A Show password button that swaps the field for a new text input carrying its value. */
const SWAP_LOGIN = `<!doctype html><html><head><title>Account sign in</title></head><body><form method="post" onsubmit="event.preventDefault()"><label>Email<input id="user" name="email" autocomplete="username"></label><label>Password<input id="pass" name="password" type="password"></label><button id="show" type="button">Show password</button><button>Sign in</button></form><script>document.getElementById('show').onclick=()=>{const old=document.getElementById('pass');const next=document.createElement('input');next.type='text';next.id='pass';next.name='password';next.value=old.value;old.replaceWith(next)}</script></body></html>`
/** A form that declares it submits as GET, which would put the named password in the address. */
const GET_LOGIN = `<!doctype html><html><head><title>Account sign in</title></head><body><form method="get"><label>Email<input id="user" name="email" autocomplete="username"></label><label>Password<input id="pass" name="password" type="password"></label><button id="go">Sign in</button></form></body></html>`
/** A POST form whose sign-in button overrides the method to GET. */
const FORMMETHOD_LOGIN = GET_LOGIN.replace('<form method="get">', '<form method="post">').replace(
  '<button id="go">',
  '<button id="go" formmethod="get">'
)
/** A form with no method and no script, which a browser submits as GET. */
const PLAIN_LOGIN = GET_LOGIN.replace('<form method="get">', '<form>')

/** The sign-in page `/login?<flag>` serves; a plain `/login` serves {@link LOGIN}. */
const LOGIN_VARIANTS: Record<string, string> = {
  fetch: FETCH_LOGIN,
  echo: ECHO_LOGIN,
  swap: SWAP_LOGIN,
  get: GET_LOGIN,
  plain: PLAIN_LOGIN,
  formmethod: FORMMETHOD_LOGIN,
}

test.describe('saved password autofill', () => {
  let fixture: FixtureServer
  let app: ElectronApplication
  let host: Page
  let userData: string
  const authorizer = new ToolAuthorizer('fixture')

  test.beforeAll(async () => {
    fixture = await serveSignedIn({
      page: '<!doctype html><title>Sim fixture</title><h1>Password fixture</h1><button id="outside">Outside the browser</button>',
      handle: async (request, response, url) => {
        if (await authorizer.handle(request, response, url)) return true
        if (url.pathname === '/elsewhere') {
          response
            .writeHead(200, { 'Content-Type': 'text/html' })
            .end('<!doctype html><title>Elsewhere</title><h1>Elsewhere</h1>')
          return true
        }
        if (url.pathname !== '/login') return false
        response
          .writeHead(200, { 'Content-Type': 'text/html' })
          .end(
            Object.entries(LOGIN_VARIANTS).find(([flag]) => url.searchParams.has(flag))?.[1] ??
              LOGIN
          )
        return true
      },
    })
  })

  test.afterAll(async () => {
    await fixture.close()
  })

  test.beforeEach(async ({ desktop }) => {
    ;({ app, userData } = await desktop.launch({ origin: fixture.origin }))
    host = await app.firstWindow()
    await expect(host.getByRole('heading')).toHaveText('Password fixture')
    await focusFirstWindow(app)
    await attachBrowserPanel(host, SCOPE, 130)
    await seed(3)
    await navigate(`${fixture.site}/login`)
  })

  async function seed(count: number, prefix = 'account', secret = 'fixture-secret-') {
    const ciphertext = await app.evaluate(
      ({ safeStorage }, { site, count, prefix, secret }) => {
        const records = Array.from({ length: count }, (_, index) => ({
          id: `account-${index}`,
          origin: site,
          username: `${prefix}${index + 1}@example.test`,
          password: `${secret}${index}`,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          source: 'manual',
        }))
        return safeStorage.encryptString(JSON.stringify(records)).toString('base64')
      },
      { site: fixture.site, count, prefix, secret }
    )
    writeFileSync(
      join(userData, 'browser-credentials.json'),
      JSON.stringify({ version: 1, ciphertext }),
      { mode: 0o600 }
    )
  }

  async function navigate(url: string) {
    await authorizer.execute(host, SCOPE, 'browser_open_url', { url })
  }

  async function pageScript<T>(script: string): Promise<T> {
    return app.evaluate(
      async ({ webContents }, { site, script }) => {
        const page = webContents
          .getAllWebContents()
          .find((contents) => contents.getURL().startsWith(`${site}/login`))
        if (!page) throw new Error('Missing fixture page')
        return page.executeJavaScript(script)
      },
      { site: fixture.site, script }
    )
  }

  /** Clicks a login field with native input, as a user would. */
  async function clickField(id = 'user') {
    await app.evaluate(
      async ({ webContents }, { site, id }) => {
        const page = webContents
          .getAllWebContents()
          .find((contents) => contents.getURL().startsWith(`${site}/login`))
        if (!page) throw new Error('Missing fixture page')
        const point = await page.executeJavaScript(
          `(() => {const r=document.getElementById(${JSON.stringify(id)}).getBoundingClientRect();return {x:Math.round(r.x+12),y:Math.round(r.y+12)}})()`
        )
        page.focus()
        page.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point })
        page.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point })
      },
      { site: fixture.site, id }
    )
  }

  /** Sends a key to the login page with native input. */
  async function loginKey(keyCode: string) {
    await app.evaluate(
      ({ webContents }, { site, keyCode }) => {
        const page = webContents
          .getAllWebContents()
          .find((contents) => contents.getURL().startsWith(`${site}/login`))
        if (!page) throw new Error('Missing fixture page')
        page.sendInputEvent({ type: 'keyDown', keyCode })
        page.sendInputEvent({ type: 'keyUp', keyCode })
      },
      { site: fixture.site, keyCode }
    )
  }

  const pickerPage = () => app.windows().find((page) => page.url().includes(PICKER_PAGE))
  /** The account rows, without the Manage passwords footer. */
  const accounts = (menu: Page) => menu.getByRole('option')
  /** The fill list's or prompt's own surface. */
  const surface = (menu: Page) => menu.locator('#root > div')
  const pickerOpen = () => pickerPage() !== undefined

  async function picker(): Promise<Page> {
    await expect.poll(pickerOpen).toBe(true)
    const page = pickerPage()
    if (!page) throw new Error('The picker closed before it could be read')
    await expect(surface(page)).toBeVisible()
    return page
  }

  const pickerFocused = () =>
    app.evaluate(
      ({ BrowserWindow }, pickerUrl) =>
        BrowserWindow.getFocusedWindow()?.webContents.getURL().includes(pickerUrl),
      PICKER_PAGE
    )

  /** Chooses an account; the picker closes under the click, the only error tolerated. */
  async function choose(menu: Page, item: Locator) {
    const closed = menu.waitForEvent('close')
    await item.click().catch((error: unknown) => {
      if (!getErrorMessage(error).includes('Target page, context or browser has been closed')) {
        throw error
      }
    })
    await closed
  }

  /** Whether the picker sits flush with the username field, below it or above it. */
  const placement = () =>
    app.evaluate(async ({ BrowserWindow, WebContentsView }, pickerUrl) => {
      const picker = BrowserWindow.getAllWindows().find((window) =>
        window.webContents.getURL().includes(pickerUrl)
      )
      const parent = picker?.getParentWindow()
      const view = parent?.contentView.children.find(
        (child): child is InstanceType<typeof WebContentsView> =>
          child instanceof WebContentsView && child.webContents.getURL().includes('/login')
      )
      if (!picker || !parent || !view) return null
      const field = await view.webContents.executeJavaScript(
        '(() => { const r=document.getElementById("user").getBoundingClientRect(); return {x:r.x,y:r.y,height:r.height} })()'
      )
      const bounds = picker.getBounds()
      const zoom = view.webContents.getZoomFactor()
      const fieldX = parent.getContentBounds().x + view.getBounds().x + field.x * zoom
      const fieldY = parent.getContentBounds().y + view.getBounds().y + field.y * zoom
      const fieldHeight = field.height * zoom
      return {
        alignedX: Math.abs(bounds.x - fieldX) <= 1,
        adjacentY:
          Math.min(
            Math.abs(bounds.y - fieldY - fieldHeight - 4),
            Math.abs(bounds.y + bounds.height + 4 - fieldY)
          ) <= 1,
      }
    }, PICKER_PAGE)

  test('uses shared emcn styling, fills a selected account, and never submits', async () => {
    await clickField()
    const menu = await picker()
    await expect(accounts(menu)).toHaveCount(3)
    const denied = await menu.evaluate(async () => {
      const api = (
        window as Window & { simCredentialPicker?: { select(id: string): Promise<string> } }
      ).simCredentialPicker
      return api?.select('account-0')
    })
    expect(denied).toBe('failed')
    expect(await pageScript('document.getElementById("pass").value')).toBe('')
    await expect.poll(placement).toEqual({ alignedX: true, adjacentY: true })
    await menu.evaluate(async () => {
      await document.fonts.ready
      await new Promise(requestAnimationFrame)
      await Promise.all(document.getAnimations().map((animation) => animation.finished))
    })
    const geometry = await surface(menu).evaluate((element) => ({
      x: element.getBoundingClientRect().x,
      fillsWindow: Math.abs(element.getBoundingClientRect().width - innerWidth) < 1,
      overflow: element.scrollHeight > element.clientHeight,
      font: getComputedStyle(element).fontFamily,
      weight: getComputedStyle(element).fontWeight,
    }))
    expect(geometry).toMatchObject({ x: 0, fillsWindow: true, overflow: false, weight: '400' })
    expect(geometry.font).toContain('Season Sans')
    // As wide as the field on screen, within the bounds a readable list needs.
    const fieldWidth = await app.evaluate(async ({ webContents }, site) => {
      const page = webContents
        .getAllWebContents()
        .find((contents) => contents.getURL().startsWith(`${site}/login`))
      if (!page) throw new Error('Missing fixture page')
      const width: number = await page.executeJavaScript(
        'document.getElementById("user").getBoundingClientRect().width'
      )
      return width * page.getZoomFactor()
    }, fixture.site)
    expect(await menu.evaluate(() => innerWidth)).toBe(
      Math.round(Math.min(380, Math.max(260, fieldWidth)))
    )
    await choose(menu, accounts(menu).filter({ hasText: 'account2@example.test' }))
    await expect
      .poll(() =>
        pageScript(
          '({user:document.getElementById("user").value,pass:document.getElementById("pass").value,submitted:document.body.dataset.submitted ?? null})'
        )
      )
      .toEqual({ user: 'account2@example.test', pass: 'fixture-secret-1', submitted: null })
  })

  test('takes Arrow and Enter from the field without ever moving focus out of the page', async () => {
    await seed(15)
    await clickField()
    const menu = await picker()
    await expect(accounts(menu)).toHaveCount(15)
    await loginKey('Down')
    await expect(accounts(menu).first()).toHaveAttribute('aria-selected', 'true')
    await loginKey('Up')
    await expect(accounts(menu).last()).toHaveAttribute('aria-selected', 'true')
    expect(await pickerFocused()).toBe(false)
    await loginKey('Enter')
    await expect
      .poll(() => pageScript('document.getElementById("user").value'))
      .toBe('account9@example.test')
    await expect.poll(pickerOpen).toBe(false)
    // The Enter that filled never reached the form.
    expect(await pageScript('document.body.dataset.submitted ?? null')).toBeNull()
    await clickField()
    await picker()
    await loginKey('Escape')
    await expect.poll(pickerOpen).toBe(false)
  })

  for (const count of [1, 3]) {
    test(`keeps full account tooltips inside a ${count}-account picker`, async () => {
      const prefix = 'person.with.a.long.name.and.department.for.signin'
      await seed(count, prefix)
      await clickField()
      const menu = await picker()
      await accounts(menu).first().hover()
      const tooltip = menu.locator('body > [data-native-surface-overlay][aria-hidden="true"]')
      await expect(tooltip).toBeVisible()
      await expect(tooltip).toHaveText(`${prefix}1@example.test`)
      await expect
        .poll(() =>
          tooltip.evaluate((element) => {
            const rect = element.getBoundingClientRect()
            return (
              rect.left >= 0 &&
              rect.top >= 0 &&
              rect.right <= innerWidth &&
              rect.bottom <= innerHeight
            )
          })
        )
        .toBe(true)
      await app.evaluate(({ BrowserWindow }, pickerUrl) => {
        BrowserWindow.getAllWindows()
          .find((window) => window.webContents.getURL().includes(pickerUrl))
          ?.setContentSize(800, 600)
      }, PICKER_PAGE)
      await accounts(menu)
        .first()
        .hover({ position: { x: 100, y: 12 } })
      await expect
        .poll(() =>
          tooltip.evaluate((element) => {
            const rect = element.getBoundingClientRect()
            return (
              rect.left >= 0 &&
              rect.top >= 0 &&
              rect.right <= innerWidth &&
              rect.bottom <= innerHeight
            )
          })
        )
        .toBe(true)
    })
  }

  test('dismisses an inactive picker on outside input and hides it when its page disappears', async () => {
    await clickField()
    await picker()
    await host.getByRole('button', { name: 'Outside the browser' }).click()
    await expect.poll(pickerOpen).toBe(false)
    await expect(host.getByRole('button', { name: 'Outside the browser' })).toBeFocused()
    await clickField()
    await picker()
    await hideBrowserPanel(host, SCOPE)
    await expect.poll(pickerOpen).toBe(false)
    expect(await pageScript('document.getElementById("pass").value')).toBe('')
  })

  test('keeps keyboard focus on the login through dismissal and selection', async () => {
    await clickField()
    await picker()
    await loginKey('Down')
    await loginKey('Escape')
    await expect.poll(pickerOpen).toBe(false)
    await expect
      .poll(() =>
        app.evaluate(({ BrowserWindow, webContents }) => ({
          window: BrowserWindow.getFocusedWindow()?.webContents.getURL(),
          page: webContents.getFocusedWebContents()?.getURL(),
        }))
      )
      .toEqual({ window: host.url(), page: `${fixture.site}/login` })
    await app.evaluate(({ webContents }) => {
      const page = webContents.getFocusedWebContents()
      if (!page) throw new Error('No focused page')
      page.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' })
      page.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' })
    })
    await expect.poll(() => pageScript('document.activeElement.id')).toBe('pass')
    const menu = await picker()
    await choose(menu, accounts(menu).first())
    await expect
      .poll(() => app.evaluate(({ webContents }) => webContents.getFocusedWebContents()?.getURL()))
      .toBe(`${fixture.site}/login`)
  })

  test('rejects replaced fields and excludes account creation', async () => {
    await clickField()
    await picker()
    await pageScript(
      'document.querySelector("form").innerHTML = \'<input id="user" autocomplete="username"><input id="pass" type="password" autocomplete="new-password">\''
    )
    await expect.poll(pickerOpen).toBe(false)
    await clickField('pass')
    // The click must have landed, or the checks below would pass without exercising anything.
    await expect.poll(() => pageScript('document.activeElement.id')).toBe('pass')
    expect(await pageScript('document.getElementById("pass").value')).toBe('')
    expect(pickerOpen()).toBe(false)
  })

  test('offers a focused manual chooser with one account', async () => {
    await seed(1)
    await host.evaluate(async (scope) => {
      const api = (globalThis as DesktopBridge).simDesktop
      await api.browserAgent.capturePanelSnapshot(scope)
      if (!(await api.browserAgent.setPanelOccluded(true, scope))) {
        throw new Error('Could not open the toolbar overlay')
      }
    }, SCOPE)
    await host.evaluate((scope) => {
      const outside = document.getElementById('outside')
      if (!outside) throw new Error('Missing outside button')
      outside.onclick = async () => {
        const api = (globalThis as DesktopBridge).simDesktop
        await api.browserAgent.setPanelOccluded(false, scope)
        await api.browserCredentials.showChooser({ x: 20, y: 80 }, scope)
      }
    }, SCOPE)
    await host.getByRole('button', { name: 'Outside the browser' }).click()
    const menu = await picker()
    await expect(accounts(menu)).toHaveCount(1)
    await expect.poll(pickerFocused).toBe(true)
    await choose(menu, accounts(menu).first())
    await expect
      .poll(() => pageScript('document.getElementById("pass").value'))
      .toBe('fixture-secret-0')
  })

  test('shows a fill failure when the page rejects the value', async () => {
    await pageScript(
      'document.getElementById("pass").addEventListener("input", (event) => { event.target.value = "" })'
    )
    await clickField()
    const menu = await picker()
    // A failed fill keeps the picker open to show why.
    await accounts(menu).first().click()
    await expect(menu.getByRole('alert')).toHaveText(
      'Could not fill this form. Try another account.'
    )
    // One rejected account leaves the others available.
    await expect(accounts(menu).nth(1)).toBeEnabled()
    expect(await pageScript('document.getElementById("pass").value')).toBe('')
  })

  test('closes on navigation and never fills the destination', async () => {
    await clickField()
    await picker()
    await navigate(`${fixture.site}/login?next=1`)
    await expect.poll(pickerOpen).toBe(false)
    expect(await pageScript('document.getElementById("pass").value')).toBe('')
  })

  test('fills the focused form in an open shadow root with composed events', async () => {
    await pageScript(`document.body.innerHTML = '<div id="shadow"></div>';
      const root = document.getElementById('shadow').attachShadow({mode:'open'});
      root.innerHTML = '<form><input id="user" autocomplete="username"><input id="pass" type="password"></form>';
      document.addEventListener('input', () => document.body.dataset.input = 'yes')`)
    await app.evaluate(async ({ webContents }, site) => {
      const page = webContents
        .getAllWebContents()
        .find((contents) => contents.getURL().startsWith(`${site}/login`))
      if (!page) throw new Error('Missing fixture page')
      const point = await page.executeJavaScript(
        '(() => {const r=document.getElementById("shadow").shadowRoot.getElementById("pass").getBoundingClientRect();return {x:Math.round(r.x+4),y:Math.round(r.y+4)}})()'
      )
      page.focus()
      page.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point })
      page.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point })
    }, fixture.site)
    const menu = await picker()
    await choose(menu, accounts(menu).first())
    await expect
      .poll(() =>
        pageScript('document.getElementById("shadow").shadowRoot.getElementById("pass").value')
      )
      .toBe('fixture-secret-0')
    expect(await pageScript('document.body.dataset.input')).toBe('yes')
  })

  /** Types into a login field with the page's own trusted input, as a person would. */
  async function typeInto(id: string, text: string) {
    await clickField(id)
    await expect.poll(() => pageScript('document.activeElement.id')).toBe(id)
    await app.evaluate(
      ({ webContents }, { site, text }) => {
        const page = webContents
          .getAllWebContents()
          .find((contents) => contents.getURL().startsWith(`${site}/login`))
        if (!page) throw new Error('Missing fixture page')
        page.insertText(text)
      },
      { site: fixture.site, text }
    )
  }

  test('offers to save a login a fetch sign-in submitted, then fills it next time', async () => {
    await navigate(`${fixture.site}/login?fetch=1`)
    await typeInto('user', 'new.person@example.test')
    await typeInto('pass', 'typed-secret')
    await clickField('go')
    // The account list closes with the form; the save prompt follows once the page settles.
    await expect.poll(pickerOpen).toBe(false)

    const prompt = await picker()
    await expect(prompt.getByRole('dialog', { name: 'Save password?' })).toContainText(
      new URL(fixture.site).host
    )
    await expect(prompt.getByRole('dialog')).toContainText('new.person@example.test')
    await choose(prompt, prompt.getByRole('button', { name: 'Save', exact: true }))

    await navigate(`${fixture.site}/login`)
    await clickField()
    const menu = await picker()
    await choose(menu, accounts(menu).filter({ hasText: 'new.person@example.test' }))
    await expect
      .poll(() => pageScript('document.getElementById("pass").value'))
      .toBe('typed-secret')
  })

  test('lets the agent sign in only after the user allows it, without returning the login', async () => {
    const snapshot = (await authorizer.execute(host, SCOPE, 'browser_snapshot', {})) as {
      outline?: string
    }
    const ref = /"Email"[^\n]*?\[ref=(\d+)\]/.exec(String(snapshot.outline))?.[1]
    expect(ref, 'snapshot lists the Email field').toBeTruthy()
    const signIn = authorizer.execute(host, SCOPE, 'browser_fill_saved_login', {
      elementId: Number(ref),
    })

    const prompt = await picker()
    await expect(
      // The fixture is plain http, so it is named with its scheme.
      prompt.getByRole('dialog', { name: `Let Sim sign in to ${new URL(fixture.site).origin}?` })
    ).toContainText('account1@example.test')
    // A press in the prompt's first moments is taken as aimed at the page beneath it.
    await prompt.waitForTimeout(1_000)
    await choose(prompt, prompt.getByRole('button', { name: 'Allow' }))
    const result = await signIn
    expect(result).toMatchObject({ status: 'filled' })
    expect(JSON.stringify(result)).not.toContain('fixture-secret')
    expect(JSON.stringify(result)).not.toContain('account1@example.test')
    await expect
      .poll(() =>
        pageScript(
          '({user:document.getElementById("user").value,pass:document.getElementById("pass").value,submitted:document.body.dataset.submitted ?? null})'
        )
      )
      .toEqual({ user: 'account1@example.test', pass: 'fixture-secret-0', submitted: null })

    // Allowed once, the same login fills again without asking.
    await pageScript('document.getElementById("pass").value = ""')
    await expect(
      authorizer.execute(host, SCOPE, 'browser_fill_saved_login', { elementId: Number(ref) })
    ).resolves.toMatchObject({ status: 'filled' })
    expect(pickerOpen()).toBe(false)
  })

  /** Saves the picker or prompt as an artifact for visual review; nothing is compared. */
  async function capture(page: Page, name: string) {
    await page.evaluate(async () => {
      await document.fonts.ready
      await new Promise(requestAnimationFrame)
    })
    await surface(page).screenshot({ path: test.info().outputPath(`visual-${name}.png`) })
  }

  /** Shows a picker configuration the e2e fixture cannot reach, such as an https same-site login. */
  async function showConfiguration(configuration: unknown) {
    await app.evaluate(
      ({ BrowserWindow }, { configuration, pickerUrl }) => {
        BrowserWindow.getAllWindows()
          .find((window) => window.webContents.getURL().includes(pickerUrl))
          ?.webContents.send('credential-picker:configuration-changed', configuration)
      },
      { configuration, pickerUrl: PICKER_PAGE }
    )
  }

  for (const theme of ['light', 'dark'] as const) {
    test(`captures the account list and prompts in ${theme} mode for review`, async () => {
      await host.evaluate((theme) => {
        document.documentElement.className = theme
      }, theme)

      await clickField()
      const list = await picker()
      await loginKey('Down')
      await capture(list, `fill-${theme}`)
      await showConfiguration({
        kind: 'fill',
        origin: 'https://www.example.com',
        domain: 'example.com',
        canManage: true,
        accounts: [
          { id: 'account-0', username: 'ada@example.com' },
          { id: 'account-1', username: 'grace@example.com' },
          { id: 'account-2', username: 'ada@example.com', site: 'accounts.example.com' },
        ],
      })
      await expect(accounts(list)).toHaveCount(3)
      await capture(list, `fill-same-site-${theme}`)
      await loginKey('Escape')
      await expect.poll(pickerOpen).toBe(false)

      await navigate(`${fixture.site}/login?fetch=1`)
      await typeInto('user', 'new.person@example.test')
      await typeInto('pass', 'typed-secret')
      await clickField('go')
      await expect.poll(pickerOpen).toBe(false)
      const save = await picker()
      await expect(save.getByRole('dialog', { name: 'Save password?' })).toBeVisible()
      await capture(save, `save-${theme}`)
      await showConfiguration({
        kind: 'save',
        origin: fixture.site,
        username: 'new.person@example.test',
        update: true,
      })
      await expect(save.getByRole('dialog', { name: 'Update password?' })).toBeVisible()
      await capture(save, `update-${theme}`)
      await choose(save, save.getByRole('button', { name: 'Close' }))

      await navigate(`${fixture.site}/login`)
      const snapshot = (await authorizer.execute(host, SCOPE, 'browser_snapshot', {})) as {
        outline?: string
      }
      const ref = /"Email"[^\n]*?\[ref=(\d+)\]/.exec(String(snapshot.outline))?.[1]
      const signIn = authorizer.execute(host, SCOPE, 'browser_fill_saved_login', {
        elementId: Number(ref),
      })
      const consent = await picker()
      await expect(consent.getByRole('dialog')).toContainText('Let Sim sign in to')
      await capture(consent, `agent-consent-${theme}`)
      await consent.waitForTimeout(1_000)
      await choose(consent, consent.getByRole('button', { name: 'Not now' }))
      await expect(signIn).resolves.toMatchObject({ status: 'not_allowed' })
    })
  }

  /** Runs the agent's saved-login fill on the Email field, allowing it when the user is asked. */
  async function agentSignIn(ask = true): Promise<unknown> {
    const snapshot = (await authorizer.execute(host, SCOPE, 'browser_snapshot', {})) as {
      outline?: string
    }
    const ref = /"Email"[^\n]*?\[ref=(\d+)\]/.exec(String(snapshot.outline))?.[1]
    expect(ref, 'snapshot lists the Email field').toBeTruthy()
    const signIn = authorizer.execute(host, SCOPE, 'browser_fill_saved_login', {
      elementId: Number(ref),
    })
    if (!ask) return signIn
    const consent = await picker()
    await consent.waitForTimeout(1_000)
    await choose(consent, consent.getByRole('button', { name: 'Allow' }))
    return signIn
  }

  test('a reveal that swaps the field out never shows the agent the password it filled', async () => {
    await navigate(`${fixture.site}/login?swap=1`)
    await expect(agentSignIn()).resolves.toMatchObject({ status: 'filled' })
    expect(await pageScript('document.getElementById("pass").value')).toBe('fixture-secret-0')

    // The copy is gone by the microtask after the swap: no script, the agent's included, can
    // read it first. A sweep any later than that would fail here.
    expect(
      await pageScript(
        '(async () => { document.getElementById("show").click(); await Promise.resolve(); return document.getElementById("pass").value })()'
      )
    ).toBe('')
    const after = await authorizer.execute(host, SCOPE, 'browser_snapshot', {})
    expect(JSON.stringify(after)).not.toContain('fixture-secret')
  })

  test('a password the user fills in a tab the agent left stays out of what it reads', async () => {
    await navigate(`${fixture.site}/login?echo=1`)
    await authorizer.execute(host, SCOPE, 'browser_open_tab', { url: `${fixture.site}/elsewhere` })
    const { tabs } = (await authorizer.execute(host, SCOPE, 'browser_list_tabs', {})) as {
      tabs: { tabId: string; url: string }[]
    }
    const login = tabs.find(({ url }) => url.includes('/login'))
    if (!login) throw new Error('The sign-in tab is missing')

    // The user takes the sign-in tab back from the panel and fills it from the account list.
    await host.evaluate(
      ({ tabId, scope }) =>
        (globalThis as DesktopBridge).simDesktop.browserAgent.panelAction(
          { action: 'switch-tab', tabId },
          scope
        ),
      { tabId: login.tabId, scope: SCOPE }
    )
    await clickField()
    const menu = await picker()
    await choose(menu, accounts(menu).first())
    await expect
      .poll(() => pageScript<string>('document.getElementById("echo").textContent'))
      .toBe('Your password is fixture-secret-0')

    await authorizer.execute(host, SCOPE, 'browser_switch_tab', { tabId: login.tabId })
    const read = JSON.stringify(await authorizer.execute(host, SCOPE, 'browser_snapshot', {}))
    expect(read).toContain('Your password is')
    expect(read).not.toContain('fixture-secret')
  })

  /**
   * Opens the echoing sign-in from the URL bar of a chat whose agent has not run a browser tool,
   * so whatever the user does there happens before the agent's first action.
   */
  async function openBeforeAgent(tab = '1'): Promise<string> {
    const url = `${fixture.site}/login?echo=1&before=${tab}`
    await hideBrowserPanel(host, SCOPE)
    await attachBrowserPanel(host, FRESH_SCOPE, 130)
    await panelAction(host, FRESH_SCOPE, { action: 'navigate', url })
    // The tab exists only once the navigation commits; until then the read finds no page.
    await expect
      .poll(() => inPage<string>(app, url, 'document.readyState').catch(() => null))
      .toBe('complete')
    return url
  }

  /** The agent's first actions in that chat: find the sign-in tab, move to it, read it. */
  async function firstAgentRead(tab = '1'): Promise<string> {
    const { tabs } = (await authorizer.execute(host, FRESH_SCOPE, 'browser_list_tabs', {})) as {
      tabs: { tabId: string; url: string }[]
    }
    const login = tabs.find(({ url }) => url.includes(`before=${tab}`))
    if (!login) throw new Error('The sign-in tab is missing')
    await authorizer.execute(host, FRESH_SCOPE, 'browser_switch_tab', { tabId: login.tabId })
    return JSON.stringify(await authorizer.execute(host, FRESH_SCOPE, 'browser_snapshot', {}))
  }

  test('a password the user picks before the agent first acts stays out of what it reads', async () => {
    const url = await openBeforeAgent()
    await userInput(app, url, '#user')
    const menu = await picker()
    await choose(menu, accounts(menu).first())
    await expect
      .poll(() => inPage<string>(app, url, 'document.getElementById("echo").textContent'))
      .toBe('Your password is fixture-secret-0')

    const read = await firstAgentRead()
    expect(read).toContain('Your password is')
    expect(read).not.toContain('fixture-secret')
  })

  test('a password the user types before the agent first acts stays out of what it reads', async () => {
    const url = await openBeforeAgent()
    await userInput(app, url, '#pass', 'typed-secret-42')
    await expect
      .poll(() => inPage<string>(app, url, 'document.getElementById("echo").textContent'))
      .toBe('Your password is typed-secret-42')

    const read = await firstAgentRead()
    expect(read).toContain('Your password is [redacted]')
    expect(read).not.toContain('typed-secret')
  })

  test('a password retyped after a revealed field was submitted stays out of what it reads', async () => {
    const url = await openBeforeAgent('2')
    await userInput(app, url, '#pass', 'first-try-1')
    // The page's reveal toggle: a plain text field with no password hint left on it.
    await inPage(
      app,
      url,
      '(() => { const field = document.getElementById("pass"); field.removeAttribute("autocomplete"); field.type = "text" })()'
    )
    await userInput(app, url, 'button')
    await expect.poll(() => inPage<string>(app, url, 'document.body.dataset.submitted')).toBe('yes')
    await inPage(app, url, 'document.getElementById("pass").value = ""')
    await userInput(app, url, '#pass', 'second-try-2')
    await expect
      .poll(() => inPage<string>(app, url, 'document.getElementById("echo").textContent'))
      .toBe('Your password is second-try-2')

    const read = await firstAgentRead('2')
    expect(read).toContain('Your password is [redacted]')
    expect(read).not.toContain('second-try')
  })

  test('a sign-in that puts what the user typed in its address still goes through', async () => {
    const url = `${fixture.site}/login?get=1`
    await navigate(url)
    await userInput(app, url, '#pass', 'typed-secret-42')
    await userInput(app, url, '#go')
    const signedIn = `${fixture.site}/login?email=&password=typed-secret-42`
    await expect
      .poll(() => inPage<string>(app, signedIn, 'document.readyState').catch(() => null))
      .toBe('complete')

    const read = JSON.stringify([
      await authorizer.execute(host, SCOPE, 'browser_list_tabs', {}),
      await authorizer.execute(host, SCOPE, 'browser_snapshot', {}),
    ])
    expect(read).toContain('password=[redacted]')
    expect(read).not.toContain('typed-secret')
  })

  test('a sign-in that puts a password the user picked in its address still goes through', async () => {
    const url = `${fixture.site}/login?get=1`
    await navigate(url)
    await clickField()
    const menu = await picker()
    await choose(menu, accounts(menu).first())
    await expect
      .poll(() => inPage<string>(app, url, 'document.getElementById("pass").value'))
      .toBe('fixture-secret-0')
    await userInput(app, url, '#go')
    const signedIn = `${fixture.site}/login?email=account1%40example.test&password=fixture-secret-0`
    await expect
      .poll(() => inPage<string>(app, signedIn, 'document.readyState').catch(() => null))
      .toBe('complete')

    const read = JSON.stringify([
      await authorizer.execute(host, SCOPE, 'browser_list_tabs', {}),
      await authorizer.execute(host, SCOPE, 'browser_snapshot', {}),
    ])
    expect(read).toContain('password=[redacted]')
    expect(read).not.toContain('fixture-secret')
  })

  for (const type of ['email', 'text']) {
    test(`a password field the page reuses for a ${type} username is read as one`, async () => {
      const url = `${fixture.site}/login?echo=1`
      await navigate(url)
      await userInput(app, url, '#pass', 'typed-secret-42')
      await inPage(
        app,
        url,
        `(() => { const field = document.getElementById("pass"); field.value = ""; field.type = "${type}"; field.autocomplete = "username" })()`
      )
      await userInput(app, url, '#pass', 'someone@example.test')
      await expect
        .poll(() => inPage<string>(app, url, 'document.getElementById("echo").textContent'))
        .toBe('Your password is someone@example.test')

      const read = JSON.stringify(await authorizer.execute(host, SCOPE, 'browser_snapshot', {}))
      expect(read).toContain('Your password is someone@example.test')
    })
  }

  test('the agent never fills a form that would put the password in the address', async () => {
    await navigate(`${fixture.site}/login?get=1`)
    await expect(agentSignIn()).resolves.toMatchObject({ status: 'not_allowed' })
    expect(await pageScript('document.getElementById("pass").value')).toBe('')
  })

  test('a native GET submit after an agent fill leaves the password out of the address', async () => {
    await navigate(`${fixture.site}/login?plain=1`)
    await expect(agentSignIn()).resolves.toMatchObject({ status: 'filled' })
    await clickField('go')
    await expect
      .poll(() =>
        app.evaluate(
          ({ webContents }, site) =>
            webContents
              .getAllWebContents()
              .map((contents) => contents.getURL())
              .find((url) => url.startsWith(`${site}/login?email=`)),
          fixture.site
        )
      )
      .toBeTruthy()
    const urls = await app.evaluate(({ webContents }) =>
      webContents.getAllWebContents().map((contents) => contents.getURL())
    )
    expect(urls.join(' ')).not.toContain('fixture-secret')
    const tabs = await authorizer.execute(host, SCOPE, 'browser_list_tabs', {})
    expect(JSON.stringify(tabs)).not.toContain('fixture-secret')
  })

  /** Every tab address and the agent's own tab list, with no trace of the password. */
  async function expectNoSecretInAddresses(secret: string) {
    const urls = await app.evaluate(({ webContents }) =>
      webContents.getAllWebContents().map((contents) => contents.getURL())
    )
    for (const url of urls) {
      expect(decodeURIComponent(url.replace(/\+/g, ' '))).not.toContain(secret)
    }
    const tabs = await authorizer.execute(host, SCOPE, 'browser_list_tabs', {})
    expect(JSON.stringify(tabs)).not.toContain(secret)
  }

  test('no way of submitting a GET form carries a filled password with @, a space and a quote', async () => {
    const secret = "P@ss word's-0"
    await seed(1, 'account', "P@ss word's-")
    await navigate(`${fixture.site}/login?formmethod=1`)
    await expect(agentSignIn()).resolves.toMatchObject({ status: 'not_allowed' })

    for (const submit of [
      'document.querySelector("form").submit()',
      'document.querySelector("form").requestSubmit()',
      'enter',
    ]) {
      await navigate(`${fixture.site}/login?plain=1`)
      // Allowed on the first, refused fill: the site is not asked about again.
      await expect(agentSignIn(false)).resolves.toMatchObject({ status: 'filled' })
      if (submit === 'enter') {
        await pageScript('document.getElementById("pass").focus()')
        // Focus opens the account list, which would take the Enter; close it first.
        await loginKey('Escape')
        await expect.poll(pickerOpen).toBe(false)
        // Enter submits a form on its char event, which a bare key press does not send.
        await app.evaluate(({ webContents }, site) => {
          const page = webContents
            .getAllWebContents()
            .find((contents) => contents.getURL().startsWith(`${site}/login`))
          if (!page) throw new Error('Missing fixture page')
          page.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' })
          page.sendInputEvent({ type: 'char', keyCode: '\r' })
          page.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' })
        }, fixture.site)
      } else {
        await pageScript(submit)
      }
      // A submit the scrub reaches loads without the password; `form.submit()` never loads.
      await expect
        .poll(() => pageScript<string>('location.href'))
        .toMatch(submit.endsWith('.submit()') ? /plain=1$/ : /email=/)
      await expectNoSecretInAddresses(secret)
    }
  })
})
