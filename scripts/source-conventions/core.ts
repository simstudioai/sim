/**
 * The shared core of `check:source-conventions`: the parsed-file model every rule module reads,
 * the scope each rule is gated on, and the AST helpers more than one module needs.
 *
 * A rule module (`architecture.ts`, `runtime.ts`, `styling.ts`, `components.ts`, `browser.ts`,
 * `copy.ts`) exports one {@link RuleSet}: each rule's fix text, and the checks that find its hits.
 * A check's `wants` is a cheap textual gate that must match a superset of what its `find` can
 * report; the file is parsed once, only when some check wants it, and the AST decides.
 */
import { parse } from '@babel/parser'

export type Node = { type: string; loc?: { start: { line: number } }; [key: string]: unknown }

export interface Violation<R extends string = string> {
  rule: R
  file: string
  line: number
  detail: string
}

/**
 * The modules that render product UI. `app/api/` is the server, and so are an `ee/` feature's
 * `lib/`, `application/`, `api/`, `internal/` and `live/` folders.
 */
const UI_MODULE =
  /^apps\/sim\/(?:app\/(?!api\/)|components\/|ee\/(?![^/]+\/(?:lib|application|api|internal|live)\/))/

/** emcn's own source, held to the same chrome rules as the app's UI modules. */
const EMCN_MODULE = /^packages\/emcn\/src\//

/** The browser extension and the desktop app's own windows: Tailwind on the app's tokens. */
const STYLE_MODULE = /^apps\/(?:extension\/src|desktop\/src\/renderer)\//

/** Unit, integration and live tests, plus fixtures: they bind real boundaries on purpose. */
function isTestFile(file: string): boolean {
  return /\.(?:test|spec|integration)\.tsx?$/.test(file) || file.includes('/__fixtures__/')
}

/** One source file and the scopes the rules are gated on; `path` is repo-relative. */
export interface SourceFile {
  path: string
  source: string
  /** Under `apps/sim`, tests included. */
  inSim: boolean
  /** A test or fixture ({@link isTestFile}). */
  test: boolean
  /** Under `apps/sim/app/api/`, outside tests: the HTTP surface. */
  api: boolean
  /** A product UI module ({@link UI_MODULE}) outside tests. */
  ui: boolean
  /** UI or emcn's own source, outside tests: the chrome rules. */
  chrome: boolean
  /** The extension and desktop shells ({@link STYLE_MODULE}), tests included. */
  shell: boolean
  /** UI or a shell, outside tests: the styling rules. */
  styled: boolean
  tsx: boolean
}

export function describeFile(path: string, source: string): SourceFile {
  const test = isTestFile(path)
  const ui = UI_MODULE.test(path) && !test
  const shell = STYLE_MODULE.test(path)
  return {
    path,
    source,
    inSim: path.startsWith('apps/sim/'),
    test,
    api: path.startsWith('apps/sim/app/api/') && !test,
    ui,
    chrome: (ui || EMCN_MODULE.test(path)) && !test,
    shell,
    styled: (ui || shell) && !test,
    tsx: path.endsWith('.tsx'),
  }
}

/** A finder and the textual gate that decides whether a file is worth parsing for it. */
export interface Check<R extends string> {
  wants: (file: SourceFile) => boolean
  find: (file: SourceFile, program: Node) => Array<Violation<R>>
}

/** One module's rules: how to fix each one, and the checks that report them. */
export interface RuleSet<R extends string> {
  fixes: Record<R, string>
  checks: Array<Check<R>>
}

/** Wrappers that leave the wrapped expression's value unchanged. */
const TRANSPARENT_WRAPPERS = new Set([
  'ParenthesizedExpression',
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
])

export const FUNCTION_NODES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
  'ObjectMethod',
  'ClassMethod',
  'ClassPrivateMethod',
])

