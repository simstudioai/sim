import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type { Session } from 'electron'
import { app, protocol } from 'electron'

const logger = createLogger('DesktopLocalPages')

/**
 * The scheme the shell serves its bundled pages from.
 *
 * Not `file:`. The packaged app disables the `grantFileProtocolExtraPrivileges`
 * fuse, and with it Electron stops routing `file:` navigations through its
 * asar-aware loader: Chromium looks for a real path inside `app.asar`, fails
 * with ERR_FILE_NOT_FOUND, and the window shows nothing but its background
 * colour. Unpackaged runs never see this — no asar, default fuses — which is
 * how the offline page and the server picker shipped blank. A privileged custom
 * scheme is what Electron's fuse documentation asks for instead: the main
 * process reads the files itself, where Node's asar support applies.
 * `standard` gives the pages a real origin (`sim-shell://pages`), so `'self'`
 * in their CSP resolves the bundled font.
 */
const LOCAL_PAGE_SCHEME = 'sim-shell'
const LOCAL_PAGE_HOST = 'pages'
export const LOCAL_PAGE_ORIGIN = `${LOCAL_PAGE_SCHEME}://${LOCAL_PAGE_HOST}`

export type LocalPage =
  | 'offline.html'
  | 'server.html'
  | 'dialog.html'
  | 'credential-picker.html'
  | 'recorder.html'
  | 'meeting-pill.html'
  | 'agent-cursor.html'

const LOCAL_PAGES: ReadonlySet<string> = new Set<LocalPage>(['offline.html', 'server.html'])

/**
 * Every file the scheme serves. An exact-name allowlist rather than a
 * directory walk: nothing outside it can be requested however the path is
 * spelled, and adding an asset is a deliberate one-line change.
 */
const SERVABLE_FILES: ReadonlySet<string> = new Set([
  ...LOCAL_PAGES,
  'SeasonSansUprightsVF.woff2',
  'geist-variable.woff2',
  'geist-mono-variable.woff2',
  'server.js',
  'server.css',
  'offline.js',
  'offline.css',
  'dialog.html',
  'dialog.js',
  'dialog.css',
  'credential-picker.html',
  'credential-picker.js',
  'credential-picker.css',
  'recorder.html',
  'recorder.js',
  'recorder-worklet.js',
  'meeting-pill.html',
  'meeting-pill.js',
  'meeting-pill.css',
  'agent-cursor.html',
])

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.woff2': 'font/woff2',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
}

/** Builds the URL of a bundled page, with its query encoded. */
export function localPageUrl(page: LocalPage, query?: Readonly<Record<string, string>>): string {
  const url = new URL(`${LOCAL_PAGE_ORIGIN}/${page}`)
  for (const [key, value] of Object.entries(query ?? {})) {
    url.searchParams.set(key, value)
  }
  return url.toString()
}

/**
 * Whether a frame URL is one of the bundled pages. The IPC gate for shell
 * control runs on this, so scheme, host, and path must match exactly; only
 * the query is ignored.
 */
export function isLocalPageUrl(raw: string): boolean {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.protocol !== `${LOCAL_PAGE_SCHEME}:` || url.host !== LOCAL_PAGE_HOST) {
    return false
  }
  return LOCAL_PAGES.has(url.pathname.slice(1))
}

/**
 * Declares the scheme's privileges. Electron requires this before the app is
 * ready, so it runs at module load in `index.ts`.
 */
export function registerLocalPageScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: LOCAL_PAGE_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: false,
        corsEnabled: false,
        allowServiceWorkers: false,
        bypassCSP: false,
        stream: false,
      },
    },
  ])
}

function notFound(): Response {
  return new Response(null, { status: 404 })
}

/**
 * Serves allowlisted files from the first of `rootDirs` that has them. Split
 * from the session wiring so tests can drive it against temporary directories.
 */
export function createLocalPageHandler(
  rootDirs: readonly string[]
): (request: Request) => Promise<Response> {
  return async (request) => {
    if (request.method !== 'GET') {
      return new Response(null, { status: 405 })
    }
    let name: string
    try {
      const url = new URL(request.url)
      if (url.host !== LOCAL_PAGE_HOST) {
        return notFound()
      }
      name = decodeURIComponent(url.pathname).replace(/^\/+/, '')
    } catch {
      return notFound()
    }
    if (!SERVABLE_FILES.has(name)) {
      return notFound()
    }
    const file = await readFirst(rootDirs, name)
    if (!file) {
      return notFound()
    }
    // A copy into a plain ArrayBuffer: Response bodies take BufferSource, and
    // a Node Buffer's backing store is not typed as one.
    const body = new Uint8Array(file.byteLength)
    body.set(file)
    return new Response(body.buffer, {
      status: 200,
      headers: {
        'Content-Type': CONTENT_TYPES[extname(name)] ?? 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  }
}

async function readFirst(rootDirs: readonly string[], name: string): Promise<Buffer | null> {
  for (const rootDir of rootDirs) {
    try {
      return await readFile(join(rootDir, name))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        logger.error('Could not read a bundled page asset', { name, error: getErrorMessage(error) })
        return null
      }
    }
  }
  logger.error('Bundled page asset is missing', { name })
  return null
}

/**
 * Where the pages and their assets live. `__dirname` is `dist/` in every
 * build: renderer bundles live in `dist/renderer`, and page shells live in
 * `static/`, inside the packaged asar as well as in an unpackaged checkout. The brand font is copied into `static/` only when
 * packaging (electron-builder.yml); an unpackaged run reads it from the web
 * app's Next font source instead, so nothing generated has to exist in the tree
 * and a cached build restores everything the pages need.
 */
function localPageRoots(): string[] {
  const roots = [join(__dirname, 'renderer'), join(__dirname, '..', 'static')]
  if (!app.isPackaged) {
    roots.push(join(__dirname, '..', '..', 'sim', 'app', '_styles', 'fonts', 'season'))
  }
  return roots
}

/**
 * Serves the scheme on a session. Handlers are per session, so every partition
 * that hosts a bundled page installs one; repeat calls are no-ops.
 */
export function attachLocalPageProtocol(
  ses: Session,
  rootDirs: readonly string[] = localPageRoots()
): void {
  if (ses.protocol.isProtocolHandled(LOCAL_PAGE_SCHEME)) {
    return
  }
  ses.protocol.handle(LOCAL_PAGE_SCHEME, createLocalPageHandler(rootDirs))
}
