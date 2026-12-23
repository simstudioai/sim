#!/usr/bin/env bun
/**
 * Ratchets written source conventions that no other check enforces, file by file, so an agent
 * copying a nearby violation gets a failing check instead of a precedent.
 *
 * - `relative-import` (`.claude/rules/sim-imports.md`): an `apps/sim` module imports, re-exports,
 *   dynamically imports or `require`s a relative path. The one exception is a barrel `index.ts(x)`
 *   re-exporting from inside its own folder, written either as `export { X } from './x'` or as an
 *   import whose every binding the barrel then exports (`export { X }`, or renamed with
 *   `export const Y = X`). A path that leaves the folder (`../x`,
 *   `./../x`), a side-effect import, and an import the barrel keeps for itself are all flagged.
 *   A Mothership contract copy in `lib/mothership/generated/` is exempt: its imports mirror the
 *   worker source it is synced from, except the imports `contracts:sync` rewrites to Sim's own
 *   contract sources, so it cannot use the app's aliases.
 * - `text-size-literal` (`.claude/rules/sim-styling.md` "Tailwind" 3): an `apps/sim` string or
 *   template literal sets type size with `text-[Npx]` where the documented text scale has a token
 *   for that size (`text-[13px]` → `text-control`). The literal also drops the token's line-height.
 *   Sizes the scale does not cover (display headings such as `text-[32px]`) are a design-system
 *   gap, not a rename, so they are not counted. Comments are not code and are not counted.
 * - `static-inline-style` (`sim-styling.md` "Tailwind" 1): a JSX `style={{ … }}` whose every
 *   property is a literal that is not a CSS variable, so the whole object could be classes. A
 *   style with any dynamic value, spread, computed key or custom property is left alone, and so is
 *   a file that renders without the Tailwind stylesheet (react-email templates, `next/og` images).
 * - `api-db-import` (CLAUDE.md "Application Operation Boundary"): a module under `app/api/`
 *   imports a value from `@sim/db`. Surface adapters never query protected data; the query belongs
 *   in an application use case or manager. Type-only imports are allowed.
 * - `bare-route-handler` (CLAUDE.md "API Contracts and Routes"): an `app/api/**` `route.ts` HTTP
 *   verb export is a handler body written in the route file — a function declaration, a function
 *   expression, an async or block-bodied arrow, or an expression arrow that does not delegate to a
 *   wrapped handler — directly or through a local alias. Allowed: the result of a call (a route
 *   builder, `withRouteHandler`, or a factory that composes them in another module), an alias or
 *   member of such a result, and a synchronous expression arrow that delegates to one, such as
 *   `(req, ctx) => withSpan(…, () => handler(req, ctx))`. Whether a factory in another module
 *   applies `withRouteHandler` is that module's concern; this rule only sees the route file.
 * - `log-message-tag` (CLAUDE.md "Logging"): a `@sim/logger` message opens with an interpolated tag
 *   (`[${requestId}] Started`, also after static tags such as `[Cascade] [${id}]`) or interpolates a
 *   request id anywhere (`Polling failed (${requestId})`). Correlation ids belong in metadata, where
 *   queries can filter on them, and a message whose text varies per request cannot be grouped. The
 *   request context already stamps `requestId` on every line inside `withRouteHandler` and the
 *   background tasks that bind one; elsewhere pass it as a field. A bracketed list mid-message
 *   (`columns [${ids.join(', ')}]`) is not a tag. Unlike the rules above, this one covers every
 *   `apps/*` and `packages/*` module that imports `@sim/logger`, not only `apps/sim`.
 * - `lru-cache-ceiling` (`.claude/rules/sim-caching.md`): a `new LRUCache(…)` in any `apps/*` or
 *   `packages/*` module whose options object does not set `max` or `maxSize` as its own literal
 *   key. `ttl` alone does not bound memory: an expired entry lingers until its key is touched or a
 *   ceiling evicts it. Options passed as a variable or only through a spread cannot be shown to
 *   carry a ceiling, so they count too.
 * - `v2-raw-response` (`.agents/skills/v2-api-conventions`): a module under `app/api/v2/` builds a
 *   response with `NextResponse.json(…)`, `Response.json(…)` or `new NextResponse(…)`. The helpers
 *   in `app/api/v2/lib/response.ts` (`v2Data`, `v2Error`, `v2NoContent`, …) are the only things
 *   that build a v2 response, because they also set the `Cache-Control: private, no-store` every
 *   authed per-caller v2 response needs and give errors their one envelope. That file is exempt.
 *   A streamed body (`new Response(stream, …)`) is not a JSON envelope and is not counted.
 * - `non-barrel-reexport` (`.claude/rules/sim-imports.md` "No Re-exports"): an `apps/sim` module
 *   that is not a barrel `index.ts(x)` re-exports with `export … from '…'` or `export * from`.
 *   A second name for a symbol lets callers import it from a file that does not declare it, so
 *   import it from where it is declared instead.
 * - `route-audit` (CLAUDE.md "Application Operation Boundary"): a module under `app/api/` (a
 *   `route.ts` or a helper beside it) calls `recordAudit(…)`. Semantic audit belongs to the
 *   application use case that performs the mutation, so every surface (internal API, v2, Copilot)
 *   records it the same way.
 * - `ascii-ellipsis` (`.claude/rules/sim-ui-copy.md`): a string, template or JSX text literal in an
 *   `apps/sim` UI module (`app/` outside `app/api/`, `components/`, `ee/` outside a feature's server
 *   folders) writes three dots where the copy means `…`: dots that trail a word (`Loading...`) or
 *   open an interpolation. Dots that run into a name or a bracket (`...rest`, `[...a]`)
 *   are spread or rest syntax, and dots inside a sample's quotes, brackets, path or token (`"..."`,
 *   `{ ... }`, `https://...`) are placeholders; neither is counted.
 * - `workspace-query-fanout` (`.claude/rules/sim-react-performance.md` "One request per org, not per
 *   workspace"): an `apps/sim` module calls `useQueries` or `useSuspenseQueries` with `queries`
 *   mapped inline over a workspace roster (`workspaces`, `(workspaceIds ?? [])`,
 *   `orgWorkspaces.filter(…)`), so it sends one request per workspace. The rule keys on the list's
 *   name, so a picked subset named that way counts too; a hoisted array, or a workspace-id list
 *   named otherwise, is left to review.
 * - `inline-props` (`.claude/rules/sim-components.md`, `sim-hooks.md` "Props interface required"):
 *   an `apps/sim` component (a PascalCase function in a `.tsx` file) or hook (`use*`) types its
 *   first parameter with an inline object type (`({ id }: { id: string })`) instead of a named
 *   `…Props` interface or type. Review bots flag every new one, so it fails here first.
 *
 * Existing hits are counted per rule and file in `scripts/check-source-conventions.baseline.json`.
 * A file whose count rises, or that gains its first hit, fails. A count that drops also fails until
 * the baseline is rewritten, so the baseline only shrinks and a fix cannot be spent on a new hit in
 * the same file. Regenerate after removing hits: `bun run scripts/check-source-conventions.ts --update`.
 * A rule added to this file later is admitted once with `--update --init-rule <rule>` (repeat the
 * flag to admit several), which only works while the baseline has no entry for that rule at all.
 *
 * Run: `bun run check:source-conventions`
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from '@babel/parser'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BASELINE = path.join(ROOT, 'scripts/check-source-conventions.baseline.json')

const RULES = [
  'relative-import',
  'text-size-literal',
  'static-inline-style',
  'api-db-import',
  'bare-route-handler',
  'log-message-tag',
  'lru-cache-ceiling',
  'v2-raw-response',
  'non-barrel-reexport',
  'route-audit',
  'workspace-query-fanout',
  'inline-props',
  'ascii-ellipsis',
] as const

export type Rule = (typeof RULES)[number]
type Counts = Record<string, number>
export type Baseline = Partial<Record<Rule, Counts>>
export type CurrentCounts = Record<Rule, Counts>

interface Violation {
  rule: Rule
  file: string
  line: number
  detail: string
}

export interface CountChange {
  rule: Rule
  file: string
  count: number
  allowed: number
}

const HOW_TO_FIX: Record<Rule, string> = {
  'relative-import':
    'Import by absolute path (`@/…` or the `@sim/*` package); only a barrel index.ts may re-export its own folder relatively (.claude/rules/sim-imports.md).',
  'text-size-literal':
    'Replace the literal with the token named on each line; type size is always a named token (.claude/rules/sim-styling.md "Text Scale").',
  'static-inline-style':
    'Every value in this style object is static: replace it with Tailwind classes (on an SVG element, its presentation attribute, e.g. `stopColor=`). Inline `style` is only for a genuinely dynamic value or a CSS variable (.claude/rules/sim-styling.md "Tailwind" 1).',
  'api-db-import':
    'Move the query into an application use case or manager and call it from the route; surface adapters never query protected data (CLAUDE.md "Application Operation Boundary"). Type-only imports are fine.',
  'bare-route-handler':
    'Export the verb as the result of a shared route builder (`defineInternalJsonRoute`, `defineV2JsonRoute`, …) or `withRouteHandler`, never a bare handler function (CLAUDE.md "API Contracts and Routes").',
  'log-message-tag':
    'Keep the message static and move the id into metadata: `logger.info(\'Started\', { requestId })`. Inside `withRouteHandler`, a `generateRequestId()` id is already on every line, so drop it (CLAUDE.md "Logging").',
  'lru-cache-ceiling':
    'Set `max` (or `maxSize` with `sizeCalculation`) as a literal key of the options object; `ttl` alone does not bound memory (.claude/rules/sim-caching.md).',
  'v2-raw-response':
    'Return a helper from `@/app/api/v2/lib/response` (`v2Data`, `v2Error`, `v2NoContent`, …), or let the v2 route builder render the body; add a helper there if none fits (.agents/skills/v2-api-conventions).',
  'non-barrel-reexport':
    'Delete the re-export and import the symbol from the module that declares it; only a barrel index.ts re-exports (.claude/rules/sim-imports.md "No Re-exports").',
  'route-audit':
    'Record the audit from the application use case the route calls: its `projectAudit` returns the entries from the committed result (`migrate-application-operation` skill). Surface adapters never record semantic audit (CLAUDE.md "Application Operation Boundary").',
  'ascii-ellipsis':
    'Write the ellipsis character `…` in UI copy, never three dots (.claude/rules/sim-ui-copy.md).',
  'workspace-query-fanout':
    'Read across workspaces with one org-scoped request, or fetch only the picked workspace on intent (.claude/rules/sim-react-performance.md "One request per org, not per workspace").',
  'inline-props':
    'Declare the props as a named interface beside the component or hook (`interface RowProps { … }`, then `function Row({ id }: RowProps)`) (.claude/rules/sim-components.md, sim-hooks.md).',
}

const HTTP_VERBS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])
/** A type-size arbitrary value, alone or behind variants (`md:`, `!`). Colors and vars don't match. */
const TEXT_SIZE_LITERAL = /(?:^|[\s'"`:!{(])text-\[(\d+(?:\.\d+)?)px\]/g
/** The documented scale (`sim-styling.md` "Text Scale"), from the `@theme` block in globals.css. */
const TEXT_SIZE_TOKENS: Record<string, string> = {
  '10': 'text-micro',
  '11': 'text-xs',
  '12': 'text-caption',
  '13': 'text-control',
  '14': 'text-sm',
  '16': 'text-md',
  '18': 'text-lg',
}
/**
 * Three dots that trail a word or open an interpolation: copy. Dots that run into a name or a
 * bracket (`...rest`, `[...a]`), or that sit inside a sample's quotes, brackets, path or token
 * (`"..."`, `{ ... }`, `https://...`, `xoxb-...`), are code and stay ASCII.
 */
const ASCII_ELLIPSIS = /(?<![[{("'/:\-\s.])\.\.\.(?![\w$[{(.\]})"'])/g
/**
 * The modules that render product UI. `app/api/` is the server, and so are an `ee/` feature's
 * `lib/`, `application/`, `api/`, `internal/` and `live/` folders.
 */
const UI_MODULE =
  /^apps\/sim\/(?:app\/(?!api\/)|components\/|ee\/(?![^/]+\/(?:lib|application|api|internal|live)\/))/
/** Imports that mean the file renders without the app stylesheet, so inline style is the only option. */
const NO_TAILWIND_RENDERERS = /^(?:@react-email\/|next\/og$)/
/** Wrappers that leave the wrapped expression's value unchanged. */
const TRANSPARENT_WRAPPERS = new Set([
  'ParenthesizedExpression',
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
])

type Node = { type: string; loc?: { start: { line: number } }; [key: string]: unknown }

const LOG_LEVELS = new Set(['debug', 'info', 'warn', 'error'])
/** Names a logger is bound to: `logger`, `log`, `log2`, `routeLogger`, `childLog`, `this.logger`. */
const LOGGER_NAME = /^(?:log|logger|[a-z][A-Za-z0-9]*(?:Log|Logger))\d*$/
/** Helpers that log a message for their caller, handed its logger first: `logFailureOnce`. */
const LOGGING_HELPER = /^log[A-Z]/
/** Message text before its first interpolation that leaves a tag open: `[`, `[Cascade] [`. */
const OPEN_TAG = /^(?:\[[^\]]*\]\s*)*\[$/
const REQUEST_ID_NAMES = new Set(['requestId', 'reqId'])
const FUNCTION_NODES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
  'ObjectMethod',
  'ClassMethod',
  'ClassPrivateMethod',
])

function walk(node: unknown, visit: (node: Node) => void): void {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  const current = node as Node
  if (typeof current.type === 'string') visit(current)
  for (const [key, value] of Object.entries(current)) {
    if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra') continue
    walk(value, visit)
  }
}

function parseSource(file: string, source: string): Node {
  try {
    return parse(source, {
      sourceType: 'module',
      plugins: [
        'typescript',
        ...(file.endsWith('x') ? (['jsx'] as const) : []),
        'topLevelAwait',
        'decorators',
      ],
      errorRecovery: true,
    }).program as unknown as Node
  } catch (error) {
    throw new Error(`${file}: cannot parse, so its conventions cannot be counted: ${error}`)
  }
}

function lineOf(node: Node): number {
  return node.loc?.start.line ?? 0
}

function unwrap(node: Node | undefined): Node | undefined {
  let current = node
  while (current && TRANSPARENT_WRAPPERS.has(current.type)) current = current.expression as Node
  return current
}

function stringValue(node: unknown): string | undefined {
  const candidate = node as Node | undefined
  if (candidate?.type === 'StringLiteral') return candidate.value as string
  if (candidate?.type === 'TemplateLiteral' && (candidate.expressions as unknown[]).length === 0) {
    return ((candidate.quasis as Node[])[0].value as { cooked: string }).cooked
  }
  return undefined
}

function isRelative(specifier: string | undefined): specifier is string {
  return specifier !== undefined && (specifier.startsWith('./') || specifier.startsWith('../'))
}

/** `./x` and `./a/b` stay inside the importing file's folder; `../x` and `./../x` leave it. */
function staysInFolder(specifier: string): boolean {
  const normalized = path.posix.normalize(specifier)
  return normalized !== '..' && !normalized.startsWith('../')
}

function isBarrel(file: string): boolean {
  return /(?:^|\/)index\.tsx?$/.test(file)
}

/** The specifier of `import('x')` or `require('x')`, in either AST shape Babel produces. */
function dynamicSpecifier(node: Node): string | undefined {
  if (node.type === 'ImportExpression') return stringValue(node.source)
  if (node.type !== 'CallExpression') return undefined
  const callee = node.callee as Node
  const isImportOrRequire =
    callee.type === 'Import' || (callee.type === 'Identifier' && callee.name === 'require')
  return isImportOrRequire ? stringValue((node.arguments as Node[])[0]) : undefined
}

/** The specifier of a static `import`, `import x = require()`, or `export … from`. */
function declarationSpecifier(node: Node): string | undefined {
  if (node.type === 'TSImportEqualsDeclaration') {
    return stringValue((node.moduleReference as Node | undefined)?.expression)
  }
  const isModuleDeclaration =
    node.type === 'ImportDeclaration' ||
    node.type === 'ExportNamedDeclaration' ||
    node.type === 'ExportAllDeclaration'
  return isModuleDeclaration ? stringValue(node.source) : undefined
}

/**
 * Local names a module passes straight through: `export { a, b as c }`, `export default a`, and the
 * renaming alias `export const c = a`.
 */
function exportedLocals(program: Node): Set<string> {
  const names = new Set<string>()
  for (const statement of program.body as Node[]) {
    if (statement.type === 'ExportNamedDeclaration' && !statement.source) {
      for (const specifier of (statement.specifiers as Node[] | undefined) ?? []) {
        const local = specifier.local as Node | undefined
        if (local?.type === 'Identifier') names.add(local.name as string)
      }
      const declaration = statement.declaration as Node | null
      if (declaration?.type === 'VariableDeclaration') {
        for (const declarator of declaration.declarations as Node[]) {
          const init = unwrap(declarator.init as Node | undefined)
          if (init?.type === 'Identifier') names.add(init.name as string)
        }
      }
    }
    if (statement.type === 'ExportDefaultDeclaration') {
      const declaration = statement.declaration as Node
      if (declaration.type === 'Identifier') names.add(declaration.name as string)
    }
  }
  return names
}

/** A barrel line that only passes a sibling module through: the one allowed relative form. */
function isBarrelReExport(node: Node, specifier: string, reExported: Set<string>): boolean {
  if (!staysInFolder(specifier)) return false
  if (node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') return true
  if (node.type !== 'ImportDeclaration') return false
  const specifiers = node.specifiers as Node[]
  return (
    specifiers.length > 0 &&
    specifiers.every((imported) => reExported.has((imported.local as Node).name as string))
  )
}

/** The specifier of a type-position `import('./x').T`. */
function importTypeSpecifier(node: Node): string | undefined {
  if (node.type !== 'TSImportType') return undefined
  const argument = node.argument as Node
  return stringValue(argument.type === 'TSLiteralType' ? argument.literal : argument)
}

function findRelativeImports(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  const reExported = isBarrel(file) ? exportedLocals(program) : undefined
  walk(program, (node) => {
    const declared = declarationSpecifier(node)
    const specifier = declared ?? dynamicSpecifier(node) ?? importTypeSpecifier(node)
    if (!isRelative(specifier)) return
    if (reExported && isBarrelReExport(node, specifier, reExported)) return
    violations.push({ rule: 'relative-import', file, line: lineOf(node), detail: specifier })
  })
  return violations
}

/** Every string and template chunk in the file with its first line; comments are not included. */
function stringChunks(program: Node): Array<{ text: string; line: number }> {
  const chunks: Array<{ text: string; line: number }> = []
  walk(program, (node) => {
    if (node.type === 'StringLiteral') {
      chunks.push({ text: node.value as string, line: lineOf(node) })
    } else if (node.type === 'TemplateElement') {
      chunks.push({ text: (node.value as { raw: string }).raw, line: lineOf(node) })
    }
  })
  return chunks
}

function findTextSizeLiterals(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  for (const { text, line } of stringChunks(program)) {
    for (const match of text.matchAll(TEXT_SIZE_LITERAL)) {
      const size = String(Number(match[1]))
      const token = TEXT_SIZE_TOKENS[size]
      if (!token) continue
      const linesBefore = text.slice(0, match.index).split('\n').length - 1
      violations.push({
        rule: 'text-size-literal',
        file,
        line: line + linesBefore,
        detail: `text-[${match[1]}px] → ${token}`,
      })
    }
  }
  return violations
}

function findAsciiEllipses(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  const texts = stringChunks(program)
  walk(program, (node) => {
    if (node.type === 'JSXText') texts.push({ text: node.value as string, line: lineOf(node) })
  })
  for (const { text, line } of texts) {
    for (const match of text.matchAll(ASCII_ELLIPSIS)) {
      const linesBefore = text.slice(0, match.index).split('\n').length - 1
      const lineText = text.split('\n')[linesBefore].trim()
      violations.push({ rule: 'ascii-ellipsis', file, line: line + linesBefore, detail: lineText })
    }
  }
  return violations.sort((a, b) => a.line - b.line)
}

/** A value that is the same on every render and is not a CSS variable reference. */
function isStaticNonVariableValue(node: Node): boolean {
  if (node.type === 'NumericLiteral' || node.type === 'BooleanLiteral') return true
  if (
    node.type === 'UnaryExpression' &&
    node.operator === '-' &&
    (node.argument as Node).type === 'NumericLiteral'
  ) {
    return true
  }
  const text = stringValue(node)
  return text !== undefined && !text.includes('var(')
}

function propertyKeyName(property: Node): string | undefined {
  if (property.computed) return undefined
  const key = property.key as Node
  if (key.type === 'Identifier') return key.name as string
  return stringValue(key)
}

function isFullyStaticStyle(object: Node): boolean {
  const properties = object.properties as Node[]
  if (properties.length === 0) return false
  return properties.every((property) => {
    if (property.type !== 'ObjectProperty') return false
    const name = propertyKeyName(property)
    if (name === undefined || name.startsWith('--')) return false
    const value = unwrap(property.value as Node)
    return value !== undefined && isStaticNonVariableValue(value)
  })
}

function findStaticInlineStyles(file: string, program: Node): Violation[] {
  const rendersWithoutTailwind = (program.body as Node[]).some(
    (statement) =>
      statement.type === 'ImportDeclaration' &&
      NO_TAILWIND_RENDERERS.test(stringValue(statement.source) ?? '')
  )
  if (rendersWithoutTailwind) return []
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXAttribute') return
    const name = node.name as Node
    if (name.type !== 'JSXIdentifier' || name.name !== 'style') return
    const value = node.value as Node | null
    if (value?.type !== 'JSXExpressionContainer') return
    const expression = unwrap(value.expression as Node)
    if (expression?.type === 'ObjectExpression' && isFullyStaticStyle(expression)) {
      violations.push({ rule: 'static-inline-style', file, line: lineOf(node), detail: 'style' })
    }
  })
  return violations
}

function isDbModule(specifier: string | undefined): specifier is string {
  return specifier === '@sim/db' || (specifier?.startsWith('@sim/db/') ?? false)
}

function isTypeOnlyDeclaration(node: Node): boolean {
  if (node.importKind === 'type' || node.exportKind === 'type') return true
  const specifiers = (node.specifiers as Node[] | undefined) ?? []
  return (
    specifiers.length > 0 &&
    specifiers.every(
      (specifier) => specifier.importKind === 'type' || specifier.exportKind === 'type'
    )
  )
}

function findApiDbImports(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    const declared = declarationSpecifier(node)
    const specifier = declared ?? dynamicSpecifier(node)
    if (!isDbModule(specifier)) return
    if (declared !== undefined && isTypeOnlyDeclaration(node)) return
    violations.push({ rule: 'api-db-import', file, line: lineOf(node), detail: specifier })
  })
  return violations
}

/** Top-level function declarations and `const`/`let` declarators by name. */
function topLevelBindings(program: Node): Map<string, Node> {
  const bindings = new Map<string, Node>()
  for (const statement of program.body as Node[]) {
    const declaration =
      statement.type === 'ExportNamedDeclaration'
        ? (statement.declaration as Node | null)
        : statement
    if (declaration?.type === 'FunctionDeclaration' && declaration.id) {
      bindings.set((declaration.id as Node).name as string, declaration)
    }
    if (declaration?.type === 'VariableDeclaration') {
      for (const declarator of declaration.declarations as Node[]) {
        const id = declarator.id as Node
        if (id.type === 'Identifier') bindings.set(id.name as string, declarator)
      }
    }
  }
  return bindings
}

/**
 * Classifies a route verb's value. A handler is `wrapped` when it is the result of a call, or an
 * alias or member of one; `bare` when it is a function written in this file (directly or through
 * an alias); `opaque` when it comes from outside the file (an import), which this rule cannot see.
 */
function classifyHandler(
  value: Node | undefined,
  bindings: Map<string, Node>,
  seen: Set<string> = new Set()
): 'wrapped' | 'bare' | 'opaque' {
  const node = unwrap(value)
  if (!node) return 'opaque'
  switch (node.type) {
    case 'CallExpression':
      return 'wrapped'
    case 'FunctionExpression':
      return 'bare'
    case 'ArrowFunctionExpression':
      if (node.async || (node.body as Node).type === 'BlockStatement') return 'bare'
      return delegatesToWrapped(node.body as Node, bindings, seen) ? 'wrapped' : 'bare'
    case 'ConditionalExpression': {
      const branches = [node.consequent, node.alternate].map((branch) =>
        classifyHandler(branch as Node, bindings, new Set(seen))
      )
      return branches.includes('bare')
        ? 'bare'
        : branches.includes('wrapped')
          ? 'wrapped'
          : 'opaque'
    }
    case 'MemberExpression': {
      const member = objectLiteralMember(node, bindings)
      if (member === undefined) return classifyHandler(node.object as Node, bindings, seen)
      if (member === 'unknown' || member.type === 'ObjectMethod') return 'bare'
      return classifyHandler(member.value as Node, bindings, seen)
    }
    case 'Identifier': {
      const name = node.name as string
      const binding = bindings.get(name)
      if (!binding || seen.has(name)) return 'opaque'
      seen.add(name)
      if (binding.type === 'FunctionDeclaration') return 'bare'
      return classifyHandler(binding.init as Node | undefined, bindings, seen)
    }
    default:
      return 'bare'
  }
}

/**
 * The property `handlers.GET` selects when `handlers` is a local object literal, so the selected
 * value is classified rather than the object. Later entries win, as they do at runtime; a spread
 * or computed key after the last match (or with no match) could supply the value, so the member is
 * `unknown` and cannot be shown to be wrapped. Undefined when the object is not a local literal.
 */
function objectLiteralMember(
  member: Node,
  bindings: Map<string, Node>
): Node | 'unknown' | undefined {
  const object = unwrap(member.object as Node)
  const property = member.property as Node
  if (object?.type !== 'Identifier' || member.computed || property.type !== 'Identifier') {
    return undefined
  }
  const binding = bindings.get(object.name as string)
  const literal = binding?.type === 'VariableDeclarator' ? unwrap(binding.init as Node) : undefined
  if (literal?.type !== 'ObjectExpression') return undefined
  let selected: Node | 'unknown' = 'unknown'
  for (const entry of literal.properties as Node[]) {
    const name = entry.type === 'SpreadElement' ? undefined : propertyKeyName(entry)
    if (name === undefined) selected = 'unknown'
    else if (name === property.name) selected = entry
  }
  return selected
}

/** Whether an arrow's expression body calls through a local binding that is a wrapped handler. */
function delegatesToWrapped(body: Node, bindings: Map<string, Node>, seen: Set<string>): boolean {
  let delegates = false
  walk(body, (node) => {
    if (delegates || node.type !== 'Identifier') return
    const name = node.name as string
    const binding = bindings.get(name)
    if (binding?.type !== 'VariableDeclarator' || seen.has(name)) return
    delegates =
      classifyHandler(binding.init as Node | undefined, bindings, new Set([...seen, name])) ===
      'wrapped'
  })
  return delegates
}

function findBareRouteHandlers(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  const bindings = topLevelBindings(program)
  const report = (node: Node, verb: string) =>
    violations.push({ rule: 'bare-route-handler', file, line: lineOf(node), detail: verb })

  for (const statement of program.body as Node[]) {
    if (statement.type !== 'ExportNamedDeclaration' || statement.source) continue
    const declaration = statement.declaration as Node | null
    if (declaration?.type === 'FunctionDeclaration') {
      const verb = (declaration.id as Node | undefined)?.name as string | undefined
      if (verb && HTTP_VERBS.has(verb)) report(statement, verb)
      continue
    }
    if (declaration?.type === 'VariableDeclaration') {
      for (const declarator of declaration.declarations as Node[]) {
        const id = declarator.id as Node
        if (id.type !== 'Identifier' || !HTTP_VERBS.has(id.name as string)) continue
        if (classifyHandler(declarator.init as Node | undefined, bindings) === 'bare') {
          report(statement, id.name as string)
        }
      }
      continue
    }
    for (const specifier of (statement.specifiers as Node[] | undefined) ?? []) {
      const exported = specifier.exported as Node
      const verb =
        exported.type === 'Identifier' ? (exported.name as string) : stringValue(exported)
      if (!verb || !HTTP_VERBS.has(verb)) continue
      if (classifyHandler(specifier.local as Node, bindings) === 'bare') report(statement, verb)
    }
  }
  return violations
}

const CONTRACT_COPY_DIR = 'apps/sim/lib/mothership/generated/'
const CONTRACT_COPY_HEADER =
  '// GENERATED — do not edit. Source of truth: mothership worker packages/contracts/'

/**
 * A file `contracts:sync` copies from the Mothership worker, byte for byte except the imports it
 * rewrites to Sim's own contract sources.
 */
function isContractCopy(file: string, source: string): boolean {
  return file.startsWith(CONTRACT_COPY_DIR) && source.startsWith(CONTRACT_COPY_HEADER)
}

function isMemberExpression(node: Node): boolean {
  return node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression'
}

function isCallExpression(node: Node): boolean {
  return node.type === 'CallExpression' || node.type === 'OptionalCallExpression'
}

/** `logger` for `logger`, `this.logger` and `a?.logger`; undefined for anything else. */
function boundName(node: Node): string | undefined {
  if (node.type === 'Identifier') return node.name as string
  const property = node.property as Node | undefined
  return isMemberExpression(node) && !node.computed && property?.type === 'Identifier'
    ? (property.name as string)
    : undefined
}

/** A logger by name, or one derived from it with `withMetadata(…)`. */
function isLogger(node: Node | undefined): boolean {
  const current = unwrap(node)
  if (!current) return false
  if (isCallExpression(current)) {
    const callee = unwrap(current.callee as Node)
    return (
      callee !== undefined &&
      isMemberExpression(callee) &&
      boundName(callee) === 'withMetadata' &&
      isLogger(callee.object as Node)
    )
  }
  const name = boundName(current)
  return name !== undefined && LOGGER_NAME.test(name)
}

/**
 * The message a call logs: the first argument of `logger.info(…)`, `logger?.warn(…)` or
 * `logger[level](…)`, or the second of `logFn.call(logger, message)` and of a `log*` helper handed
 * the caller's logger, such as `logFailureOnce(logger, message, error)`.
 */
function loggedMessage(call: Node): Node | undefined {
  const callee = unwrap(call.callee as Node)
  const args = call.arguments as Node[]
  if (!callee) return undefined
  if (isMemberExpression(callee) && isLogger(callee.object as Node)) {
    const level = boundName(callee)
    return callee.computed || (level !== undefined && LOG_LEVELS.has(level)) ? args[0] : undefined
  }
  const handsLogger = isLogger(args[0])
  if (isMemberExpression(callee) && boundName(callee) === 'call')
    return handsLogger ? args[1] : undefined
  return callee.type === 'Identifier' && LOGGING_HELPER.test(callee.name as string) && handsLogger
    ? args[1]
    : undefined
}

/** `${requestId}`, `${ctx.requestId}`, `${requestId ?? 'unknown'}`: an interpolated request id. */
function isRequestIdReference(expression: Node): boolean {
  let current = unwrap(expression)
  while (
    current?.type === 'LogicalExpression' &&
    (current.operator === '??' || current.operator === '||')
  ) {
    current = unwrap(current.left as Node)
  }
  const name = current && boundName(current)
  return name !== undefined && REQUEST_ID_NAMES.has(name)
}

/** A message's parts in order: static text as strings, interpolations as nodes. */
function messageParts(message: Node): Array<string | Node> | undefined {
  if (message.type === 'TemplateLiteral') {
    const quasis = message.quasis as Node[]
    const expressions = message.expressions as Node[]
    return quasis.flatMap((quasi, index) => {
      const text = (quasi.value as { cooked: string | null }).cooked ?? ''
      return index < expressions.length ? [text, expressions[index]] : [text]
    })
  }
  if (message.type === 'BinaryExpression' && message.operator === '+') {
    const left = messageParts(message.left as Node) ?? [message.left as Node]
    const right = messageParts(message.right as Node) ?? [message.right as Node]
    return [...left, ...right]
  }
  const text = stringValue(message)
  return text === undefined ? undefined : [text]
}

/**
 * Local bindings by function, so a message or prefix built before the call is checked where it is
 * logged. A parameter is recorded without a value: it shadows an outer binding of the same name.
 */
type Bindings = Map<string, Node[]>

class MessageResolver {
  private readonly bindings = new Map<Node, Bindings>()
  /** `let` bindings by function; one reassigned anywhere in the file has no single value to follow. */
  private readonly lets = new Map<Node, Set<string>>()
  private readonly reassigned = new Set<string>()

  constructor(program: Node) {
    this.collect(program, program)
  }

  private declare(scope: Node, name: string, init?: Node): void {
    const names = this.bindings.get(scope) ?? new Map<string, Node[]>()
    names.set(name, [...(names.get(name) ?? []), ...(init ? [init] : [])])
    this.bindings.set(scope, names)
  }

  private collect(node: unknown, scope: Node): void {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const child of node) this.collect(child, scope)
      return
    }
    const current = node as Node
    let inner = scope
    if (FUNCTION_NODES.has(current.type)) {
      inner = current
      for (const param of (current.params as Node[]) ?? []) {
        if (param.type === 'Identifier') this.declare(inner, param.name as string)
      }
    }
    if (current.type === 'VariableDeclaration' && current.kind !== 'var') {
      for (const declarator of current.declarations as Node[]) {
        const id = declarator.id as Node
        if (id.type === 'Identifier') {
          this.declare(scope, id.name as string, (declarator.init as Node | null) ?? undefined)
          if (current.kind === 'let') {
            this.lets.set(scope, (this.lets.get(scope) ?? new Set()).add(id.name as string))
          }
        }
      }
    }
    const target = (current.type === 'AssignmentExpression' ? current.left : undefined) as
      Node | undefined
    if (target?.type === 'Identifier') this.reassigned.add(target.name as string)
    for (const [key, value] of Object.entries(current)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra') continue
      this.collect(value, inner)
    }
  }

  /** What `name` holds where it is used: the nearest enclosing function that declares it wins. */
  private resolve(name: string, scopes: Node[]): Node[] {
    for (let index = scopes.length - 1; index >= 0; index--) {
      const values = this.bindings.get(scopes[index])?.get(name)
      if (!values) continue
      return this.lets.get(scopes[index])?.has(name) && this.reassigned.has(name) ? [] : values
    }
    return []
  }

  /** The message's possible values: both arms of a ternary, and the local binding it names. */
  candidates(message: Node, scopes: Node[], seen = new Set<string>()): Node[] {
    const current = unwrap(message) ?? message
    if (current.type === 'ConditionalExpression') {
      return [
        ...this.candidates(current.consequent as Node, scopes, seen),
        ...this.candidates(current.alternate as Node, scopes, seen),
      ]
    }
    if (current.type === 'Identifier' && !seen.has(current.name as string)) {
      seen.add(current.name as string)
      return this.resolve(current.name as string, scopes).flatMap((init) =>
        this.candidates(init, scopes, seen)
      )
    }
    return [current]
  }

  /**
   * Whether a message opens with an interpolated tag or interpolates a request id. An interpolated
   * local binding counts as what it holds, so `${logPrefix}Saved` is checked as the
   * `[${requestId}] ` it was built from.
   */
  isTagged(message: Node, scopes: Node[], seen: Set<string>): boolean {
    const parts = messageParts(message)
    if (!parts) return false
    const firstInterpolation = parts.findIndex((part) => typeof part !== 'string')
    if (firstInterpolation === -1) return false
    const lead = parts
      .slice(0, firstInterpolation)
      .filter((part): part is string => typeof part === 'string')
      .join('')
    if (OPEN_TAG.test(lead)) return true
    return parts.some(
      (part) =>
        typeof part !== 'string' &&
        (isRequestIdReference(part) ||
          (part.type === 'Identifier' &&
            this.candidates(part, scopes, seen).some(
              (candidate) => candidate !== part && this.isTagged(candidate, scopes, seen)
            )))
    )
  }
}

