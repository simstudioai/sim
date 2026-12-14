#!/usr/bin/env bun
/**
 * Guards the two Next.js boundary directives: `'use client'` imports and any
 * `'use server'` module.
 *
 * ## `'use server'`
 *
 * A single `'use server'` module anywhere in the graph flips Next's
 * `hasServerActions()` to true, which removes the early 404 for Server Action
 * requests. Next classifies a request as a Server Action from HEADERS ALONE —
 * no body inspection, no auth — so once actions exist, ANY unauthenticated
 * `POST` with `Content-Type: multipart/form-data` to ANY App Router path takes
 * the non-fetch action path, which bare-`throw`s and surfaces as an HTTP 500.
 * A trickle of such requests is enough to trip the ALB 5xx alarm. Every export
 * of a `'use server'` module is also a remotely invocable, unauthenticated
 * endpoint.
 *
 * Sim has no Server Actions — server-only modules use the `.server.ts` suffix
 * and are called directly from route handlers. If you genuinely need a Server
 * Action, remove this check deliberately and wrap every export in auth.
 *
 * ## `'use client'`
 *
 * Next.js rewrites EVERY export of a `'use client'` module into a client
 * reference in the server bundle. Server-evaluated code can only *render* such
 * an export as a component or pass it as a prop — *calling* one throws at
 * runtime ("Attempted to call X from the server but X is on the client"). The
 * crash for an object export looks like `tableKeys.list is not a function`.
 * `next build` does NOT catch this; only SSR/runtime does.
 *
 * This script flags any **value** import (not `import type`) that resolves to a
 * `'use client'` module from a server-evaluated, non-JSX surface — the places
 * that never legitimately render a client component and so only ever import a
 * client module to (illegally) call its values:
 *
 *   - `apps/sim/app/** /prefetch*.ts`      (RSC server prefetch)
 *   - `apps/sim/app/api/** /route.ts(x)`   (route handlers)
 *   - `apps/sim/triggers/**`               (trigger.dev tasks/pollers/webhooks)
 *   - `apps/sim/blocks/**`                  (block definitions — evaluated server-side)
 *
 * Fix: move the imported query-key factory / standalone fetcher / mapper /
 * constant into a non-`'use client'` module (e.g. `hooks/queries/utils/*-keys.ts`
 * or `hooks/queries/utils/fetch-*.ts`) and import it from there. See the rule in
 * `.agents/skills/react-best-practices/references/react-query.md`.
 *
 * Escape hatch: `// client-boundary-allow: <reason>` on the line directly above
 * the import (reason required). Use only for a genuinely browser-only code path.
 *
 * ## Deployment-shape flags in client code
 *
 * Client code — `stores/`, `hooks/`, `blocks/`, and any `'use client'` module or hook
 * anywhere under `app/` but `app/api`, in Platform data and shared code (`app/(product)/_lib`,
 * `app/(product)/_lib/shared`), or in legacy settings (`components/settings`, `ee`) — must not import the
 * deployment-shape flags from `env-flags`; it reads them through
 * `@/lib/core/config/deployment-shape`. The flag list is that module's own `env-flags`
 * import, so it cannot drift. A namespace import (`* as flags`) is refused outright: its reads
 * (`flags.x`, `flags['x']`, destructuring) cannot be enumerated, and named imports cover every
 * legitimate use. Reading a flag's `NEXT_PUBLIC_*` variable directly (`getEnv('NEXT_PUBLIC_X')`
 * or `env.NEXT_PUBLIC_X`) is the same read by another route, so the variables those flags are
 * built from are refused too. Same escape hatch as above. Why: CLAUDE.md "Deployment flags
 * in the browser".
 *
 * Usage:
 *   bun run scripts/check-client-boundary-imports.ts          # report
 *   bun run scripts/check-client-boundary-imports.ts --check  # CI gate (fail on any)
 */
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')

