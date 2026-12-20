import type { ElectronApplication, Page } from '@playwright/test'
import {
  attachBrowserPanel,
  type DesktopBridge,
  expect,
  type FixtureServer,
  test,
  ToolAuthorizer,
} from './harness'
import { serveSignedIn } from './session-fixture'

const SCOPE = 'client-hints-fixture'

/** What a page or worker reports about itself from `navigator`. */
interface Identity {
  userAgent: string
  brands: { brand: string; version: string }[]
  mobile: boolean
  platform: string
  high: {
    architecture: string
    bitness: string
    fullVersionList: { brand: string; version: string }[]
    model: string
    platformVersion: string
    uaFullVersion: string
    wow64: boolean
  }
}

interface RecordedRequest {
  host: string
  path: string
  headers: Record<string, string | string[] | undefined>
}

/** Every `navigator.userAgentData` field a bot check reads, posted to the fixture from `context`. */
const REPORT_JS = `self.report = async (context) => {
  const data = navigator.userAgentData
  const high = await data.getHighEntropyValues([
    'architecture', 'bitness', 'fullVersionList', 'model', 'platformVersion', 'uaFullVersion', 'wow64',
  ])
  await fetch('/hints/report?context=' + context, {
    method: 'POST',
    body: JSON.stringify({
      userAgent: navigator.userAgent,
      brands: data.brands,
      mobile: data.mobile,
      platform: data.platform,
      high,
    }),
  })
}`

const WORKER_JS = `importScripts('/hints/report.js')
report(new URL(location.href).searchParams.get('context'))`

const SERVICE_WORKER_JS = `importScripts('/hints/report.js')
self.addEventListener('install', (event) => event.waitUntil(report('service-worker')))`

/** The top page, on the web site: a cross-site frame, every kind of worker, and a cross-site fetch. */
function topPage(frameOrigin: string): string {
  return `<!doctype html><title>hints</title>
<script src="/hints/report.js"></script>
<script>
report('top')
new Worker('/hints/worker.js?context=dedicated-worker')
new SharedWorker('/hints/worker.js?context=shared-worker')
navigator.serviceWorker.register('/hints/service-worker.js')
fetch('${frameOrigin}/hints/cross-site', { mode: 'no-cors' })
</script>
<iframe src="${frameOrigin}/hints/frame"></iframe>`
}

const FRAME_PAGE = `<!doctype html><title>frame</title>
<script src="/hints/report.js"></script>
<script>
report('cross-site-frame')
new Worker('/hints/worker.js?context=cross-site-frame-worker')
</script>`

const REPORTING_CONTEXTS = [
  'top',
  'dedicated-worker',
  'shared-worker',
  'service-worker',
  'cross-site-frame',
  'cross-site-frame-worker',
] as const

/** `Sec-CH-UA` and `Sec-CH-UA-Full-Version-List` as Chromium serializes a brand list. */
function brandHeader(brands: { brand: string; version: string }[]): string {
  return brands.map(({ brand, version }) => `"${brand}";v="${version}"`).join(', ')
}

/**
 * Bot-protection services (Cloudflare, Akamai) read a Chromium user agent together with its
 * user-agent client hints, in the request headers and in `navigator.userAgentData`, and flag one
 * whose hints are missing or disagree. Every Chromium browser sends the low-entropy hints on every
 * request to a secure origin; Electron sends none on navigations. Loopback counts as secure.
 */
