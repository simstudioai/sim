import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, realpathSync, watch } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { createLogger } from '@sim/logger'
import { compareStrings, escapeRegExp } from '@sim/utils/string'
import matter from 'gray-matter'
import { z } from 'zod'
import { buildNavigation } from '@/lib/content/navigation'
import { buildOperationPages } from '@/lib/content/openapi'
import type { ContentCatalog, DocsPage, NavigationMeta } from '@/lib/content/types'
import { getIntegrationSeo } from '@/lib/integrations/seo'
import { writeFullMarkdown } from '@/lib/llms-build'
import { OPENAPI_SPEC_FILES } from '@/lib/openapi-specs'
import { DOCS_REDIRECTS } from '@/lib/redirects'
import { buildSearchCatalog, buildSearchIndex } from '@/lib/search/build'
import type { PageCompileRequest, PageCompileResponse } from '@/scripts/compile-content-worker'

const logger = createLogger('DocsContent')
const DOCS_ROOT = path.resolve(import.meta.dirname, '..')
const REPOSITORY_ROOT = path.resolve(DOCS_ROOT, '../..')
/**
 * The modules that shape a cached page entry: `compileDocument` and the integration SEO whose
 * FAQs it expands. Their whole local import graph is fingerprinted, so it cannot drift from a
 * hand-kept list.
 */
const PAGE_COMPILER_ENTRIES = [
  path.join(DOCS_ROOT, 'lib/content/compile.ts'),
  path.join(DOCS_ROOT, 'lib/integrations/seo.ts'),
]
/** Compiles pages on worker threads; `compileDocument` runs there, not in this script. */
const COMPILE_WORKER = path.join(import.meta.dirname, 'compile-content-worker.ts')
/** Each worker loads its own MDX and Shiki; past CI's 8 cores more only adds memory. */
const MAX_COMPILE_WORKERS = 8
/**
 * Inputs outside that graph: this script and its worker assemble each cached entry, and the
 * manifests, lockfile and patches pin every installed dependency they and the compiler run (MDX,
 * Shiki, gray-matter, zod).
 */
const PIPELINE_FILES = [
  import.meta.filename,
  COMPILE_WORKER,
  path.join(DOCS_ROOT, 'package.json'),
  path.join(REPOSITORY_ROOT, 'package.json'),
  path.join(REPOSITORY_ROOT, 'bun.lock'),
]
const PATCHES_ROOT = path.join(REPOSITORY_ROOT, 'patches')
const CONTENT_ROOT = path.join(DOCS_ROOT, 'content/docs')
const OUTPUT_ROOT = path.join(DOCS_ROOT, '.content')
const MAX_CONTENT_BYTES = 64 * 1024 * 1024
const frontmatterSchema = z
  .object({
    title: z.string().min(1),
    description: z.string().default(''),
    integration: z.object({ type: z.string().min(1), color: z.string().min(1) }).optional(),
  })
  .strict()
const metadataSchema = z
  .object({
    title: z.string().optional(),
    pages: z.array(z.string()).optional(),
    labels: z.record(z.string(), z.string().min(1)).optional(),
    root: z.boolean().optional(),
    defaultOpen: z.boolean().optional(),
    description: z.string().optional(),
    icon: z.string().optional(),
  })
  .strict()

interface CompiledCache {
  pipeline: string
  files: Record<
    string,
    {
      hash: string
      page: DocsPage
      links: string[]
      media: string[]
      ids: string[]
      codeFences: Array<{ lang?: string | null; meta?: string | null; sha256: string }>
    }
  >
}

