/**
 * Import paths and the API surface: how modules reach each other, and what a route under
 * `apps/sim/app/api/` may do itself. Every rule here reads `apps/sim` only.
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
 * - `non-barrel-reexport` (`.claude/rules/sim-imports.md` "No Re-exports"): an `apps/sim` module
 *   that is not a barrel `index.ts(x)` re-exports with `export … from '…'` or `export * from`.
 *   A second name for a symbol lets callers import it from a file that does not declare it, so
 *   import it from where it is declared instead.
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
 * - `route-audit` (CLAUDE.md "Application Operation Boundary"): a module under `app/api/` (a
 *   `route.ts` or a helper beside it) calls `recordAudit(…)`. Semantic audit belongs to the
 *   application use case that performs the mutation, so every surface (internal API, v2, Copilot)
 *   records it the same way.
 * - `v2-raw-response` (`.agents/skills/v2-api-conventions`): a module under `app/api/v2/` builds a
 *   response with `NextResponse.json(…)`, `Response.json(…)` or `new NextResponse(…)`. The helpers
 *   in `app/api/v2/lib/response.ts` (`v2Data`, `v2Error`, `v2NoContent`, …) are the only things
 *   that build a v2 response, because they also set the `Cache-Control: private, no-store` every
 *   authed per-caller v2 response needs and give errors their one envelope. That file is exempt.
 *   A streamed body (`new Response(stream, …)`) is not a JSON envelope and is not counted.
 * - `eager-mothership-chat`: a module statically imports or re-exports the chat view
 *   (`home/components/mothership-chat/mothership-chat.tsx`) by value. It pulls every message's
 *   markdown, code and diagram renderer into the importer's bundle, so a surface that opens on an
 *   empty composer (Home, the Chrome new tab) imports the lazy `MothershipChat` from the
 *   `mothership-chat` barrel instead. Exempt: the hosts in {@link TRANSCRIPT_FIRST_HOSTS}, whose
 *   first paint is the transcript, and type-only and dynamic imports.
 * - `eager-search-palette`: a module statically imports or re-exports the workspace command
 *   palette (`sidebar/components/search-modal/search-modal.tsx`) or its integration rows
 *   (`search-modal/integration-search-items.ts`, which read the whole integration catalog and its
 *   icons) by value. The sidebar renders on every workspace page, so it imports the lazy
 *   `SearchModal` from the `search-modal` barrel instead. Exempt: the hosts in
 *   {@link LAZY_PALETTE_HOSTS}, which are themselves loaded on demand, and type-only and dynamic
 *   imports.
 */
import path from 'node:path'
import {
  boundName,
  type Check,
  isCallExpression,
  isMemberExpression,
  lineOf,
  type Node,
  propertyKeyName,
  type RuleSet,
  stringValue,
  unwrap,
  type Violation as SourceViolation,
  walk,
} from './core'

const FIXES = {
  'relative-import':
    'Import by absolute path (`@/…` or the `@sim/*` package); only a barrel index.ts may re-export its own folder relatively (.claude/rules/sim-imports.md).',
  'non-barrel-reexport':
    'Delete the re-export and import the symbol from the module that declares it; only a barrel index.ts re-exports (.claude/rules/sim-imports.md "No Re-exports").',
  'api-db-import':
    'Move the query into an application use case or manager and call it from the route; surface adapters never query protected data (CLAUDE.md "Application Operation Boundary"). Type-only imports are fine.',
  'bare-route-handler':
    'Export the verb as the result of a shared route builder (`defineInternalJsonRoute`, `defineV2JsonRoute`, …) or `withRouteHandler`, never a bare handler function (CLAUDE.md "API Contracts and Routes").',
  'route-audit':
    'Record the audit from the application use case the route calls: its `projectAudit` returns the entries from the committed result (`migrate-application-operation` skill). Surface adapters never record semantic audit (CLAUDE.md "Application Operation Boundary").',
  'eager-mothership-chat':
    'Import `MothershipChat` from the `…/home/components/mothership-chat` barrel, which loads the chat view on demand, and call `prefetchMothershipChat` on composer focus and hover; only a host whose first paint is the transcript imports `mothership-chat/mothership-chat` directly.',
  'eager-search-palette':
    'Import `SearchModal` from the `…/sidebar/components/search-modal` barrel, which loads the palette on demand, and render it only while the palette is open; only a host that is itself loaded on demand imports `search-modal/search-modal` or `integration-search-items` directly.',
  'v2-raw-response':
    'Return a helper from `@/app/api/v2/lib/response` (`v2Data`, `v2Error`, `v2NoContent`, …), or let the v2 route builder render the body; add a helper there if none fits (.agents/skills/v2-api-conventions).',
}

type ArchitectureRule = keyof typeof FIXES
type Violation = SourceViolation<ArchitectureRule>

