#!/usr/bin/env bun
/**
 * Import boundaries no type-check can see.
 *
 * 1. Packages never import from `apps/*`. Dependencies point toward shared code: a package that
 *    reaches into an app drags that app's module graph (Next.js, the block and tool registries,
 *    the executor) into every other consumer, including `apps/realtime`. Flagged, including
 *    type-only imports, re-exports, `import()` and `require()`: an `@/…` or `apps/…` specifier,
 *    an app's package name (or a subpath of it), and a relative path that resolves into
 *    `apps/`. Fix by moving the shared code into a package both sides import, or by keeping the
 *    code that needs it in the app.
 * 2. Application code (every non-test file under an `application/` folder in `apps/sim`) stays
 *    surface-neutral, so internal routes, v2, Copilot and jobs can all call the same use case:
 *    - never `next/server` or `@/app/api/**`, not even for a type;
 *    - never, at runtime, a route contract object (a `*Contract` binding from
 *      `@/lib/api/contracts`), a presenter module (`*-presenter(s)`) or a Copilot handler
 *      (`@/lib/mothership/tools/{handlers,server}/**`). Contract types, schemas and constants
 *      are shared domain vocabulary and stay allowed, as does `import type` of a Copilot
 *      context type.
 *    Fix by taking the surface fact (a cursor's route identity, a wire shape) as input from
 *    the adapter.
 * 3. `@sim/workflow-code`, `@sim/workspace-code` and the `@sim/table-cells` rules they check rows
 *    with (every non-test file under their `src`) compile untrusted source on the server, in the
 *    browser and in the CLI, so they must stay pure and must never execute code: no Node built-in
 *    (`vm`, `child_process`, `fs`, any `node:*`, even type-only), no dynamic `import()`,
 *    `import.meta` or `require`, no `.constructor` read (a function's constructor is
 *    `Function`), and no value reference to `eval`, `Function`,
 *    `Reflect` or the global object under any name (`globalThis`, `window`, `self`, `global`),
 *    which also bans computed lookups such as `globalThis[name]`. Fix by keeping I/O in
 *    the caller (the compiler takes file text as input) and interpreting the AST instead of
 *    evaluating it.
 *
 * 3. The Platform's data layer (`apps/sim/app/(product)/_lib`) never imports the product routes or
 *    components (`PRODUCT_ROUTES` in `scripts/platform-product-routes.ts`, apart from its own
 *    `_lib`, `_fixtures` and `_styles` folders), not even for a type: views and
 *    routes depend on the data layer, and a data file that reached back into them could not be read
 *    or tested without them. Fix by moving what both need under the data layer (view-model types
 *    live in `app/(product)/_lib/data/models/`), or under `lib/` when a surface the design system may not
 *    reach shares it.
 *
 * No rule has an allowlist.
 *
 * Run: `bun run check:boundaries`
 */
import { readdir, readFile } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import path from 'node:path'
import ts from '@typescript/typescript6'
import { PRODUCT_ROUTES } from './platform-product-routes'

const ROOT = path.resolve(import.meta.dir, '..')
const PACKAGES_DIR = path.join(ROOT, 'packages')
const SIM_DIR = path.join(ROOT, 'apps/sim')
const PLATFORM_LIB_DIR = path.join(SIM_DIR, 'app/(product)/_lib')
/** The Platform's product routes as an import specifier. */
const PRODUCT_ROUTES_MODULE = `@/${PRODUCT_ROUTES.replace(/\/$/, '')}`
/** The data layer's own folders inside the route group, which it may import freely. */
const DATA_LAYER_MODULES = ['_lib', '_fixtures', '_styles'].map(
  (folder) => `${PRODUCT_ROUTES_MODULE}/${folder}`
)

const TEST_FILE = /\.(test|spec|integration)\.tsx?$/

function matchesModule(specifier: string, module: string): boolean {
  return specifier === module || specifier.startsWith(`${module}/`)
}

/**
 * A relative specifier rewritten into its `@/…` form against the importing file
 * (the `apps/sim` root is `@/`), so the application rules see one spelling.
 * Bare and already-aliased specifiers, and relative ones leaving `apps/sim`,
 * come back unchanged.
 */
function aliasedSpecifier(file: string, specifier: string): string {
  if (!specifier.startsWith('.')) return specifier
  const target = path.relative(SIM_DIR, path.resolve(path.dirname(file), specifier))
  if (target.startsWith('..') || path.isAbsolute(target)) return specifier
  return target ? `@/${target.split(path.sep).join('/')}` : '@'
}

/**
 * Why an application file may not take this import edge, or `null` when it may.
 * An empty `bindings` list is an edge the compiler erases.
 */