function findLogMessageTags(file: string, source: string, program: Node): Violation[] {
  const violations: Violation[] = []
  const resolver = new MessageResolver(program)
  const visit = (node: unknown, scopes: Node[]): void => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const child of node) visit(child, scopes)
      return
    }
    const current = node as Node
    const inner = FUNCTION_NODES.has(current.type) ? [...scopes, current] : scopes
    const message = isCallExpression(current) ? loggedMessage(current) : undefined
    if (message) {
      const seen = new Set<string>()
      const tagged = resolver
        .candidates(message, inner, seen)
        .find((candidate) => resolver.isTagged(candidate, inner, seen))
      if (tagged) {
        const text = source.slice(tagged.start as number, tagged.end as number).replace(/\s+/g, ' ')
        violations.push({
          rule: 'log-message-tag',
          file,
          line: lineOf(current),
          detail: text.length > 80 ? `${text.slice(0, 77)}...` : text,
        })
      }
    }
    for (const [key, value] of Object.entries(current)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra') continue
      visit(value, inner)
    }
  }
  visit(program, [program])
  return violations
}

/** Every `new LRUCache(…)` whose options object does not set `max` or `maxSize` as its own key. */
function findUnboundedLruCaches(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'NewExpression') return
    const callee = node.callee as Node
    if (boundName(callee) !== 'LRUCache') return
    const options = unwrap((node.arguments as Node[])[0])
    const bounded =
      options?.type === 'ObjectExpression' &&
      (options.properties as Node[]).some((property) => {
        if (property.type !== 'ObjectProperty' && property.type !== 'ObjectMethod') return false
        const key = propertyKeyName(property)
        return key === 'max' || key === 'maxSize'
      })
    if (!bounded) {
      violations.push({ rule: 'lru-cache-ceiling', file, line: lineOf(node), detail: 'LRUCache' })
    }
  })
  return violations
}

