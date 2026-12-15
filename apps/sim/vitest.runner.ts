import { AsyncLocalStorage } from 'node:async_hooks'
import { context, diag, metrics, propagation, trace } from '@opentelemetry/api'
import { TestRunner, vi } from 'vitest'

/**
 * Globals that `node_modules` packages create once, when they are first imported. Those packages
 * stay cached in a reused worker and are never evaluated again, so removing their globals would
 * break them for every later file (Prism language components read `Prism`, pdf.js reads its worker
 * and canvas polyfills, zod/nuqs/PostHog share state across their entry points through them).
 */
const PACKAGE_GLOBALS = new Set([
  '__ $YJS$ __',
  '__core-js_shared__',
  '__NuqsAdapterContext',
  '__POSTHOG_REACT_SHARED_STATE__',
  '__PosthogExtensions__',
  '__zod_globalRegistry',
  '_pdfjsTestingUtils',
  'AsyncLocalStorage',
  'awslambda',
  'DOMMatrix',
  'ImageData',
  'nanostoresGlobal',
  'Path2D',
  'pdfjsLib',
  'pdfjsWorker',
  'Prism',
])

/** tslib's helpers (`__awaiter`, `__extends`, …), installed on the global by its CommonJS build. */
const TSLIB_HELPER = /^__[a-z][A-Za-z]*$/

/** Vitest's own worker state, some of which it installs after the first file starts. */
const VITEST_GLOBAL = /^__vitest/i

/** App state kept under `Symbol.for('sim.…')` keys, such as the Trigger.dev in-run marker. */
const APP_SYMBOL_PREFIX = 'sim.'

const BASELINE = Symbol.for('vitest-runner.globals-baseline')

type GlobalsWithBaseline = typeof globalThis & {
  [BASELINE]?: Map<string | symbol, PropertyDescriptor>
}

function isAppSymbol(key: symbol): boolean {
  return Symbol.keyFor(key)?.startsWith(APP_SYMBOL_PREFIX) ?? false
}

function isSameDescriptor(a: PropertyDescriptor, b: PropertyDescriptor): boolean {
  return a.value === b.value && a.get === b.get && a.set === b.set && a.writable === b.writable
}

/**
 * Hands each file the worker's globals as they were before its first file, kept under a
 * worker-local symbol so the baseline survives the module reset:
 * - deletes globals a previous file added: singletons app modules keep on `globalThis`
 *   (`globalThis._x ??= …` and `Symbol.for('sim.…')` keys), the jsdom `window`/`document` the
 *   collab-doc converter installs under Node, and anything a test assigned directly;
 * - puts back any original a previous file replaced without a tracked stub (`global.fetch = …`).
 */
function restoreGlobals() {
  const scope = globalThis as GlobalsWithBaseline
  const baseline = scope[BASELINE]
  if (!baseline) {
    const snapshot = new Map<string | symbol, PropertyDescriptor>()
    for (const key of Reflect.ownKeys(globalThis)) {
      const descriptor = Reflect.getOwnPropertyDescriptor(globalThis, key)
      if (descriptor) snapshot.set(key, descriptor)
    }
    scope[BASELINE] = snapshot
    return
  }
  for (const key of Reflect.ownKeys(globalThis)) {
    if (key === BASELINE || baseline.has(key)) continue
    const added =
      typeof key === 'symbol'
        ? isAppSymbol(key)
        : !PACKAGE_GLOBALS.has(key) && !TSLIB_HELPER.test(key) && !VITEST_GLOBAL.test(key)
    if (added) Reflect.deleteProperty(globalThis, key)
  }
  for (const [key, original] of baseline) {
    if (typeof key === 'string' && VITEST_GLOBAL.test(key)) continue
    const current = Reflect.getOwnPropertyDescriptor(globalThis, key)
    if (current && isSameDescriptor(current, original)) continue
    if (!current || current.configurable) Reflect.defineProperty(globalThis, key, original)
    else if (current.writable) Reflect.set(globalThis, key, original.value)
  }
}

const LATE_IMPORT_GUARD = Symbol.for('vitest-runner.late-import-guard')

/** One run of one test file; identity, not the path, tells two runs of the same file apart. */
interface FileRun {
  file: string
}

interface LateImportGuard {
  /** The file run whose collection, hooks or tests started the current async work. */
  owner: AsyncLocalStorage<FileRun>
  /** The file run in progress, or `undefined` between files. */
  current?: FileRun
}

type ModuleRequest = (url: string, ...rest: unknown[]) => Promise<unknown>

/**
 * The steps of every static, dynamic and mocked import: look the module up, resolve its mock, then
 * evaluate it (`_cachedRequest`, where the module's promise is cached).
 */
const IMPORT_STEPS = ['cachedModule', 'cachedRequest', '_cachedRequest'] as const

type GuardedModuleRunner = Record<(typeof IMPORT_STEPS)[number], ModuleRequest> & {
  [LATE_IMPORT_GUARD]?: true
}

type GlobalsWithLateImportGuard = typeof globalThis & {
  [LATE_IMPORT_GUARD]?: LateImportGuard
  __vitest_mocker__?: { moduleRunner?: Partial<GuardedModuleRunner> }
}