function applicationViolation(
  specifier: string,
  bindings: readonly string[] | 'all'
): string | null {
  if (matchesModule(specifier, 'next/server') || matchesModule(specifier, '@/app/api')) {
    return `application code imports a surface module: ${specifier}`
  }
  if (bindings !== 'all' && bindings.length === 0) return null
  if (
    matchesModule(specifier, '@/lib/mothership/tools/handlers') ||
    matchesModule(specifier, '@/lib/mothership/tools/server')
  ) {
    return `application code imports a Copilot handler: ${specifier}`
  }
  if (specifier.startsWith('@/') && /(^|[/-])presenters?(\.[cm]?[jt]sx?)?$/.test(specifier)) {
    return `application code imports a presenter: ${specifier}`
  }
  if (matchesModule(specifier, '@/lib/api/contracts')) {
    const contracts =
      bindings === 'all' ? ['*'] : bindings.filter((name) => name.endsWith('Contract'))
    if (contracts.length > 0) {
      return `application code imports route contract ${contracts.join(', ')} from ${specifier}; take the surface fact as input from the adapter`
    }
  }
  return null
}

/**
 * Runtime (non-type) names an import/export declaration binds: `'all'` for a
 * namespace, default, star, empty-clause or side-effect edge, `[]` for one the compiler erases.
 */
function runtimeBindings(node: ts.ImportDeclaration | ts.ExportDeclaration): string[] | 'all' {
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause
    if (!clause) return 'all'
    if (clause.isTypeOnly) return []
    if (clause.name) return 'all'
    const named = clause.namedBindings
    if (!named) return []
    if (ts.isNamespaceImport(named) || named.elements.length === 0) return 'all'
    return named.elements
      .filter((element) => !element.isTypeOnly)
      .map((element) => (element.propertyName ?? element.name).text)
  }
  if (node.isTypeOnly) return []
  const clause = node.exportClause
  if (!clause || ts.isNamespaceExport(clause) || clause.elements.length === 0) return 'all'
  return clause.elements
    .filter((element) => !element.isTypeOnly)
    .map((element) => (element.propertyName ?? element.name).text)
}

interface ImportEdge {
  module: ts.StringLiteralLike
  /** See {@link runtimeBindings}; dynamic `import()` and `require` bind `'all'`. */
  bindings: string[] | 'all'
}

/** Every static, type-level and dynamic module reference in a file. */
function importEdges(source: ts.SourceFile): ImportEdge[] {
  const edges: ImportEdge[] = []
  function visit(node: ts.Node): void {
    let module: ts.Node | undefined
    let bindings: string[] | 'all' = 'all'
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      module = node.moduleSpecifier
      bindings = runtimeBindings(node)
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      module = node.moduleReference.expression
      if (node.isTypeOnly) bindings = []
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      module = node.argument.literal
      bindings = []
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    ) {
      module = node.arguments[0]
    }
    if (module && ts.isStringLiteralLike(module)) edges.push({ module, bindings })
    ts.forEachChild(node, visit)
  }
  visit(source)
  return edges
}

interface Offender {
  file: string
  line: number
  description: string
  snippet: string
}

/** Parses `file` and reports each import edge `violation` describes. */
async function scanImports(
  file: string,
  violation: (edge: ImportEdge) => string | null
): Promise<Offender[]> {
  const content = await readFile(file, 'utf8')
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true)
  const lines = content.split('\n')
  const offenders: Offender[] = []
  for (const edge of importEdges(source)) {
    const description = violation(edge)
    if (!description) continue
    const { line } = source.getLineAndCharacterOfPosition(edge.module.getStart(source))
    offenders.push({
      file: path.relative(ROOT, file),
      line: line + 1,
      description,
      snippet: lines[line].trim(),
    })
  }
  return offenders
}

const PURE_PACKAGES = ['workflow-code', 'workspace-code', 'table-cells'].map((name) => ({
  name: `@sim/${name}`,
  src: path.join(PACKAGES_DIR, name, 'src'),
}))
/**
 * Names that reach code execution or the host global object, which leads back to both: `eval`,
 * `Function`, the global object under each of its names, `Reflect` (`Reflect.get(globalThis, k)`)
 * and `require`.
 */
const HOST_GLOBALS = new Set([
  'eval',
  'Function',
  'globalThis',
  'window',
  'self',
  'global',
  'Reflect',
  'require',
])
/** Member names banned however they are reached: `x.constructor` is `Function` for any function. */
const HOST_MEMBERS = new Set([...HOST_GLOBALS, 'constructor'])

/**
 * The member a destructuring element reads: `constructor` in `{ constructor: F }` or
 * `{ constructor }`.
 */
function destructuredMember(node: ts.BindingElement): string | undefined {
  const key = node.propertyName ?? node.name
  if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) return key.text
  if (ts.isComputedPropertyName(key) && ts.isStringLiteralLike(key.expression)) {
    return key.expression.text
  }
  return undefined
}

/** Whether `node` names a host global as a value rather than as a key or a type. */
function isHostGlobalReference(node: ts.Identifier): boolean {
  if (!HOST_GLOBALS.has(node.text)) return false
  const parent = node.parent
  if (
    (ts.isPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent)) &&
    parent.name === node
  ) {
    return false
  }
  for (let ancestor: ts.Node = parent; !ts.isSourceFile(ancestor); ancestor = ancestor.parent) {
    if (ts.isTypeNode(ancestor)) return false
  }
  return true
}