async function filesIn(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  return (
    await Promise.all(
      entries.map((entry) =>
        entry.isDirectory()
          ? filesIn(path.join(directory, entry.name))
          : [path.join(directory, entry.name)]
      )
    )
  )
    .flat()
    .sort(compareStrings)
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex')

const SCRIPT_LOADERS: Record<string, 'ts' | 'tsx' | 'js' | 'jsx'> = {
  '.ts': 'ts',
  '.mts': 'ts',
  '.cts': 'ts',
  '.tsx': 'tsx',
  '.js': 'js',
  '.mjs': 'js',
  '.cjs': 'js',
  '.jsx': 'jsx',
}

/**
 * Local files reachable by static import from the entries, JSON included; installed packages
 * are pinned by the lockfile instead. Workspace packages are linked into node_modules but not
 * pinned by it, so each path is followed to its real location before that filter.
 */
function localImportGraph(entries: string[]): string[] {
  const files = new Set<string>()
  const pending = [...entries]
  for (let file = pending.pop(); file; file = pending.pop()) {
    if (files.has(file)) continue
    files.add(file)
    const loader = SCRIPT_LOADERS[path.extname(file)]
    if (!loader) continue
    const imports = new Bun.Transpiler({ loader }).scanImports(readFileSync(file, 'utf8'))
    for (const { path: specifier } of imports) {
      let resolved: string
      try {
        resolved = Bun.resolveSync(specifier, path.dirname(file))
        if (path.isAbsolute(resolved)) resolved = realpathSync(resolved)
      } catch (error) {
        throw new Error(`${file}: cannot resolve ${specifier} to fingerprint it`, { cause: error })
      }
      if (path.isAbsolute(resolved) && !resolved.split(path.sep).includes('node_modules'))
        pending.push(resolved)
    }
  }
  return [...files]
}

/** Every file whose content can change a cached page entry. */
function pipelineInputs(): string[] {
  const patches = existsSync(PATCHES_ROOT)
    ? readdirSync(PATCHES_ROOT, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => path.join(PATCHES_ROOT, entry.name))
    : []
  return [
    ...new Set([...PIPELINE_FILES, ...patches, ...localImportGraph(PAGE_COMPILER_ENTRIES)]),
  ].sort(compareStrings)
}

/**
 * Keys every compiled page, so a cache restored from another branch or toolchain recompiles
 * whatever its compiler differs in and never serves output from a different one.
 */
async function pipelineFingerprint(): Promise<string> {
  const digest = createHash('sha256').update(`bun ${Bun.version}\0`)
  for (const file of pipelineInputs())
    digest
      .update(`${path.relative(REPOSITORY_ROOT, file)}\0`)
      .update(await readFile(file))
      .update('\0')
  return digest.digest('hex')
}

function validateLinks(pages: DocsPage[], cache: CompiledCache) {
  const byUrl = new Map(pages.map((page) => [page.url, page]))
  const bySource = new Map(Object.values(cache.files).map((entry) => [entry.page.url, entry]))
  const rules = DOCS_REDIRECTS.map((rule) => {
    const keys: string[] = []
    const pattern = rule.source
      .split('/')
      .map((segment) => {
        const parameter = /^:(\w+)(?:\(([^)]+)\))?(\*)?$/.exec(segment)
        if (!parameter) return escapeRegExp(segment)
        keys.push(parameter[1])
        return `(${parameter[2] ?? (parameter[3] ? '.*' : '[^/]+')})`
      })
      .join('/')
    return { ...rule, keys, expression: new RegExp(`^${pattern}$`) }
  })
  const resolve = (input: string) => {
    let url = input
    for (let hop = 0; hop < 8; hop++) {
      if (byUrl.has(url)) return url
      const rule = rules.find((candidate) => candidate.expression.test(url))
      if (!rule) return url
      const match = rule.expression.exec(url)
      url = rule.destination.replace(
        /:(\w+)\*?/g,
        (_, key: string) => match?.[rule.keys.indexOf(key) + 1] ?? ''
      )
    }
    throw new Error(`Redirect cycle while resolving ${input}`)
  }
  let count = 0
  for (const [source, entry] of Object.entries(cache.files)) {
    for (const href of entry.links) {
      const url = new URL(href, `https://docs.sim.ai${entry.page.url}`)
      if (url.origin !== 'https://docs.sim.ai') continue
      if (
        url.pathname.startsWith('/api/') ||
        url.pathname.startsWith('/static/') ||
        ['/openapi.json', '/llms.txt', '/llms-full.txt'].includes(url.pathname)
      )
        continue
      const canonical = resolve(url.pathname.replace(/\.mdx?$/, '').replace(/\/$/, '') || '/')
      const page = byUrl.get(canonical)
      if (!page) throw new Error(`${source}: unresolved documentation link ${href}`)
      if (url.hash) {
        const anchor = decodeURIComponent(url.hash.slice(1))
        const legacyOperationAnchors = [
          'authorization',
          'parameters-path',
          'parameters-query',
          'parameters-header',
          'parameters-cookie',
          'request-body',
          'response-body',
          'callbacks',
        ]
        const ids = page.operation
          ? [...page.headings.map((heading) => heading.id), ...legacyOperationAnchors]
          : (bySource.get(canonical)?.ids ?? [])
        if (!ids.includes(anchor))
          throw new Error(`${source}: unresolved documentation anchor ${href}`)
      }
      count++
    }
  }
  return count
}