const V2_RESPONSE_HELPERS = 'apps/sim/app/api/v2/lib/response.ts'

/** `NextResponse.json(…)`, `Response.json(…)` and `new NextResponse(…)`. */
/**
 * A `new Response(…)` body that is no body, a string, or `JSON.stringify(…)`: a hand-built JSON or
 * empty reply. Anything else (a stream, a buffer) is a binary body the v2 helpers don't cover.
 */
function isLiteralBody(body: Node | undefined): boolean {
  const node = body ? unwrap(body) : undefined
  if (!node || node.type === 'NullLiteral' || node.type === 'StringLiteral') return true
  if (node.type === 'TemplateLiteral') return true
  if (!isCallExpression(node)) return false
  const callee = node.callee as Node
  return (
    isMemberExpression(callee) &&
    unwrap(callee.object as Node)?.type === 'Identifier' &&
    (unwrap(callee.object as Node) as Node).name === 'JSON' &&
    boundName(callee) === 'stringify'
  )
}

function findV2RawResponses(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    const callee = node.callee as Node | undefined
    if (!callee) return
    let detail: string | undefined
    if (node.type === 'NewExpression' && callee.type === 'Identifier') {
      if (callee.name === 'NextResponse') detail = 'new NextResponse'
      else if (callee.name === 'Response' && isLiteralBody((node.arguments as Node[])[0]))
        detail = 'new Response'
    } else if (isCallExpression(node) && isMemberExpression(callee) && !callee.computed) {
      const object = unwrap(callee.object as Node)
      const objectName = object?.type === 'Identifier' ? (object.name as string) : undefined
      if (
        boundName(callee) === 'json' &&
        (objectName === 'NextResponse' || objectName === 'Response')
      ) {
        detail = `${objectName}.json`
      }
    }
    if (detail) violations.push({ rule: 'v2-raw-response', file, line: lineOf(node), detail })
  })
  return violations
}