/**
 * Refuses an import started by work a file left running after its last test: a timer it never
 * cleared, a promise it never awaited. Between files such an import would evaluate real modules
 * with no mocks at all; once the next file starts, it resolves against that file's `vi.mock`
 * factories while the file is still loading its own imports, so a factory runs before the import
 * it returns is initialised (`Cannot access '__vi_import_N__' before initialization`), every module
 * on the way caches that failure, and the next file fails to load although nothing in it is wrong.
 * Every step of an import checks, since one can start while the leaking file is still running and
 * continue after it ends, so the leftover work's import fails instead. A file finishes after its
 * `afterAll` hooks. The failure reaches only the leftover work: a test sees it as an unhandled
 * rejection naming the file, unless that work catches its own errors. Ownership follows async
 * context, so a listener a finished file left on a long-lived emitter runs as whichever file
 * emits, and is not caught.
 *
 * The state lives on a worker-local symbol, like the baselines above, so it does not depend on how
 * often Vitest loads this module. The worker's module runner is internal to Vitest and reached
 * through its `__vitest_mocker__` global; a Vitest upgrade that moves it or renames a step fails
 * here, so the guard cannot silently stop working.
 */
function guardLateImports(): LateImportGuard {
  const scope = globalThis as GlobalsWithLateImportGuard
  const guard = (scope[LATE_IMPORT_GUARD] ??= { owner: new AsyncLocalStorage<FileRun>() })
  const runner = scope.__vitest_mocker__?.moduleRunner
  if (runner?.[LATE_IMPORT_GUARD]) return guard
  if (!runner || IMPORT_STEPS.some((step) => typeof runner[step] !== 'function')) {
    throw new Error(
      `vitest.runner.ts: the module runner no longer exposes ${IMPORT_STEPS.join(', ')}; update guardLateImports for this Vitest version.`
    )
  }
  runner[LATE_IMPORT_GUARD] = true
  for (const step of IMPORT_STEPS) {
    const original = (runner[step] as ModuleRequest).bind(runner)
    runner[step] = (url, ...rest) => {
      const owner = guard.owner.getStore()
      if (owner !== undefined && owner !== guard.current) {
        const now = guard.current ? `while ${guard.current.file} was running` : 'between files'
        return Promise.reject(
          new Error(
            `${owner.file} imported ${url} after it finished, ${now}. Await or stop that work before the file ends.`
          )
        )
      }
      return original(url, ...rest)
    }
  }
  return guard
}

const ENV_BASELINE = Symbol.for('vitest-runner.env-baseline')

type ProcessWithEnvBaseline = NodeJS.Process & {
  [ENV_BASELINE]?: { env: NodeJS.ProcessEnv; values: NodeJS.ProcessEnv }
}

/**
 * Hands each file the worker's `process.env` as it was before its first file. `vi.unstubAllEnvs`
 * only reverts `vi.stubEnv`, so this undoes direct writes, deletes, and `process.env = {...}`
 * swaps a previous file made.
 */
function restoreEnv() {
  const scope = process as ProcessWithEnvBaseline
  const baseline = scope[ENV_BASELINE]
  if (!baseline) {
    scope[ENV_BASELINE] = { env: process.env, values: { ...process.env } }
    return
  }
  process.env = baseline.env
  for (const key of Object.keys(process.env)) {
    if (!Object.hasOwn(baseline.values, key)) delete process.env[key]
  }
  for (const [key, value] of Object.entries(baseline.values)) {
    if (process.env[key] !== value) process.env[key] = value
  }
}

/**
 * Unregisters the OpenTelemetry API globals an earlier file registered. `@opentelemetry/api` stays
 * cached in a reused worker and refuses to replace a registered global, so a later file that
 * registers its own tracer provider would otherwise record nothing.
 */
function resetOpenTelemetry() {
  trace.disable()
  context.disable()
  propagation.disable()
  metrics.disable()
  diag.disable()
}

/**
 * Unit-test runner for `isolate: false`: workers are reused across test files, modules and app
 * globals are not.
 *
 * With `isolate: true` Vitest starts a fresh worker for every file, so each file pays the worker
 * spawn, the environment, and a cold import of every `node_modules` dependency it reaches (React,
 * zod, drizzle, Next…). Reusing the worker keeps Node's own cache of those external modules. On
 * its own, though, `isolate: false` also shares every evaluated source module and every global
 * between files, so a module imported under one file's `vi.mock` factories would leak into the
 * next file.
 *
 * Before each file is collected this removes the globals earlier files added, unregisters the
 * OpenTelemetry globals they registered, restores `process.env`, and resets the module registry,
 * so every source module, the setup file, and every `vi.mock` factory is evaluated again for each
 * file, exactly as in a fresh worker. It also marks the file as the owner of the async work it
 * starts, so `guardLateImports` can refuse an import that the file's leftover work makes once it
 * has finished. Vitest already resets the mock registry and restores spies after each file;
 * `vitest.setup.ts` hands back real timers and undoes stubs left by a file's last test.
 */
export default class ModuleIsolatingRunner extends TestRunner {
  onBeforeCollect(paths: string[]) {
    const guard = guardLateImports()
    guard.current = { file: paths.join(', ') }
    guard.owner.enterWith(guard.current)
    restoreGlobals()
    restoreEnv()
    resetOpenTelemetry()
    vi.resetModules()
  }

  onAfterRunFiles(files: Parameters<TestRunner['onAfterRunFiles']>[0]) {
    super.onAfterRunFiles(files)
    guardLateImports().current = undefined
  }
}