function lastModified(): Map<string, string> {
  const dates = new Map<string, string>()
  const git = (args: string[]) =>
    execFileSync('git', args, {
      cwd: DOCS_ROOT,
      encoding: 'utf8',
      maxBuffer: MAX_CONTENT_BYTES,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  try {
    if (git(['rev-parse', '--is-shallow-repository']) !== 'false') return dates
    const root = git(['rev-parse', '--show-toplevel'])
    let date: string | undefined
    // Rename detection reads file contents, which a blob-less partial clone (CI, Vercel) fetches
    // from the remote one batch per commit; a page's date only needs the paths each commit touched.
    for (const line of git([
      '-c',
      'core.quotepath=off',
      'log',
      '--no-renames',
      '--format=%x00%aI',
      '--name-only',
      '--',
      'content/docs',
      '*.json',
    ]).split('\n')) {
      if (line.startsWith('\0')) date = line.slice(1)
      else if (line && date && !dates.has(path.join(root, line)))
        dates.set(path.join(root, line), date)
    }
  } catch {
    logger.warn('Git history unavailable; modification dates omitted')
  }
  return dates
}

/**
 * A run cut off mid-write (a cancelled job still saves its cache disk) must leave no truncated
 * module under a name a later run would trust.
 */
async function writeAtomically(file: string, data: string) {
  await writeFile(`${file}.tmp`, data)
  await rename(`${file}.tmp`, file)
}

async function readCache(): Promise<CompiledCache> {
  try {
    return JSON.parse(await readFile(path.join(OUTPUT_ROOT, 'cache.json'), 'utf8')) as CompiledCache
  } catch {
    return { pipeline: '', files: {} }
  }
}

function validateMedia(relative: string, mediaPaths: string[]) {
  for (const media of mediaPaths)
    if (
      media.startsWith('/') &&
      !existsSync(path.join(DOCS_ROOT, 'public', decodeURIComponent(media.split(/[?#]/)[0])))
    )
      throw new Error(`${relative}: missing media ${media}`)
}

type CompiledDocument = Extract<PageCompileResponse, { result: unknown }>['result']

/** Sends one page to a worker and settles with its compiled document. */
function compileOn(worker: Worker, request: PageCompileRequest): Promise<CompiledDocument> {
  return new Promise((resolve, reject) => {
    const settle = (action: () => void) => {
      worker.off('message', onMessage).off('error', onError).off('exit', onExit)
      action()
    }
    const onMessage = (response: PageCompileResponse) =>
      settle(() =>
        'error' in response ? reject(new Error(response.error)) : resolve(response.result)
      )
    const onError = (error: Error) => settle(() => reject(error))
    const onExit = (code: number) =>
      settle(() => reject(new Error(`${request.source}: page compiler exited with ${code}`)))
    worker.on('message', onMessage).on('error', onError).on('exit', onExit)
    worker.postMessage(request)
  })
}

/**
 * Compiles pages on one worker thread per core, up to {@link MAX_COMPILE_WORKERS}. A full rebuild
 * is about a thousand pages of CPU-bound MDX parsing, which one thread takes minutes over on a busy
 * runner.
 */
async function compilePages(requests: PageCompileRequest[]): Promise<CompiledDocument[]> {
  const results: CompiledDocument[] = []
  const workers = Array.from(
    { length: Math.min(availableParallelism(), MAX_COMPILE_WORKERS, requests.length) },
    () => new Worker(COMPILE_WORKER)
  )
  let next = 0
  let compiled = 0
  try {
    await Promise.all(
      workers.map(async (worker) => {
        for (let index = next++; index < requests.length; index = next++) {
          results[index] = await compileOn(worker, requests[index])
          if (++compiled % 50 === 0) logger.info(`Compiled ${compiled} authored pages`)
        }
      })
    )
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()))
  }
  return results
}

async function generate() {
  await mkdir(path.join(OUTPUT_ROOT, 'pages'), { recursive: true })
  const pipelineHash = await pipelineFingerprint()
  const previous = await readCache()
  const cache: CompiledCache = { pipeline: pipelineHash, files: {} }
  const metadata: Record<string, NavigationMeta> = {}
  const pages: DocsPage[] = []
  const dates = lastModified()
  const pending: Array<{
    file: string
    relative: string
    sourceHash: string
    javascriptPath: string
    declarationPath: string
    url: string
    frontmatter: z.infer<typeof frontmatterSchema>
    request: PageCompileRequest
  }> = []
  /** Every authored page in source order: its reused cache entry, or its index in `pending`. */
  const authored: Array<CompiledCache['files'][string] | number> = []
  for (const file of await filesIn(CONTENT_ROOT)) {
    // Navigation keys and page URLs below assume `/`; on Windows path.relative returns `\`.
    const relative = path.relative(CONTENT_ROOT, file).split(path.sep).join('/')
    if (relative.endsWith('meta.json')) {
      const parsed = metadataSchema.safeParse(JSON.parse(await readFile(file, 'utf8')))
      if (!parsed.success) throw new Error(`${relative}: ${parsed.error.message}`)
      const directory = path.dirname(relative)
      metadata[directory === '.' ? '' : directory] = parsed.data
      continue
    }
    if (!relative.endsWith('.mdx')) continue
    const raw = await readFile(file, 'utf8')
    const sourceHash = hash(raw)
    const stem = hash(`${relative}:${sourceHash}:${pipelineHash}`).slice(0, 24)
    const javascriptPath = path.join(OUTPUT_ROOT, 'pages', `${stem}.js`)
    const declarationPath = javascriptPath.replace(/\.js$/, '.d.ts')
    const prior = previous.files[relative]
    if (
      previous.pipeline === pipelineHash &&
      prior?.hash === sourceHash &&
      existsSync(javascriptPath) &&
      existsSync(declarationPath)
    ) {
      validateMedia(relative, prior.media)
      const { lastModified: _previousDate, ...content } = prior.page
      const date = dates.get(file)
      authored.push({ ...prior, page: { ...content, ...(date ? { lastModified: date } : {}) } })
      continue
    }
    const parsed = matter(raw)
    const frontmatter = frontmatterSchema.safeParse(parsed.data)
    if (!frontmatter.success) throw new Error(`${relative}: ${frontmatter.error.message}`)
    const url = `/${relative
      .replace(/\.mdx$/, '')
      .replace(/(^|\/)index$/, '')
      .replace(/\/$/, '')}`
    const faqs = getIntegrationSeo({ url, integration: frontmatter.data.integration })?.faqs ?? []
    authored.push(pending.length)
    pending.push({
      file,
      relative,
      sourceHash,
      javascriptPath,
      declarationPath,
      url,
      frontmatter: frontmatter.data,
      request: {
        source: relative,
        body: parsed.content,
        description: frontmatter.data.description,
        faqs,
      },
    })
  }
  const compiledEntries: CompiledCache['files'][string][] = []
  const results = await compilePages(pending.map((page) => page.request))
  for (const [
    index,
    { file, relative, sourceHash, javascriptPath, declarationPath, url, frontmatter },
  ] of pending.entries()) {
    const result = results[index]
    const section = url.startsWith('/api-reference/')
      ? 'api'
      : url === '/cli' || url.startsWith('/cli/')
        ? 'cli'
        : url.startsWith('/mcp/')
          ? 'mcp'
          : 'docs'
    const markdown = `# ${frontmatter.title} (${url})\n\n${result.markdown}`
    const page: DocsPage = {
      id: url,
      url,
      slugs: url.split('/').filter(Boolean),
      ...frontmatter,
      section,
      sourcePath: relative,
      headings: result.headings,
      markdown,
      contentHash: hash(markdown),
      ...(dates.get(file) ? { lastModified: dates.get(file) } : {}),
    }
    validateMedia(relative, result.media)
    await writeAtomically(javascriptPath, result.javascript)
    await writeAtomically(
      declarationPath,
      "import type { MDXContent } from 'mdx/types'\ndeclare const Content: MDXContent\nexport default Content\n"
    )
    compiledEntries.push({
      hash: sourceHash,
      page,
      links: result.links,
      media: result.media,
      ids: result.ids,
      codeFences: result.codeFences,
    })
  }
  for (const item of authored) {
    const entry = typeof item === 'number' ? compiledEntries[item] : item
    cache.files[entry.page.sourcePath] = entry
    pages.push(entry.page)
  }
  for (const page of buildOperationPages()) {
    page.contentHash = hash(page.markdown)
    page.lastModified = dates.get(path.join(DOCS_ROOT, page.sourcePath))
    pages.push(page)
  }
  const urls = new Set<string>()
  for (const page of pages) {
    if (urls.has(page.url)) throw new Error(`${page.sourcePath}: duplicate route ${page.url}`)
    urls.add(page.url)
  }
  pages.sort((left, right) => compareStrings(left.url, right.url))
  const catalog: ContentCatalog = {
    version: 1,
    pages,
    navigation: buildNavigation(pages, metadata),
  }
  const internalLinks = validateLinks(pages, cache)
  const serialized = JSON.stringify(catalog)
  const searchIndex = JSON.stringify(buildSearchIndex(pages))
  if (Buffer.byteLength(serialized) > MAX_CONTENT_BYTES)
    throw new Error('Documentation catalog exceeds the 64 MiB build budget')
  const loaders = pages
    .filter((page) => !page.operation)
    .map((page) => {
      const modulePath = `./pages/${hash(`${page.sourcePath}:${cache.files[page.sourcePath].hash}:${pipelineHash}`).slice(0, 24)}.js`
      return `  ${JSON.stringify(page.id)}: () => import(${JSON.stringify(modulePath)}),`
    })
    .join('\n')
  const registry = `import type { MDXContent } from 'mdx/types'\nconst loaders: Record<string, () => Promise<{default: MDXContent}>> = {\n${loaders}\n}\nexport function loadPage(id: string) {\n  const load = loaders[id]\n  if (!load) throw new Error(\`Unknown authored document: \${id}\`)\n  return load()\n}\n`
  if (process.argv.includes('--verify-compatibility')) {
    const baseline = JSON.parse(
      await readFile(path.join(DOCS_ROOT, 'scripts/fixtures/content-baseline.json'), 'utf8')
    ) as {
      pages: Array<{
        url: string
        source: string
        headings: Array<{ url: string }>
        codeFences: Array<{ sha256: string }>
      }>
      operations: Array<{ urls: string[] }>
    }
    const lostRoutes = [
      ...baseline.pages.map((page) => page.url),
      ...baseline.operations.flatMap((operation) => operation.urls),
    ].filter((url) => !urls.has(url))
    const lostAnchors = baseline.pages.flatMap((old) => {
      const current = pages.find((page) => page.url === old.url)
      return old.headings
        .filter((heading) => !current?.headings.some((item) => `#${item.id}` === heading.url))
        .map((heading) => `${old.url}${heading.url}`)
    })
    const changedCodeFences = baseline.pages
      .filter(
        (page) =>
          JSON.stringify(page.codeFences.map((fence) => fence.sha256)) !==
          JSON.stringify(cache.files[page.source]?.codeFences.map((fence) => fence.sha256))
      )
      .map((page) => page.source)
    const report = {
      source: 'Canonical catalog compared with pre-migration MDX AST and specification inventory',
      authoredPages: pages.filter((page) => !page.operation).length,
      operationPages: pages.filter((page) => page.operation).length,
      totalPages: pages.length,
      catalogBytes: Buffer.byteLength(serialized),
      internalLinks,
      lostRoutes,
      lostAnchors,
      changedCodeFences,
      componentCoverage:
        'Every JSX component validated against the centrally owned component allowlist',
      routes: pages.map((page) => ({
        url: page.url,
        sourcePath: page.sourcePath,
        contentHash: page.contentHash,
        headings: page.headings.map((heading) => heading.id),
      })),
    }
    const reportPath =
      process.env.DOCS_COMPATIBILITY_REPORT_PATH ??
      path.join(DOCS_ROOT, 'test-results/compatibility.json')
    await mkdir(path.dirname(reportPath), { recursive: true })
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`)
    if (lostRoutes.length || lostAnchors.length || changedCodeFences.length)
      throw new Error(
        `Compatibility check loses ${lostRoutes.length} routes and ${lostAnchors.length} anchors or changes ${changedCodeFences.length} code examples; see ${reportPath}`
      )
  }
  await writeFullMarkdown(pages)
  for (const [name, data] of [
    ['registry.ts', registry],
    ['routes.json', JSON.stringify(pages.map((page) => page.url))],
    ['cache.json', JSON.stringify(cache)],
    ['search.json', searchIndex],
    ['search-catalog.json', JSON.stringify(buildSearchCatalog(catalog))],
    ['catalog.json', serialized],
  ]) {
    await writeAtomically(path.join(OUTPUT_ROOT, name), data)
  }
  if (process.argv.includes('--prune')) {
    const currentModules = new Set(
      Object.entries(cache.files).flatMap(([source, entry]) => {
        const stem = hash(`${source}:${entry.hash}:${pipelineHash}`).slice(0, 24)
        return [`${stem}.js`, `${stem}.d.ts`]
      })
    )
    for (const file of await readdir(path.join(OUTPUT_ROOT, 'pages')))
      if (!currentModules.has(file)) await rm(path.join(OUTPUT_ROOT, 'pages', file))
  }
  logger.info(
    `Catalog ready: ${pages.length} pages (${pending.length} recompiled), ${Buffer.byteLength(serialized)} bytes`
  )
}

if (process.argv.includes('--watch')) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let running = false
  let pending = false
  const refresh = async () => {
    if (running) {
      pending = true
      return
    }
    running = true
    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(process.execPath, [import.meta.filename], { stdio: 'inherit' })
        child.once('error', reject)
        child.once('exit', (code) =>
          code === 0 ? resolve() : reject(new Error(`Content compiler exited with ${code}`))
        )
      })
    } catch (error) {
      logger.error('Content compilation failed', error)
    } finally {
      // A compiler edit can add or drop imports, so the watched set follows the graph.
      trackPipelineFiles()
      running = false
      if (pending) {
        pending = false
        void refresh()
      }
    }
  }
  const scheduleRefresh = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      void refresh()
    }, 150)
  }
  let pipelineFiles = new Set<string>()
  const openApiSpecs = new Set<string>(OPENAPI_SPEC_FILES)
  watch(DOCS_ROOT, { recursive: true }, (_, filename) => {
    const changed = filename?.toString().replaceAll('\\', '/') ?? ''
    if (
      !changed.startsWith('content/') &&
      !changed.startsWith('lib/content/') &&
      !changed.startsWith('lib/search/') &&
      !changed.startsWith('components/workflow-preview/') &&
      !openApiSpecs.has(changed) &&
      !pipelineFiles.has(path.join(DOCS_ROOT, changed))
    )
      return
    scheduleRefresh()
  })
  // Pipeline files outside the docs tree: editors save by replacing a file, which ends a watch on
  // the file itself, so each one's folder is watched instead.
  const watchedFolders = new Set<string>()
  function trackPipelineFiles() {
    try {
      pipelineFiles = new Set(pipelineInputs())
    } catch (error) {
      logger.error('Could not resolve the content compiler inputs', error)
      return
    }
    // Any file added to patches/ is an input, so that folder refreshes on every change.
    const folders = new Set([...pipelineFiles].map((file) => path.dirname(file)))
    if (existsSync(PATCHES_ROOT)) folders.add(PATCHES_ROOT)
    for (const folder of folders) {
      if (!path.relative(DOCS_ROOT, folder).startsWith('..') || watchedFolders.has(folder)) continue
      watchedFolders.add(folder)
      watch(folder, (_, filename) => {
        if (
          filename &&
          (folder === PATCHES_ROOT || pipelineFiles.has(path.join(folder, filename.toString())))
        )
          scheduleRefresh()
      })
    }
  }
  trackPipelineFiles()
  logger.info('Watching documentation source')
  await refresh()
} else await generate()