/** Rule 3: every way a file in pure package `pkg` could reach the host or execute code. */
async function scanPurePackageFile(file: string, pkg: string): Promise<Offender[]> {
  const content = await readFile(file, 'utf8')
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true)
  const lines = content.split('\n')
  const offenders: Offender[] = []
  function report(node: ts.Node, description: string): void {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source))
    offenders.push({
      file: path.relative(ROOT, file),
      line: line + 1,
      description,
      snippet: lines[line].trim(),
    })
  }

  for (const { module } of importEdges(source)) {
    if (module.text.startsWith('node:') || isBuiltin(module.text)) {
      report(module, `${pkg} imports a Node built-in: ${module.text}`)
    }
  }
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      report(node, `${pkg} uses dynamic import()`)
    }
    if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) {
      report(node, `${pkg} uses import.meta`)
    }
    if (ts.isIdentifier(node) && isHostGlobalReference(node)) {
      report(node, `${pkg} references ${node.text}`)
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'constructor') {
      report(node, `${pkg} reads .constructor`)
    }
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const member = destructuredMember(node)
      if (member && HOST_MEMBERS.has(member)) {
        report(node, `${pkg} destructures ${member}`)
      }
    }
    if (
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      HOST_MEMBERS.has(node.argumentExpression.text)
    ) {
      report(node, `${pkg} references ${node.argumentExpression.text}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return offenders
}

/** Package dependencies point toward shared code, including type-only imports. */
function forbiddenImport(file: string, specifier: string, appNames: ReadonlySet<string>): boolean {
  if (specifier.startsWith('@/') || specifier.startsWith('apps/')) return true
  for (const name of appNames) {
    if (specifier === name || specifier.startsWith(`${name}/`)) return true
  }
  if (!specifier.startsWith('.')) return false
  const target = path.relative(ROOT, path.resolve(path.dirname(file), specifier))
  return target === 'apps' || target.startsWith(`apps${path.sep}`)
}

const SKIP_DIRS = new Set(['node_modules', 'dist', '.next', '.turbo', 'coverage'])

async function walk(dir: string, results: string[] = []): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      await walk(full, results)
    } else if (/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(entry.name)) {
      results.push(full)
    }
  }
  return results
}

/** Every file under `dir`; a directory that does not exist has none. */
async function allFiles(dir: string): Promise<string[]> {
  return walk(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
}

/** Every file under `dir` but tests. */
async function sourceFiles(dir: string): Promise<string[]> {
  return (await allFiles(dir)).filter((file) => !TEST_FILE.test(file))
}

async function main() {
  const appNames = new Set<string>()
  for (const entry of await readdir(path.join(ROOT, 'apps'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const content = await readFile(
      path.join(ROOT, 'apps', entry.name, 'package.json'),
      'utf8'
    ).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (content === null) continue
    const manifest = JSON.parse(content) as { name?: string }
    if (typeof manifest.name === 'string') appNames.add(manifest.name)
  }

  const packagesEntries = await readdir(PACKAGES_DIR, { withFileTypes: true })
  const packageDirs = packagesEntries
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(PACKAGES_DIR, entry.name))

  const offenders: Offender[] = []

  for (const dir of packageDirs) {
    for (const file of await walk(dir)) {
      offenders.push(
        ...(await scanImports(file, ({ module }) =>
          forbiddenImport(file, module.text, appNames) ? `import into apps/: ${module.text}` : null
        ))
      )
      const pure = PURE_PACKAGES.find(({ src }) => file.startsWith(`${src}${path.sep}`))
      if (pure && !TEST_FILE.test(file)) {
        offenders.push(...(await scanPurePackageFile(file, pure.name)))
      }
    }
  }

  for (const file of await walk(SIM_DIR).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })) {
    if (!path.relative(ROOT, file).split(path.sep).includes('application') || TEST_FILE.test(file))
      continue
    offenders.push(
      ...(await scanImports(file, ({ module, bindings }) =>
        applicationViolation(aliasedSpecifier(file, module.text), bindings)
      ))
    )
  }

  for (const file of await sourceFiles(PLATFORM_LIB_DIR)) {
    offenders.push(
      ...(await scanImports(file, ({ module }) => {
        const specifier = aliasedSpecifier(file, module.text)
        const dataLayer = DATA_LAYER_MODULES.some((module) => matchesModule(specifier, module))
        return matchesModule(specifier, PRODUCT_ROUTES_MODULE) && !dataLayer
          ? `app/(product)/_lib imports a route: ${specifier}`
          : null
      }))
    )
  }

  if (offenders.length === 0) {
    console.log(
      "✅ Monorepo boundaries OK: no package imports from apps/*, application code is surface-neutral, the Platform's data layer points away from its routes, and @sim/workflow-code, @sim/workspace-code and @sim/table-cells are pure"
    )
    return
  }

  console.error('❌ Monorepo boundary violations found:')
  for (const offender of offenders) {
    console.error(
      `  ${offender.file}:${offender.line} — ${offender.description}\n    ${offender.snippet}`
    )
  }
  process.exit(1)
}

void main().catch((error) => {
  console.error('Monorepo boundary check failed:', error)
  process.exit(1)
})