/** A lone directive statement, e.g. `'use server'` or `"use client";`. */
const DIRECTIVE_STATEMENT = /^(['"])(use [a-z-]+)\1\s*;?$/

/**
 * The directive a single source line states, e.g. `use client`, or null. Notes may sit on the same
 * line, so `//` and inline `/* *\/` comments come off before matching.
 */
function directiveOn(line: string): string | null {
  const statement = line
    .replace(/\/\*.*?\*\//g, '')
    .replace(/\/\/.*$/, '')
    .trim()
  return DIRECTIVE_STATEMENT.exec(statement)?.[2] ?? null
}

/**
 * Comments and whitespace ahead of a module's first statement. Each piece matches one way only
 * (a line comment runs to its line terminator, a block comment cannot contain `*\/`), so it never
 * backtracks.
 */
const LEADING_COMMENTS =
  /^(?:\s|\/\/[^\n\r\u2028\u2029]*(?=[\n\r\u2028\u2029]|$)|\/\*(?:[^*]|\*(?!\/))*\*\/)*/

/**
 * The module's leading directive prologue, if any. A directive must be the first statement;
 * comments and blank lines may precede it.
 */
function leadingDirective(content: string): string | null {
  return directiveOn(content.replace(LEADING_COMMENTS, '').split('\n', 1)[0])
}
const APP_DIR = path.join(ROOT, 'apps/sim')
/** Everything Next compiles into the app's module graph. */
const DIRECTIVE_SCAN_DIRS = [path.join(ROOT, 'apps'), path.join(ROOT, 'packages')]

/** Server-evaluated, non-JSX surfaces. A file matches if its path passes one. */
function isServerSurface(rel: string): boolean {
  if (/(^|\/)prefetch[^/]*\.ts$/.test(rel)) return true
  if (/^app\/api\/.+\/route\.tsx?$/.test(rel)) return true
  if (/^triggers\//.test(rel)) return true
  if (/^blocks\//.test(rel)) return true
  return false
}

const ENV_FLAGS_MODULE = path.join(APP_DIR, 'lib/core/config/env-flags.ts')
const DEPLOYMENT_SHAPE_MODULE = path.join(APP_DIR, 'lib/core/config/deployment-shape.ts')

/**
 * Client modules that read a deployment-shape flag from env-flags since before the rule covered all
 * of `app/`, as `file:flag`. Shrink-only: move one to `useDeploymentShape()` and delete its entry;
 * an entry that no longer matches fails, so the list cannot hide a new read.
 */
const DEPLOYMENT_SHAPE_BASELINE: ReadonlySet<string> = new Set([
  'app/(auth)/components/sso-login-button.tsx:isSsoEnabled',
  'app/(auth)/login/login-form.tsx:isSsoEnabled',
  'app/(auth)/signup/signup-form.tsx:isSsoEnabled',
])

/** Splits found `file:flag` reads into those the baseline does not hold and its stale entries. */
export function ratchetDeploymentShape(found: readonly string[], baseline: ReadonlySet<string>) {
  return {
    fresh: found.filter((read) => !baseline.has(read)),
    stale: [...baseline].filter((read) => !found.includes(read)),
  }
}

/** Surfaces whose shell seeds the server-resolved deployment shape (paths relative to apps/sim). */
export function isDeploymentShapeSurface(rel: string): boolean {
  return /^(?:app\/(?!api\/)|(?:components\/settings|ee)\/)/.test(rel)
}

/**
 * Client code bound by the deployment-shape rule: client-only directories by path, and
 * `'use client'` modules or hooks (a `hooks/` folder or `use-*` file) inside a surface.
 */
async function isDeploymentShapeClient(rel: string, absFile: string): Promise<boolean> {
  if (/\.(?:test|spec|integration)\.tsx?$/.test(rel)) return false
  if (/^(?:stores|hooks|blocks)\//.test(rel)) return true
  if (!isDeploymentShapeSurface(rel)) return false
  // `use-cases.ts` names an application layer, not a hook.
  return /(?:^|\/)(?:hooks\/|use-(?!cases?\.)[^/]+\.tsx?$)/.test(rel) || isUseClientModule(absFile)
}

/**
 * The `NEXT_PUBLIC_*` variables the given env-flags exports are built from, read off each
 * `export const` statement (up to the next blank line).
 */
export function shapeEnvVariables(envFlagsSource: string, flags: ReadonlySet<string>): string[] {
  const variables = new Set<string>()
  for (const match of envFlagsSource.matchAll(
    /^export const (\w+)\b([\s\S]*?)(?=\n\s*\n|(?![\s\S]))/gm
  )) {
    if (!flags.has(match[1])) continue
    for (const variable of match[2].matchAll(/NEXT_PUBLIC_[A-Z0-9_]+/g)) variables.add(variable[0])
  }
  return [...variables]
}

/** The named members an import clause brings in. */
function namedImports(clause: string): string[] {
  if (!clause.includes('{')) return []
  return clause
    .slice(clause.indexOf('{') + 1, clause.lastIndexOf('}'))
    .split(',')
    .map((member) => member.trim().split(/\s+as\s+/)[0])
    .filter(Boolean)
}

const SOURCE_EXTENSIONS = ['.ts', '.tsx']
const ALLOW_DIRECTIVE = 'client-boundary-allow'
const sourceCache = new Map<string, string>()

async function readSource(file: string): Promise<string> {
  const cached = sourceCache.get(file)
  if (cached !== undefined) return cached
  const source = await readFile(file, 'utf8')
  sourceCache.set(file, source)
  return source
}

async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = []
  let entries: Awaited<ReturnType<typeof readdir>>
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.next') continue
      out.push(...(await listFiles(full)))
    } else if (SOURCE_EXTENSIONS.includes(path.extname(entry.name))) {
      out.push(full)
    }
  }
  return out
}

const useClientCache = new Map<string, boolean>()

async function isUseClientModule(absFile: string): Promise<boolean> {
  const cached = useClientCache.get(absFile)
  if (cached !== undefined) return cached
  let isClient = false
  try {
    isClient = leadingDirective(await readSource(absFile)) === 'use client'
  } catch {}
  useClientCache.set(absFile, isClient)
  return isClient
}

/**
 * Locations declaring `'use server'` — module prologue or inline in a function
 * body. Either form registers Server Actions app-wide.
 */
async function findUseServerDirectives(files: readonly string[]): Promise<string[]> {
  const found: string[] = []
  for (const absFile of files) {
    const lines = (await readSource(absFile)).split('\n')
    for (let i = 0; i < lines.length; i++) {
      if (directiveOn(lines[i]) === 'use server') {
        found.push(`${path.relative(ROOT, absFile)}:${i + 1}`)
      }
    }
  }
  return found
}

/** Resolve an import specifier to an absolute source file, or null if external/unresolved. */
function resolveSpecifier(
  spec: string,
  fromFile: string,
  sourceFiles: ReadonlySet<string>
): string | null {
  let base: string
  if (spec.startsWith('@/')) {
    base = path.join(APP_DIR, spec.slice(2))
  } else if (spec.startsWith('./') || spec.startsWith('../')) {
    base = path.resolve(path.dirname(fromFile), spec)
  } else {
    return null // external package
  }
  const candidates = [
    base,
    ...SOURCE_EXTENSIONS.map((ext) => base + ext),
    ...SOURCE_EXTENSIONS.map((ext) => path.join(base, `index${ext}`)),
  ]
  for (const candidate of candidates) {
    if (!SOURCE_EXTENSIONS.includes(path.extname(candidate))) continue
    if (sourceFiles.has(candidate)) return candidate
  }
  return null
}

interface ImportInfo {
  line: number
  specifier: string
  clause: string
}

/** Parse `import ... from '...'` statements, skipping side-effect-only imports. */
function parseImports(content: string): ImportInfo[] {
  const lines = content.split('\n')
  const imports: ImportInfo[] = []
  const re = /^\s*import\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*import\b/.test(lines[i]) || /^\s*import\s*['"(]/.test(lines[i])) continue
    // Join through the `from` line so a long multi-line clause is captured whole.
    let end = i
    while (end < lines.length - 1 && !/\bfrom\s+['"]/.test(lines[end])) end++
    const block = lines.slice(i, end + 1).join('\n')
    const match = re.exec(block)
    if (!match) continue
    imports.push({ line: i + 1, clause: match[1], specifier: match[2] })
  }
  return imports
}

/** True when the import brings in at least one runtime VALUE (not purely types). */
function importsAValue(clause: string): boolean {
  const trimmed = clause.trim()
  if (trimmed.startsWith('type ')) return false // `import type { ... }` / `import type X`
  const braceStart = trimmed.indexOf('{')
  // A default or namespace binding outside the braces is always a value.
  const beforeBrace = braceStart === -1 ? trimmed : trimmed.slice(0, braceStart)
  if (beforeBrace.replace(/[,\s]/g, '').length > 0) return true
  if (braceStart === -1) return true
  const inner = trimmed.slice(braceStart + 1, trimmed.lastIndexOf('}'))
  // A named import is a value unless every member is `type`-prefixed.
  return inner
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .some((member) => !member.startsWith('type '))
}

function hasAllowDirective(content: string, importLine: number): boolean {
  const lines = content.split('\n')
  for (let i = importLine - 2; i >= 0 && i >= importLine - 5; i--) {
    const line = lines[i]?.trim() ?? ''
    if (line === '' || line.startsWith('//') || line.startsWith('*') || line.startsWith('/*')) {
      if (line.includes(ALLOW_DIRECTIVE)) {
        const reason =
          line
            .split(ALLOW_DIRECTIVE)[1]
            ?.replace(/^[:\s]+/, '')
            .trim() ?? ''
        return reason.length > 0
      }
      continue
    }
    break
  }
  return false
}

interface Violation {
  file: string
  line: number
  specifier: string
}

async function main() {
  const checkMode = process.argv.includes('--check')
  let failed = false

  const allFiles: string[] = []
  for (const dir of DIRECTIVE_SCAN_DIRS) {
    allFiles.push(...(await listFiles(dir)))
  }
  const sourceFiles = new Set(allFiles)
  const serverDirectives = await findUseServerDirectives(allFiles)
  if (serverDirectives.length === 0) {
    console.log("✓ No 'use server' directives (Server Actions stay disabled).")
  } else {
    failed = true
    console.error(
      `\n✗ ${serverDirectives.length} 'use server' directive(s) found.\n` +
        `  These enable Next's Server Action handling app-wide, which turns any unauthenticated\n` +
        `  multipart/form-data POST to any App Router path into a 500, and exposes every export\n` +
        `  as an unauthenticated endpoint. Use a '.server.ts' module called from a route handler.\n`
    )
    for (const location of serverDirectives) console.error(`  ${location}`)
  }

  const violations: Violation[] = []

  for (const absFile of allFiles) {
    if (!absFile.startsWith(`${APP_DIR}${path.sep}`)) continue
    const rel = path.relative(APP_DIR, absFile)
    if (!isServerSurface(rel)) continue
    // A server file that is itself `'use client'` is a client component — out of scope.
    if (await isUseClientModule(absFile)) continue

    const content = await readSource(absFile)
    for (const imp of parseImports(content)) {
      if (!importsAValue(imp.clause)) continue
      const resolved = resolveSpecifier(imp.specifier, absFile, sourceFiles)
      if (!resolved) continue
      if (!(await isUseClientModule(resolved))) continue
      if (hasAllowDirective(content, imp.line)) continue
      violations.push({ file: rel, line: imp.line, specifier: imp.specifier })
    }
  }

  if (violations.length === 0) {
    console.log(
      "✓ Client-boundary import check passed (no server file imports a value from a 'use client' module)."
    )
  } else {
    failed = true
    console.error(
      `\n✗ ${violations.length} server file(s) import a runtime value from a 'use client' module.\n` +
        `  On the server these resolve to client-reference stubs and throw when called (e.g. 'X.list is not a function').\n` +
        `  Move the imported factory/fetcher/constant into a non-'use client' module (hooks/queries/utils/*-keys.ts or fetch-*.ts).\n` +
        `  See .agents/skills/react-best-practices/references/react-query.md. Escape hatch: // ${ALLOW_DIRECTIVE}: <reason> above the import.\n`
    )
    for (const v of violations) {
      console.error(`  ${v.file}:${v.line}  imports from '${v.specifier}'`)
    }
  }

  const shapeFlags = new Set(
    parseImports(await readSource(DEPLOYMENT_SHAPE_MODULE))
      .filter(
        (imp) =>
          resolveSpecifier(imp.specifier, DEPLOYMENT_SHAPE_MODULE, sourceFiles) === ENV_FLAGS_MODULE
      )
      .flatMap((imp) => namedImports(imp.clause))
  )
  if (shapeFlags.size === 0) {
    throw new Error(
      `${DEPLOYMENT_SHAPE_MODULE} no longer imports from env-flags; update this check`
    )
  }
  const shapeVariables = shapeEnvVariables(await readSource(ENV_FLAGS_MODULE), shapeFlags)
  const shapeViolations: Array<Violation & { flags: string[] }> = []
  for (const absFile of allFiles) {
    if (!absFile.startsWith(`${APP_DIR}${path.sep}`)) continue
    const rel = path.relative(APP_DIR, absFile)
    if (!(await isDeploymentShapeClient(rel, absFile))) continue
    const content = await readSource(absFile)
    for (const imp of parseImports(content)) {
      if (!importsAValue(imp.clause)) continue
      if (resolveSpecifier(imp.specifier, absFile, sourceFiles) !== ENV_FLAGS_MODULE) continue
      const flags = /\*\s*as\s/.test(imp.clause)
        ? [imp.clause.trim()]
        : namedImports(imp.clause).filter((name) => shapeFlags.has(name))
      if (flags.length === 0 || hasAllowDirective(content, imp.line)) continue
      shapeViolations.push({ file: rel, line: imp.line, specifier: imp.specifier, flags })
    }
    const lines = content.split('\n')
    lines.forEach((text, index) => {
      const variables = shapeVariables.filter((variable) =>
        new RegExp(`getEnv\\(\\s*['"\`]${variable}['"\`]|\\benv\\.${variable}\\b`).test(text)
      )
      if (variables.length === 0 || hasAllowDirective(content, index + 1)) return
      shapeViolations.push({ file: rel, line: index + 1, specifier: 'env', flags: variables })
    })
  }

  const { fresh, stale } = ratchetDeploymentShape(
    shapeViolations.flatMap((v) => v.flags.map((flag) => `${v.file}:${flag}`)),
    DEPLOYMENT_SHAPE_BASELINE
  )
  const freshViolations = shapeViolations.filter((v) =>
    v.flags.some((flag) => fresh.includes(`${v.file}:${flag}`))
  )
  if (freshViolations.length === 0 && stale.length === 0) {
    console.log('✓ No client code reads deployment-shape flags from env-flags.')
  }
  if (freshViolations.length > 0) {
    failed = true
    console.error(
      `\n✗ ${freshViolations.length} client module(s) read deployment-shape flags from env-flags.\n` +
        `  Read them via useDeploymentShape() (components) or getDeploymentShape() (helpers) from @/lib/core/config/deployment-shape;\n` +
        `  import any other env-flags export by name, never as a namespace.\n`
    )
    for (const v of freshViolations) {
      console.error(`  ${v.file}:${v.line}  imports ${v.flags.join(', ')} from '${v.specifier}'`)
    }
  }
  if (stale.length > 0) {
    failed = true
    console.error(
      `\n✗ DEPLOYMENT_SHAPE_BASELINE holds reads that are gone; delete them:\n${stale.map((read) => `  ${read}`).join('\n')}`
    )
  }

  if (failed && checkMode) process.exit(1)
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
