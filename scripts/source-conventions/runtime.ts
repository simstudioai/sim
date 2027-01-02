/**
 * Logging and caching conventions that hold in every `apps/*` and `packages/*` module, not only
 * `apps/sim`. Tests are not read.
 *
 * - `log-message-tag` (CLAUDE.md "Logging"): a `@sim/logger` message opens with an interpolated tag
 *   (`[${requestId}] Started`, also after static tags such as `[Cascade] [${id}]`) or interpolates a
 *   request id anywhere (`Polling failed (${requestId})`). Correlation ids belong in metadata, where
 *   queries can filter on them, and a message whose text varies per request cannot be grouped. The
 *   request context already stamps `requestId` on every line inside `withRouteHandler` and the
 *   background tasks that bind one; elsewhere pass it as a field. A bracketed list mid-message
 *   (`columns [${ids.join(', ')}]`) is not a tag. Read in every module that imports `@sim/logger`.
 * - `log-message-static` (CLAUDE.md "Logging"; ratcheted): a `@sim/logger` message in `apps/sim` or
 *   `packages/*` that interpolates a value (`` `Synced ${count} rows` ``, `'Failed: ' + reason`),
 *   directly or in either arm of a ternary. A message is static text so every occurrence groups
 *   under one string; the values go in metadata (`logger.info('Synced rows', { count })`). A call
 *   `log-message-tag` already reports is not counted twice.
 * - `log-visitor-text` (CLAUDE.md "Logging"): a `@sim/logger` call in a public visitor page under
 *   `apps/sim/app/(interfaces)/` (the deployed chat, the resume page) whose metadata object carries
 *   what a visitor wrote or a reply to them: a key named `message`, `content`, `text`, `prompt`,
 *   `query`, `input` or `chunk`, alone or with a suffix that is not a measure (`messageToSend`
 *   counts; `messageId`, `contentLength` and `textCount` do not), or a spread, which can carry any of
 *   them unseen (`{ ...payload }`). Metadata that is not an object literal (`logger.info('Sent',
 *   payload)`) counts too, since it can carry them unseen. In a `'use client'` module, so does a
 *   caught error (`error`, `err`, `parseError`) passed whole, as a field, through its `message`,
 *   `stack` or `cause`, or handed to a call such as `getErrorMessage(error)`: a JSON parse error
 *   quotes the reply text it read. Browser logs leave the page through the log drain, and a visitor
 *   never agreed to have their words kept there. Log lengths, counts and the error's `name` instead.
 * - `lru-cache-ceiling` (`.claude/rules/sim-caching.md`): a `new LRUCache(…)` in any `apps/*` or
 *   `packages/*` module whose options object does not set `max` or `maxSize` as its own literal
 *   key. `ttl` alone does not bound memory: an expired entry lingers until its key is touched or a
 *   ceiling evicts it. Options passed as a variable or only through a spread cannot be shown to
 *   carry a ceiling, so they count too.
 */
import {
  boundName,
  type Check,
  FUNCTION_NODES,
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
  'log-message-tag':
    'Keep the message static and move the id into metadata: `logger.info(\'Started\', { requestId })`. Inside `withRouteHandler`, a `generateRequestId()` id is already on every line, so drop it (CLAUDE.md "Logging").',
  'log-message-static':
    "Make the message static text and move each interpolated value into the metadata object: `logger.info('Synced rows', { count, workspaceId })`, `logger.error('Sync failed', { error })` (CLAUDE.md \"Logging\").",
  'log-visitor-text':
    "Log what the visitor's text measures, never the text: `logger.info('Sending message', { length: message.length, filesCount })`, name spread fields one by one, and log a caught error by its name: `logger.error('Send failed', { errorName: toError(error).name })` (CLAUDE.md \"Logging\").",
  'lru-cache-ceiling':
    'Set `max` (or `maxSize` with `sizeCalculation`) as a literal key of the options object; `ttl` alone does not bound memory (.claude/rules/sim-caching.md).',
}

type RuntimeRule = keyof typeof FIXES
type Violation = SourceViolation<RuntimeRule>

const LOG_LEVELS = new Set(['debug', 'info', 'warn', 'error'])

/** Names a logger is bound to: `logger`, `log`, `log2`, `routeLogger`, `childLog`, `this.logger`. */
const LOGGER_NAME = /^(?:log|logger|[a-z][A-Za-z0-9]*(?:Log|Logger))\d*$/

/** Helpers that log a message for their caller, handed its logger first: `logFailureOnce`. */
const LOGGING_HELPER = /^log[A-Z]/