const HTTP_VERBS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])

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

const V2_RESPONSE_HELPERS = 'apps/sim/app/api/v2/lib/response.ts'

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

/** The chat view's module, which only transcript-first hosts import statically. */
const CHAT_VIEW = new Set([
  'apps/sim/app/workspace/[workspaceId]/home/components/mothership-chat/mothership-chat',
])

/** Surfaces whose first paint is the transcript, where loading the chat view lazily only adds a hop. */
const TRANSCRIPT_FIRST_HOSTS = new Set([
  'apps/sim/app/extension/[workspaceId]/chat.tsx',
  'apps/sim/app/o/[organizationId]/meetings/[meetingId]/ask-panel.tsx',
  'apps/sim/app/workspace/[workspaceId]/w/[workflowId]/components/panel/panel.tsx',
])

/** A specifier as a repo path without its extension: `@/x` is `apps/sim/x`, `./x` is beside `file`. */
function resolveSpecifier(file: string, specifier: string): string {
  if (specifier.startsWith('@/')) return `apps/sim/${specifier.slice(2)}`
  if (isRelative(specifier)) return path.posix.join(path.posix.dirname(file), specifier)
  return specifier
}

/** The workspace command palette's modules, which only {@link LAZY_PALETTE_HOSTS} import statically. */
const SEARCH_PALETTE_FOLDER =
  'apps/sim/app/workspace/[workspaceId]/w/components/sidebar/components/search-modal'
const SEARCH_PALETTE_MODULES = new Set([
  `${SEARCH_PALETTE_FOLDER}/search-modal`,
  `${SEARCH_PALETTE_FOLDER}/integration-search-items`,
])

/** Palette hosts that are themselves loaded on demand, so their static imports stay lazy. */
const LAZY_PALETTE_HOSTS = new Set([
  `${SEARCH_PALETTE_FOLDER}/sidebar-search-modal.tsx`,
  'apps/sim/app/o/[organizationId]/components/organization-sidebar/organization-search-results.tsx',
])

/** Every static value import or re-export in `file` of a module in `targets`. */
function findEagerImports(
  rule: 'eager-mothership-chat' | 'eager-search-palette',
  targets: ReadonlySet<string>,
  file: string,
  program: Node
): Violation[] {
  const violations: Violation[] = []
  for (const statement of program.body as Node[]) {
    const specifier = declarationSpecifier(statement)
    if (!specifier || isTypeOnlyDeclaration(statement)) continue
    if (!targets.has(resolveSpecifier(file, specifier).replace(/\.tsx?$/, ''))) continue
    violations.push({ rule, file, line: lineOf(statement), detail: specifier })
  }
  return violations
}

const CHECKS: Array<Check<ArchitectureRule>> = [
  {
    wants: (f) => f.inSim && !isContractCopy(f.path, f.source) && /['"`]\.\.?\//.test(f.source),
    find: (f, program) => findRelativeImports(f.path, program),
  },
  {
    wants: (f) =>
      f.inSim && !f.test && !isBarrel(f.path) && /\bexport\s*(?:type\s*)?(?:\*|\{)/.test(f.source),
    find: (f, program) => findNonBarrelReExports(f.path, program),
  },
  {
    wants: (f) => f.api && f.source.includes('@sim/db'),
    find: (f, program) => findApiDbImports(f.path, program),
  },
  {
    wants: (f) => f.api && /(?:^|\/)route\.ts$/.test(f.path),
    find: (f, program) => findBareRouteHandlers(f.path, program),
  },
  {
    wants: (f) => f.api && f.source.includes('recordAudit'),
    find: (f, program) => findRouteAudits(f.path, program),
  },
  {
    wants: (f) =>
      f.inSim &&
      !f.test &&
      !TRANSCRIPT_FIRST_HOSTS.has(f.path) &&
      /mothership-chat(?:\.tsx?)?['"]/.test(f.source),
    find: (f, program) => findEagerImports('eager-mothership-chat', CHAT_VIEW, f.path, program),
  },
  {
    wants: (f) =>
      f.inSim &&
      !f.test &&
      !LAZY_PALETTE_HOSTS.has(f.path) &&
      /(?:search-modal|integration-search-items)(?:\.tsx?)?['"]/.test(f.source),
    find: (f, program) =>
      findEagerImports('eager-search-palette', SEARCH_PALETTE_MODULES, f.path, program),
  },
  {
    wants: (f) =>
      f.api &&
      f.path.startsWith('apps/sim/app/api/v2/') &&
      f.path !== V2_RESPONSE_HELPERS &&
      f.source.includes('Response'),
    find: (f, program) => findV2RawResponses(f.path, program),
  },
]

export const ARCHITECTURE: RuleSet<ArchitectureRule> = { fixes: FIXES, checks: CHECKS }