/** `export { x } from '…'`, `export type { T } from '…'` and `export * from '…'`. */
function findNonBarrelReExports(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  for (const statement of program.body as Node[]) {
    const isReExport =
      (statement.type === 'ExportNamedDeclaration' && statement.source) ||
      statement.type === 'ExportAllDeclaration'
    if (!isReExport) continue
    violations.push({
      rule: 'non-barrel-reexport',
      file,
      line: lineOf(statement),
      detail: stringValue(statement.source) ?? 'export from',
    })
  }
  return violations
}

/** Every `recordAudit(…)` call in a surface adapter, bare or through a namespace. */
function findRouteAudits(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (!isCallExpression(node)) return
    if (boundName(unwrap(node.callee as Node) as Node) !== 'recordAudit') return
    violations.push({ rule: 'route-audit', file, line: lineOf(node), detail: 'recordAudit' })
  })
  return violations
}

const PARALLEL_QUERY_HOOKS = new Set(['useQueries', 'useSuspenseQueries'])
/** The name of a workspace roster: `workspaces`, `orgWorkspaces`, `workspaceIds`, `workspaceList`. */
const WORKSPACE_LIST_NAME = /workspace(?:s|Ids|List)$/i

/** Every value an expression can take through a default or a condition: `a ?? b`, `on ? a : b`. */
function outcomes(node: Node | undefined): Node[] {
  const current = node ? unwrap(node) : undefined
  if (!current) return []
  if (
    current.type === 'LogicalExpression' &&
    (current.operator === '??' || current.operator === '||')
  )
    return [...outcomes(current.left as Node), ...outcomes(current.right as Node)]
  if (current.type === 'ConditionalExpression')
    return [...outcomes(current.consequent as Node), ...outcomes(current.alternate as Node)]
  return [current]
}

