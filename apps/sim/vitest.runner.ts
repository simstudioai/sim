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
 * Before each file is collected this removes the globals earlier files added, restores
 * `process.env`, and resets the module registry, so every source module, the setup file, and
 * every `vi.mock` factory is evaluated again for each file, exactly as in a fresh worker. Vitest
 * already resets the mock registry and restores spies after each file; `vitest.setup.ts` hands
 * back real timers and undoes stubs left by a file's last test.
 */
export default class ModuleIsolatingRunner extends TestRunner {
  onBeforeCollect() {
    restoreGlobals()
    restoreEnv()
    vi.resetModules()
  }
}