test.describe('built-in browser user-agent client hints', () => {
  let fixture: FixtureServer
  const requests: RecordedRequest[] = []
  const reports = new Map<string, Identity>()
  const authorizer = new ToolAuthorizer('client-hints')

  test.beforeAll(async () => {
    fixture = await serveSignedIn({
      page: '<!doctype html><title>Sim fixture</title><h1>Client hints fixture</h1>',
      handle: async (request, response, url) => {
        if (await authorizer.handle(request, response, url)) return true
        const host = request.headers.host ?? ''
        if (url.pathname === '/' || url.pathname.startsWith('/hints/')) {
          requests.push({ host, path: `${url.pathname}${url.search}`, headers: request.headers })
        }
        if (!url.pathname.startsWith('/hints/')) return false
        const send = (type: string, body: string) => {
          response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' })
          response.end(body)
        }
        switch (url.pathname) {
          case '/hints/report': {
            let body = ''
            for await (const chunk of request) body += chunk.toString()
            reports.set(url.searchParams.get('context') ?? '', JSON.parse(body) as Identity)
            send('text/plain', 'ok')
            return true
          }
          case '/hints/report.js':
            send('text/javascript', REPORT_JS)
            return true
          case '/hints/worker.js':
            send('text/javascript', WORKER_JS)
            return true
          case '/hints/service-worker.js':
            send('text/javascript', SERVICE_WORKER_JS)
            return true
          case '/hints/top':
            send('text/html', topPage(fixture.origin))
            return true
          case '/hints/frame':
            send('text/html', FRAME_PAGE)
            return true
          case '/hints/restored':
            send('text/html', '<!doctype html><title>restored</title>')
            return true
          default:
            send('text/plain', 'ok')
            return true
        }
      },
    })
  })

  test.afterAll(async () => {
    await fixture.close()
  })

  test.beforeEach(() => {
    requests.length = 0
    reports.clear()
  })

  async function openShell(app: ElectronApplication): Promise<Page> {
    const host = await app.firstWindow()
    await expect(host.getByRole('heading')).toHaveText('Client hints fixture')
    await attachBrowserPanel(host, SCOPE)
    return host
  }

  test('sends the same Chromium hints in every header and every navigator.userAgentData', async ({
    desktop,
  }) => {
    const { app } = await desktop.launch({ origin: fixture.origin })
    const host = await openShell(app)
    await authorizer.execute(host, SCOPE, 'browser_open_url', { url: `${fixture.site}/hints/top` })
    await expect
      .poll(() => REPORTING_CONTEXTS.filter((context) => !reports.has(context)), {
        timeout: 20_000,
      })
      .toEqual([])

    const top = reports.get('top') as Identity
    const major = /Chrome\/(\d+)\.0\.0\.0 /.exec(top.userAgent)?.[1]
    expect(major, top.userAgent).toBeTruthy()

    await test.step('navigator.userAgentData is stock Chromium, honest and complete', () => {
      expect(top.brands).toHaveLength(2)
      expect(top.brands).toContainEqual({ brand: 'Chromium', version: major })
      const grease = top.brands.find(({ brand }) => brand !== 'Chromium')
      expect(grease?.brand).toMatch(/^Not.A.Brand$/)
      expect(JSON.stringify(top)).not.toContain('Google Chrome')
      expect(JSON.stringify(top)).not.toContain('Electron')
      expect(top.mobile).toBe(false)
      expect(top.platform).toBe(
        { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[process.platform as string]
      )
      expect(top.high.fullVersionList.map(({ brand }) => brand)).toEqual(
        top.brands.map(({ brand }) => brand)
      )
      const chromium = top.high.fullVersionList.find(({ brand }) => brand === 'Chromium')
      expect(chromium?.version).toBe(top.high.uaFullVersion)
      expect(top.high.uaFullVersion.startsWith(`${major}.`)).toBe(true)
      expect(top.high.architecture).toBe(process.arch === 'arm64' ? 'arm' : 'x86')
      expect(top.high.bitness).toBe('64')
      expect(top.high.wow64).toBe(false)
      if (process.platform !== 'linux') expect(top.high.platformVersion).not.toBe('')
    })

    await test.step('frames and workers of every kind report the same identity', () => {
      for (const context of REPORTING_CONTEXTS) {
        expect(reports.get(context), context).toEqual(top)
      }
    })

    await test.step('every request carries the low-entropy hints the page reports', () => {
      const expected = {
        'user-agent': top.userAgent,
        'sec-ch-ua': brandHeader(top.brands),
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': `"${top.platform}"`,
      }
      const paths = [
        '/hints/top',
        '/hints/report.js',
        '/hints/worker.js?context=dedicated-worker',
        '/hints/worker.js?context=shared-worker',
        '/hints/service-worker.js',
        '/hints/cross-site',
        '/hints/frame',
        '/hints/worker.js?context=cross-site-frame-worker',
        ...REPORTING_CONTEXTS.map((context) => `/hints/report?context=${context}`),
      ]
      expect(requests.map(({ path }) => path)).toEqual(expect.arrayContaining(paths))
      // The shell's own window presents the same browser as its tabs.
      expect(requests.map(({ path }) => path)).toContain('/')
      for (const { host, path, headers } of requests) {
        const hints = Object.fromEntries(
          Object.entries(headers).filter(
            ([name]) => name === 'user-agent' || name.startsWith('sec-ch-ua')
          )
        )
        // A Chromium browser sends only the low-entropy hints until a site asks for more.
        expect(hints, `${host}${path}`).toEqual(expected)
      }
    })
  })

  test('keeps navigator.userAgentData in a tab restored from its history', async ({ desktop }) => {
    const { app } = await desktop.launch({ origin: fixture.origin })
    const host = await openShell(app)
    const restoredUrl = `${fixture.site}/hints/restored`
    const identity = `navigator.userAgentData.getHighEntropyValues(['fullVersionList', 'platformVersion'])
      .then((high) => JSON.stringify({ brands: navigator.userAgentData.brands, platform: navigator.userAgentData.platform, high }))`
    const inPage = (url: string) =>
      app.evaluate(
        async ({ webContents }, { url, identity }) => {
          const contents = webContents
            .getAllWebContents()
            .find((candidate) => !candidate.isDestroyed() && candidate.getURL() === url)
          return contents && contents.getProcessId() > 0
            ? ((await contents.executeJavaScript(identity)) as string)
            : undefined
        },
        { url, identity }
      )

    await authorizer.execute(host, SCOPE, 'browser_open_url', { url: restoredUrl })
    await expect.poll(() => inPage(restoredUrl)).toBeDefined()
    const fresh = await inPage(restoredUrl)
    await authorizer.execute(host, SCOPE, 'browser_open_tab', {
      url: `${fixture.site}/hints/other`,
    })
    const tabs = async () =>
      (
        await host.evaluate(
          (scope) => (globalThis as DesktopBridge).simDesktop.browserAgent.activateScope(scope),
          SCOPE
        )
      ).tabs
    const restoredTab = (await tabs()).find((tab) => tab.url === restoredUrl)
    expect(restoredTab).toBeDefined()

    // Moving to another chat and back sweeps for idle tabs; the clock says 31 minutes passed.
    await app.evaluate(() => {
      const realNow = Date.now.bind(Date)
      Object.assign(globalThis, { simE2eRealNow: realNow })
      Date.now = () => realNow() + 31 * 60_000
    })
    try {
      await host.evaluate(async (scope) => {
        const api = (globalThis as DesktopBridge).simDesktop.browserAgent
        await api.activateScope(`${scope}-other`)
        await api.activateScope(scope)
      }, SCOPE)
      await expect.poll(() => inPage(restoredUrl)).toBeUndefined()
    } finally {
      await app.evaluate(() => {
        const { simE2eRealNow } = globalThis as typeof globalThis & {
          simE2eRealNow?: () => number
        }
        if (simE2eRealNow) Date.now = simE2eRealNow
      })
    }

    // Targeting the unloaded tab loads its history back.
    await authorizer.execute(host, SCOPE, 'browser_switch_tab', { tabId: restoredTab?.tabId })
    await expect.poll(() => inPage(restoredUrl)).toBe(fresh)
  })
})