/** The lists a method chain can start from: `orgWorkspaces` for `orgWorkspaces.filter(…).map(…)`. */
function listNames(node: Node | undefined): string[] {
  return outcomes(node).flatMap((current) => {
    if (current.type === 'Identifier') return [current.name as string]
    if (isMemberExpression(current)) {
      const name = boundName(current)
      return name ? [name] : []
    }
    if (!isCallExpression(current)) return []
    const callee = unwrap(current.callee as Node)
    return callee && isMemberExpression(callee) ? listNames(callee.object as Node) : []
  })
}

/** `useQueries({ queries: workspaces.map(…) })`: one request per workspace on every mount. */
function findWorkspaceQueryFanouts(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (!isCallExpression(node)) return
    const hook = boundName(unwrap(node.callee as Node) as Node)
    if (!hook || !PARALLEL_QUERY_HOOKS.has(hook)) return
    const options = unwrap((node.arguments as Node[])[0])
    if (options?.type !== 'ObjectExpression') return
    const queries = (options.properties as Node[]).find(
      (property) => property.type === 'ObjectProperty' && propertyKeyName(property) === 'queries'
    )
    const fanout = outcomes(queries?.value as Node | undefined).some((mapped) => {
      if (!isCallExpression(mapped)) return false
      const callee = unwrap(mapped.callee as Node)
      if (!callee || !isMemberExpression(callee)) return false
      const method = boundName(callee)
      if (method !== 'map' && method !== 'flatMap') return false
      return listNames(callee.object as Node).some((name) => WORKSPACE_LIST_NAME.test(name))
    })
    if (fanout) {
      violations.push({ rule: 'workspace-query-fanout', file, line: lineOf(node), detail: hook })
    }
  })
  return violations
}