export function walk(node: unknown, visit: (node: Node) => void): void {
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

/**
 * Errors Babel records without losing any of the tree: a name declared twice and a `return`
 * outside a function. TypeScript reports both, and a rule's snippet may hold either.
 */
const WHOLE_TREE_ERRORS = new Set(['VarRedeclaration', 'IllegalReturn'])

/**
 * The file's AST. A syntax error Babel recovered from leaves a partial tree whose hits would be
 * silently under-counted, so any recorded error but {@link WHOLE_TREE_ERRORS} fails the file.
 */
export function parseSource(file: string, source: string): Node {
  let result: ReturnType<typeof parse>
  try {
    result = parse(source, {
      sourceType: 'module',
      plugins: [
        'typescript',
        ...(file.endsWith('x') ? (['jsx'] as const) : []),
        'topLevelAwait',
        'decorators',
      ],
      errorRecovery: true,
    })
  } catch (error) {
    throw new Error(`${file}: cannot parse, so its conventions cannot be counted: ${error}`)
  }
  const recovered = (result.errors ?? []).find((error) => !WHOLE_TREE_ERRORS.has(error.reasonCode))
  if (recovered) {
    throw new Error(`${file}: cannot parse, so its conventions cannot be counted: ${recovered}`)
  }
  return result.program as unknown as Node
}

export function lineOf(node: Node): number {
  return node.loc?.start.line ?? 0
}

export function unwrap(node: Node | undefined): Node | undefined {
  let current = node
  while (current && TRANSPARENT_WRAPPERS.has(current.type)) current = current.expression as Node
  return current
}

export function stringValue(node: unknown): string | undefined {
  const candidate = node as Node | undefined
  if (candidate?.type === 'StringLiteral') return candidate.value as string
  if (candidate?.type === 'TemplateLiteral' && (candidate.expressions as unknown[]).length === 0) {
    return ((candidate.quasis as Node[])[0].value as { cooked: string }).cooked
  }
  return undefined
}

/** Every string and template chunk in the file with its first line; comments are not included. */
export function stringChunks(program: Node): Array<{ text: string; line: number }> {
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

export function propertyKeyName(property: Node): string | undefined {
  if (property.computed) return undefined
  const key = property.key as Node
  if (key.type === 'Identifier') return key.name as string
  return stringValue(key)
}

export function isMemberExpression(node: Node): boolean {
  return node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression'
}

export function isCallExpression(node: Node): boolean {
  return node.type === 'CallExpression' || node.type === 'OptionalCallExpression'
}

/** `logger` for `logger`, `this.logger` and `a?.logger`; undefined for anything else. */
export function boundName(node: Node): string | undefined {
  if (node.type === 'Identifier') return node.name as string
  const property = node.property as Node | undefined
  return isMemberExpression(node) && !node.computed && property?.type === 'Identifier'
    ? (property.name as string)
    : undefined
}

/** Where a class token's utility starts: just past its last top-level `:` variant separator. */
function utilityStart(token: string): number {
  let depth = 0
  let start = 0
  for (let index = 0; index < token.length; index++) {
    const char = token[index]
    if (char === '[' || char === '(') depth++
    else if (char === ']' || char === ')') depth--
    else if (char === ':' && depth === 0) start = index + 1
  }
  return start
}

/** The utility a class token applies once its variants (`md:`, `[&_svg]:`) and `!` are dropped. */
export function utilityOf(token: string): string {
  return token.slice(utilityStart(token)).replace(/^!|!$/g, '')
}

/** The variant prefix of a class token (`md:` in `md:h-4!`), empty when it has none. */
export function variantPrefixOf(token: string): string {
  return token.slice(0, utilityStart(token))
}

/** Each whitespace-separated class token of a string chunk, with the line it sits on. */
export function classTokens(text: string, line: number): Array<{ token: string; line: number }> {
  const tokens: Array<{ token: string; line: number }> = []
  text.split('\n').forEach((row, offset) => {
    for (const token of row.split(/\s+/)) if (token) tokens.push({ token, line: line + offset })
  })
  return tokens
}

export function jsxAttributeName(attribute: Node): string | undefined {
  if (attribute.type !== 'JSXAttribute') return undefined
  const name = attribute.name as Node
  return name.type === 'JSXIdentifier' ? (name.name as string) : undefined
}

/** The literal text of a JSX attribute: `a='x'`, `a={'x'}`, or a template with no interpolation. */
export function jsxAttributeText(attribute: Node): string | undefined {
  const value = attribute.value as Node | null
  if (!value) return undefined
  if (value.type === 'StringLiteral') return value.value as string
  if (value.type === 'JSXExpressionContainer') return stringValue(value.expression)
  return undefined
}

/** The fixed text an error toast's title starts with, per branch: `'Couldn't x'`, `` `Couldn't ${y}` ``. */
export function titleStarts(node: Node | undefined): string[] {
  const current = unwrap(node)
  if (!current) return []
  if (current.type === 'ConditionalExpression') {
    return [...titleStarts(current.consequent as Node), ...titleStarts(current.alternate as Node)]
  }
  if (current.type === 'StringLiteral') return [current.value as string]
  if (current.type === 'TemplateLiteral') {
    const head = ((current.quasis as Node[])[0].value as { cooked: string }).cooked
    return head ? [head] : []
  }
  return []
}

/** A JSX element's tag as written: `label`, `Checkbox`, `Tooltip.Trigger`. */
export function jsxElementName(element: Node): string | undefined {
  const name = (element.openingElement as Node | undefined)?.name as Node | undefined
  if (!name) return undefined
  if (name.type === 'JSXIdentifier') return name.name as string
  if (name.type === 'JSXMemberExpression') {
    const object = name.object as Node
    const property = name.property as Node
    if (object.type === 'JSXIdentifier') return `${object.name}.${property.name}`
  }
  return undefined
}

/** The trimmed text of an element's own `JSXText` children, joined. */
export function ownText(element: Node): string {
  return (element.children as Node[])
    .filter((child) => child.type === 'JSXText')
    .map((child) => (child.value as string).trim())
    .filter(Boolean)
    .join(' ')
}

/** What a local name an `import` binds refers to: its module and the name it was exported under. */
export interface ImportBinding {
  source: string
  /** The exported name; a default or namespace import's own local name. */
  imported: string
}

/** Each local name the file's `import`s bind. */
export function importBindings(program: Node): Map<string, ImportBinding> {
  const bindings = new Map<string, ImportBinding>()
  for (const statement of program.body as Node[]) {
    if (statement.type !== 'ImportDeclaration') continue
    const source = stringValue(statement.source) ?? ''
    for (const specifier of statement.specifiers as Node[]) {
      const local = (specifier.local as Node).name as string
      const imported =
        specifier.type === 'ImportSpecifier'
          ? (((specifier.imported as Node).name as string | undefined) ??
            stringValue(specifier.imported))
          : undefined
      bindings.set(local, { source, imported: imported ?? local })
    }
  }
  return bindings
}

/** A JSX element's attribute by name. */
export function attributeNamed(element: Node, name: string): Node | undefined {
  return ((element.openingElement as Node).attributes as Node[]).find(
    (attribute) => jsxAttributeName(attribute) === name
  )
}

export function hasSpreadAttribute(element: Node): boolean {
  return ((element.openingElement as Node).attributes as Node[]).some(
    (attribute) => attribute.type === 'JSXSpreadAttribute'
  )
}

/** The expression a JSX attribute holds: `a={x}` → `x`, `a='x'` → the string, `a` → undefined. */
export function attributeExpression(attribute: Node | undefined): Node | undefined {
  const value = attribute?.value as Node | null | undefined
  if (!value) return undefined
  if (value.type === 'JSXExpressionContainer') return unwrap(value.expression as Node)
  return value
}

/** The literal class text of a JSX element's `className`, every string of it joined. */
export function classNameText(element: Node): string {
  const attribute = attributeNamed(element, 'className')
  return attribute
    ? stringChunks(attribute)
        .map(({ text }) => text)
        .join(' ')
    : ''
}