/** Message text before its first interpolation that leaves a tag open: `[`, `[Cascade] [`. */
const OPEN_TAG = /^(?:\[[^\]]*\]\s*)*\[$/

const REQUEST_ID_NAMES = new Set(['requestId', 'reqId'])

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

/** A message built from values: an interpolated template or a `+` with a non-literal side. */
function isInterpolated(message: Node | undefined): boolean {
  const current = unwrap(message)
  if (!current) return false
  if (current.type === 'ConditionalExpression') {
    return isInterpolated(current.consequent as Node) || isInterpolated(current.alternate as Node)
  }
  const parts = messageParts(current)
  return parts !== undefined && parts.some((part) => typeof part !== 'string')
}

/** Where messages must be static text: the app and the shared packages. */
const STATIC_MESSAGE_MODULE = /^(?:apps\/sim|packages)\//

function findLogMessageTags(file: string, source: string, program: Node): Violation[] {
  const requireStatic = STATIC_MESSAGE_MODULE.test(file)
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
      } else if (requireStatic && isInterpolated(message)) {
        violations.push({
          rule: 'log-message-static',
          file,
          line: lineOf(current),
          detail: boundName(unwrap(current.callee as Node) as Node) ?? 'log',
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

/** A public page a visitor types into. */
const VISITOR_PAGE = /^apps\/sim\/app\/\(interfaces\)\//

/**
 * A metadata key that holds a visitor's words or a reply to them: the bare word, or the word with
 * a suffix that does not measure it (`messageToSend`, not `messageId` or `contentLength`).
 */
const VISITOR_TEXT_KEY =
  /^(?:message|content|text|prompt|query|input|chunk)(?!(?:Id|Ids|Count|Length|Size|Type|Kind)$)(?:[A-Z]\w*)?$/

/** A name a caught error is bound to: `error`, `err`, or a name ending in `Error`. */
const CAUGHT_ERROR_NAME = /^(?:err|error|\w+Error)$/

/** Error fields that can quote what the failing code read. */
const ERROR_TEXT_FIELD = new Set(['message', 'stack', 'cause'])

function isCaughtError(node: Node | undefined): boolean {
  return node?.type === 'Identifier' && CAUGHT_ERROR_NAME.test(node.name as string)
}

/** A caught error, its text fields, or a call handed it (`getErrorMessage(error)`). */
function carriesCaughtError(value: Node | undefined): boolean {
  const node = unwrap(value)
  if (!node) return false
  if (isCaughtError(node)) return true
  if (isMemberExpression(node)) {
    const field = node.property as Node
    return (
      isCaughtError(unwrap(node.object as Node)) &&
      !node.computed &&
      field.type === 'Identifier' &&
      ERROR_TEXT_FIELD.has(field.name as string)
    )
  }
  return (
    isCallExpression(node) && (node.arguments as Node[]).some((arg) => isCaughtError(unwrap(arg)))
  )
}

/** A module that runs in the browser: its source opens with `'use client'`. */
function isClientModule(program: Node): boolean {
  return ((program.directives as Node[] | undefined) ?? []).some(
    (directive) => (directive.value as Node).value === 'use client'
  )
}

function findVisitorTextLogs(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  const inBrowser = isClientModule(program)
  walk(program, (node) => {
    if (!isCallExpression(node) || !loggedMessage(node)) return
    for (const argument of (node.arguments as Node[]).slice(1)) {
      const metadata = unwrap(argument)
      if (!metadata) continue
      if (metadata.type !== 'ObjectExpression') {
        if (!inBrowser && isCaughtError(metadata)) continue
        violations.push({
          rule: 'log-visitor-text',
          file,
          line: lineOf(metadata),
          detail: metadata.type === 'Identifier' ? (metadata.name as string) : metadata.type,
        })
        continue
      }
      for (const property of metadata.properties as Node[]) {
        const key = property.type === 'SpreadElement' ? '...' : propertyKeyName(property)
        if (
          key === '...' ||
          (key !== undefined && VISITOR_TEXT_KEY.test(key)) ||
          (inBrowser && carriesCaughtError(property.value as Node | undefined))
        ) {
          violations.push({ rule: 'log-visitor-text', file, line: lineOf(property), detail: key })
        }
      }
    }
  })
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

const CHECKS: Array<Check<RuntimeRule>> = [
  {
    wants: (f) => !f.test && f.source.includes('@sim/logger'),
    find: (f, program) => findLogMessageTags(f.path, f.source, program),
  },
  {
    wants: (f) => !f.test && VISITOR_PAGE.test(f.path) && f.source.includes('@sim/logger'),
    find: (f, program) => findVisitorTextLogs(f.path, program),
  },
  {
    wants: (f) => !f.test && f.source.includes('LRUCache'),
    find: (f, program) => findUnboundedLruCaches(f.path, program),
  },
]

export const RUNTIME: RuleSet<RuntimeRule> = { fixes: FIXES, checks: CHECKS }