const COMPONENT_NAME = /^[A-Z][A-Za-z0-9]*$/
const HOOK_NAME = /^use[A-Z0-9]/
/** Each wrapper's position of the props among its type arguments: `memo<P>`, `forwardRef<R, P>`. */
const COMPONENT_WRAPPERS = new Map([
  ['memo', 0],
  ['forwardRef', 1],
])
const COMPONENT_TYPES = new Set(['FC', 'FunctionComponent'])

/** `const Row: FC<{ id: string }> = …`: the props are the component type's first argument. */
function hasInlineComponentType(id: Node): boolean {
  const type = (id.typeAnnotation as Node | undefined)?.typeAnnotation as Node | undefined
  if (type?.type !== 'TSTypeReference') return false
  const typeName = type.typeName as Node
  const name = typeName.type === 'TSQualifiedName' ? (typeName.right as Node).name : typeName.name
  const first = ((type.typeParameters as Node | undefined)?.params as Node[] | undefined)?.[0]
  return COMPONENT_TYPES.has(name as string) && first?.type === 'TSTypeLiteral'
}

/**
 * The component inside any nesting of `memo(…)` and `forwardRef(…)`, and whether a wrapper was
 * given its props inline as a type argument (`forwardRef<HTMLDivElement, { id: string }>(…)`).
 */
function wrappedComponent(init: Node | undefined): { fn: Node | undefined; inlineType: boolean } {
  let current = init
  let inlineType = false
  while (current && isCallExpression(current)) {
    const callee = unwrap(current.callee as Node)
    const name = callee && boundName(callee)
    const propsIndex = name === undefined ? undefined : COMPONENT_WRAPPERS.get(name)
    if (propsIndex === undefined) break
    const typeArguments = (current.typeParameters as Node | undefined)?.params as Node[] | undefined
    if (typeArguments?.[propsIndex]?.type === 'TSTypeLiteral') inlineType = true
    current = unwrap((current.arguments as Node[])[0])
  }
  return { fn: current, inlineType }
}

/** A component or hook whose first parameter is typed with an inline object type literal. */
function findInlineProps(file: string, program: Node): Violation[] {
  const component = file.endsWith('.tsx')
  const violations: Violation[] = []
  const seen = new Set<Node>()
  const check = (name: string | undefined, fn: Node | undefined) => {
    if (!name || !fn || seen.has(fn)) return
    if (!(HOOK_NAME.test(name) || (component && COMPONENT_NAME.test(name)))) return
    if (
      !['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(fn.type)
    ) {
      return
    }
    const param = (fn.params as Node[])[0]
    const first = param?.type === 'AssignmentPattern' ? (param.left as Node) : param
    const annotation = (first?.typeAnnotation as Node | undefined)?.typeAnnotation as
      Node | undefined
    seen.add(fn)
    if (annotation?.type === 'TSTypeLiteral') {
      violations.push({ rule: 'inline-props', file, line: lineOf(first), detail: name })
    }
  }
  /** A declared component's props can be inline in its type or a wrapper's type argument too. */
  const checkDeclared = (
    name: string,
    at: Node,
    wrapped: { fn: Node | undefined; inlineType: boolean },
    inlineComponentType: boolean
  ) => {
    if (!(component && (wrapped.inlineType || inlineComponentType))) {
      check(name, wrapped.fn)
      return
    }
    violations.push({ rule: 'inline-props', file, line: lineOf(at), detail: name })
    if (wrapped.fn) seen.add(wrapped.fn)
  }
  walk(program, (node) => {
    if (node.type === 'ExportDefaultDeclaration' && component) {
      // An anonymous default export is still the file's component.
      const declaration = node.declaration as Node
      const name = ((declaration.id as Node | null | undefined)?.name as string) ?? 'Default'
      checkDeclared(name, declaration, wrappedComponent(unwrap(declaration)), false)
    } else if (node.type === 'VariableDeclarator' && (node.id as Node).type === 'Identifier') {
      const id = node.id as Node
      checkDeclared(
        id.name as string,
        id,
        wrappedComponent(unwrap(node.init as Node)),
        component && hasInlineComponentType(id)
      )
    } else if (
      (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression') &&
      node.id
    ) {
      check((node.id as Node).name as string, node)
    }
  })
  return violations
}

/** Unit, integration and live tests, plus fixtures: they bind real boundaries on purpose. */
function isTestFile(file: string): boolean {
  return /\.(?:test|spec|integration)\.tsx?$/.test(file) || file.includes('/__fixtures__/')
}

/** Every convention violation in one file; `file` is repo-relative with forward slashes. */
export function findViolations(file: string, source: string): Violation[] {
  if (!/^(?:apps|packages)\//.test(file) || !/\.tsx?$/.test(file) || file.endsWith('.d.ts')) {
    return []
  }
  const inSim = file.startsWith('apps/sim/')
  const test = isTestFile(file)
  const isApi = file.startsWith('apps/sim/app/api/') && !test
  // Cheap textual gates; each is a superset of what its rule can match, and the AST decides.
  const wantsRelative = inSim && !isContractCopy(file, source) && /['"`]\.\.?\//.test(source)
  const wantsTextSize = inSim && !test && /text-\[\d/.test(source)
  const wantsStyle = inSim && !test && file.endsWith('.tsx') && /\bstyle\s*=\s*\{/.test(source)
  const wantsDb = isApi && source.includes('@sim/db')
  const wantsRoute = isApi && /(?:^|\/)route\.ts$/.test(file)
  const wantsLogTag =
    !test && source.includes('@sim/logger') && /\[(?:\$\{|['"`]\s*\+)|req(?:uest)?Id/i.test(source)
  const wantsLru = !test && source.includes('LRUCache')
  const wantsV2Response =
    isApi &&
    file.startsWith('apps/sim/app/api/v2/') &&
    file !== V2_RESPONSE_HELPERS &&
    source.includes('Response')
  const wantsReExport =
    inSim && !test && !isBarrel(file) && /\bexport\s*(?:type\s*)?(?:\*|\{)/.test(source)
  const wantsRouteAudit = isApi && source.includes('recordAudit')
  const wantsFanout = inSim && !test && /\buse(?:Suspense)?Queries\b/.test(source)
  // Components and hooks take too many declaration forms for a reliable text gate.
  const wantsInlineProps = inSim && !test
  const wantsEllipsis = UI_MODULE.test(file) && !test && source.includes('...')
  if (!(
    wantsRelative ||
    wantsTextSize ||
    wantsStyle ||
    wantsDb ||
    wantsRoute ||
    wantsLogTag ||
    wantsLru ||
    wantsV2Response ||
    wantsReExport ||
    wantsRouteAudit ||
    wantsFanout ||
    wantsInlineProps ||
    wantsEllipsis
  )) {
    return []
  }

  const program = parseSource(file, source)
  return [
    ...(wantsRelative ? findRelativeImports(file, program) : []),
    ...(wantsTextSize ? findTextSizeLiterals(file, program) : []),
    ...(wantsStyle ? findStaticInlineStyles(file, program) : []),
    ...(wantsDb ? findApiDbImports(file, program) : []),
    ...(wantsRoute ? findBareRouteHandlers(file, program) : []),
    ...(wantsLogTag ? findLogMessageTags(file, source, program) : []),
    ...(wantsLru ? findUnboundedLruCaches(file, program) : []),
    ...(wantsV2Response ? findV2RawResponses(file, program) : []),
    ...(wantsReExport ? findNonBarrelReExports(file, program) : []),
    ...(wantsRouteAudit ? findRouteAudits(file, program) : []),
    ...(wantsFanout ? findWorkspaceQueryFanouts(file, program) : []),
    ...(wantsInlineProps ? findInlineProps(file, program) : []),
    ...(wantsEllipsis ? findAsciiEllipses(file, program) : []),
  ]
}

/** Files whose count rose past the baseline, and baselined files whose count fell below it. */
export function compareToBaseline(
  baseline: Baseline,
  current: CurrentCounts
): { raised: CountChange[]; dropped: CountChange[] } {
  const raised: CountChange[] = []
  const dropped: CountChange[] = []
  for (const rule of RULES) {
    const before = baseline[rule] ?? {}
    const after = current[rule]
    for (const [file, count] of Object.entries(after)) {
      const allowed = before[file] ?? 0
      if (count > allowed) raised.push({ rule, file, count, allowed })
    }
    for (const [file, allowed] of Object.entries(before)) {
      const count = after[file] ?? 0
      if (count < allowed) dropped.push({ rule, file, count, allowed })
    }
  }
  return { raised, dropped }
}

/**
 * The baseline `--update` writes: every tracked rule shrunk to the current counts, never raised.
 * `initRules` admits the current hits of rules the baseline has never tracked, and nothing else.
 */
export function nextBaseline(
  baseline: Baseline,
  current: CurrentCounts,
  initRules: readonly string[] = []
): { baseline: Baseline } | { errors: string[] } {
  for (const initRule of initRules) {
    if (!(RULES as readonly string[]).includes(initRule)) {
      return {
        errors: [`--init-rule ${initRule}: not a rule in this script (${RULES.join(', ')})`],
      }
    }
    if (baseline[initRule as Rule] !== undefined) {
      return {
        errors: [
          `--init-rule ${initRule}: the baseline already tracks this rule, so its debt can only shrink. Fix the new hits instead.`,
        ],
      }
    }
  }
  const errors: string[] = []
  const next: Baseline = {}
  for (const rule of RULES) {
    const before = initRules.includes(rule) ? current[rule] : baseline[rule]
    if (before === undefined) {
      if (Object.keys(current[rule]).length) {
        errors.push(
          `${rule} is not in the baseline. Admit its existing hits once with --update --init-rule ${rule}.`
        )
      }
      next[rule] = {}
      continue
    }
    const kept: Counts = {}
    for (const file of Object.keys(current[rule]).sort()) {
      const count = current[rule][file]
      const allowed = before[file] ?? 0
      if (count > allowed) {
        errors.push(
          `refused to raise ${rule} ${file}: ${count} (baseline ${allowed}); fix it instead`
        )
      }
      if (Math.min(count, allowed) > 0) kept[file] = Math.min(count, allowed)
    }
    next[rule] = kept
  }
  return errors.length ? { errors } : { baseline: next }
}

/** Tracked and untracked-but-not-ignored sources, so a new file is checked before it is staged. */
function sourceFiles(): string[] {
  const output = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z', 'apps', 'packages'],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  )
  return [...new Set(output.split('\0'))]
    .filter((file) => /\.tsx?$/.test(file) && !file.endsWith('.d.ts'))
    .filter((file) => existsSync(path.join(ROOT, file)))
    .sort()
}

function collect(): { counts: CurrentCounts; violations: Violation[] } {
  const counts = Object.fromEntries(RULES.map((rule) => [rule, {}])) as CurrentCounts
  const violations: Violation[] = []
  for (const file of sourceFiles()) {
    for (const violation of findViolations(file, readFileSync(path.join(ROOT, file), 'utf8'))) {
      violations.push(violation)
      counts[violation.rule][file] = (counts[violation.rule][file] ?? 0) + 1
    }
  }
  return { counts, violations }
}

function total(counts: Counts | undefined): number {
  return Object.values(counts ?? {}).reduce((sum, count) => sum + count, 0)
}

/** Every value given for a repeatable flag: `--init-rule a --init-rule b` → `['a', 'b']`. */
function argValues(flag: string): string[] {
  return process.argv.flatMap((arg, index) =>
    arg === flag && index + 1 < process.argv.length ? [process.argv[index + 1]] : []
  )
}

/**
 * The committed baseline. A missing file fails closed: restore it from git. `--update --init` is
 * the only way to create one, and it accepts every current hit.
 */
function readBaseline(current: CurrentCounts): Baseline {
  if (existsSync(BASELINE)) return JSON.parse(readFileSync(BASELINE, 'utf8')) as Baseline
  if (process.argv.includes('--update') && process.argv.includes('--init')) return current
  console.error(
    `✗ ${path.relative(ROOT, BASELINE)} is missing. Restore it from git; ` +
      'create a new one only with --update --init.'
  )
  process.exit(1)
}

function main(): void {
  const { counts: current, violations } = collect()
  const baseline = readBaseline(current)

  if (process.argv.includes('--update')) {
    const result = nextBaseline(baseline, current, argValues('--init-rule'))
    if ('errors' in result) {
      for (const error of result.errors) console.error(`✗ ${error}`)
      process.exit(1)
    }
    writeFileSync(BASELINE, `${JSON.stringify(result.baseline, null, 2)}\n`)
    console.log(
      `Wrote ${path.relative(ROOT, BASELINE)}: ${RULES.map(
        (rule) => `${rule} ${total(result.baseline[rule])}`
      ).join(', ')}`
    )
    process.exit(0)
  }

  const { raised, dropped } = compareToBaseline(baseline, current)
  for (const rule of RULES) {
    const raisedHere = raised.filter((change) => change.rule === rule)
    if (raisedHere.length) {
      console.error(`✗ ${rule}: ${raisedHere.length} file(s) gained hits`)
      for (const { file, count, allowed } of raisedHere) {
        console.error(`  ${file}: ${count} (baseline ${allowed})`)
        for (const violation of violations) {
          if (violation.rule === rule && violation.file === file) {
            console.error(`    ${file}:${violation.line} ${violation.detail}`)
          }
        }
      }
      console.error(`  ${HOW_TO_FIX[rule]}\n`)
    }
    const droppedHere = dropped.filter((change) => change.rule === rule)
    if (droppedHere.length) {
      console.error(`✗ ${rule}: ${droppedHere.length} file(s) dropped below the baseline`)
      for (const { file, count, allowed } of droppedHere) {
        console.error(`  ${file}: ${count} (baseline ${allowed})`)
      }
    }
  }

  if (raised.length || dropped.length) {
    if (dropped.length) {
      console.error(
        '\nCounts dropped — shrink the baseline so they cannot creep back: ' +
          'bun run scripts/check-source-conventions.ts --update'
      )
    }
    if (raised.length) console.error('\nNever raise the baseline to make a new hit pass.')
    if (raised.length && dropped.some((change) => change.count === 0)) {
      console.error(
        'If a regressed file is a baselined file you only moved (git mv), move its entry to the ' +
          `new path in ${path.relative(ROOT, BASELINE)}; its count may not grow.`
      )
    }
    process.exit(1)
  }

  console.log(
    `✓ source conventions (${RULES.map((rule) => `${rule} ${total(current[rule])}`).join(', ')} baselined)`
  )
}

if (import.meta.main) main()
