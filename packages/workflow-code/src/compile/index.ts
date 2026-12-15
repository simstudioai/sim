import type {
  ArrowFunctionExpression,
  CallExpression,
  Node,
  VariableDeclaration,
} from '@babel/types'
import { utf8ByteLength } from '@sim/utils/paste'
import { compareStrings } from '@sim/utils/string'
import {
  isVariableType,
  normalizeWorkflowBlockName,
  VARIABLE_TYPES,
  type VariableType,
} from '@sim/workflow-types/workflow'
import { edgeTupleKey, encodeAnchor, portKey } from '../anchors'
import { boundNames, literalText } from '../babel'
import { compareEdges } from '../canonicalize/edges'
import type { BlockCatalog } from '../catalog/types'
import { parseStoredPath } from '../code-files/ref-path'
import type { CompileDiagnosticCode } from '../diagnostics/codes'
import type { LocatedDiagnostic, SourceSpan } from '../diagnostics/frame'
import {
  type ChildResultFields,
  jsonFieldText,
  type RefTypeScope,
  refValueKind,
} from '../json-fields'
import { lockIdentRenames, type SourceHints, type WorkflowLockV1 } from '../lock'
import { renamedReferenceRewriter } from '../materialize/values'
import type {
  AnchorKey,
  BlockKey,
  CanonicalBlock,
  CanonicalVariable,
  CanonicalWorkflow,
  CanonicalWorkflowMeta,
  PortKey,
  SubBlockId,
  VarKey,
} from '../model'
import { getOwn, setOwn } from '../records'
import { childResultScope } from '../responds'
import { SDK_MODULE } from '../sdk'
import { holdsDetectedSecret, variableSecretFinding } from '../secrets'
import { compileBlock } from './blocks'
import { checkStorableLiterals, checkStorableText } from './characters'
import { CommentCollector } from './comments'
import {
  type CompileContext,
  isStoredCall,
  lookup,
  rangeOf,
  recordSpan,
  type Scope,
  unsupported,
} from './context'
import { EdgeCollector } from './edges'
import { referencedResultKind } from './function-returns'
import { didYouMean, HINTS, hintForNode, nodeLabel } from './hints'
import { inlineLiteralConsts, reportRefusedReads, reportRemovedComments } from './inline-consts'
import { type CompileLimits, DEFAULT_LIMITS, parseWorkflowSource, sdkHeader } from './parse'
import { ErrorLimitReached, type OmittedFinding, type Range, Reporter } from './report'
import { checkSuspiciousName, collectBody, collisionSuffix } from './scope'
import {
  calleePath,
  checkCodeFileRefs,
  checkDynamicOutputRefs,
  checkErrorOutputRefs,
  checkUnresolvedTags,
  compileJsonLiteral,
  objectEntries,
  SDK_VALUE_FUNCTIONS,
} from './values'

/** One compile: the entry file, the code files it may read, and what the server knows. */
export interface CompileInput {
  entry: { path: string; text: string }
  /** Function-code files by repo-relative path; the caller does the I/O. */
  files: ReadonlyMap<string, string>
  catalog: BlockCatalog
  /** The highest `@sim-sdk` major the caller supports. */
  sdkMajor: number
  limits?: CompileLimits
  /**
   * Block keys already bound to stored ids: the keys of the lock, or of the lock assembled from
   * `workflow_source_meta`. A `meta.key` override (a legacy `name~n` collision key or a reserved
   * name) compiles only for one of these, so source can carry a legacy key losslessly but never
   * introduce one. Absent means no override is accepted.
   */
  knownKeys?: ReadonlySet<BlockKey>
  /**
   * The stored workflow the source continues, canonicalized as it was printed. `stored()` (what
   * the printer writes for a secret it never shows) compiles to this workflow's value for the same
   * block key, type and param. Absent means `stored()` is refused, as for a new workflow.
   */
  stored?: CanonicalWorkflow
  /**
   * The lock of a stored workflow the source continues but this compile does not hold (`stored`
   * absent), as an offline check reads it. An edge between two blocks the lock binds (by key, or
   * by ident for a block renamed in source: `lockIdentRenames`) may be one the stored workflow
   * holds, so an error edge out of a block with no error port (`W_ERROR_PORT_STORED`) or a cycle
   * (`W_EDGE_CYCLE`) made of such edges is a warning saying an apply keeps it only if the stored
   * workflow holds it, not an error. Ignored when `stored` is given.
   */
  storedUnread?: WorkflowLockV1
  /**
   * With `storedUnread`, the edges the stored workflow held when that lock was written, by lock
   * key (a get's printed source compiled: `CompileResult.edges`). An edge between bound blocks
   * then counts as possibly stored only when it is one of these, so a cycle or an error edge the
   * source adds between bound blocks is the error the server reports. Absent, any such edge may
   * be stored.
   */
  storedUnreadEdges?: ReadonlyArray<StoredEdgeRef>
  /**
   * With `storedUnread`, the JSON fields that held a bare reference nothing types when that lock
   * was written, by lock key (a get's printed source compiled: `CompileResult.untypedJsonFields`).
   * Such a reference reports no `W_JSON_REF_UNTYPED` while its field compiles to the text it held,
   * through the lock's renames, as one the stored workflow holds does against `stored`. Absent,
   * every untyped reference is reported.
   */
  storedUnreadUntypedFields?: ReadonlyArray<UntypedJsonField>
  /**
   * Stored block keys the source renamed, stored key → source key (`lockIdentRenames`, which the
   * server computes against `stored`; with `storedUnread` the compile computes them itself). An
   * apply rewrites every `<stored.path>` to the new key, so a code file's `$ref.<stored key>`
   * still resolves and is checked against the renamed block instead of warning.
   */
  renamedKeys?: ReadonlyMap<BlockKey, BlockKey>
  /**
   * The env variable names a run resolves (the workspace's plus the caller's personal ones).
   * `env.NAME` outside it compiles with `W_ENV_UNKNOWN`; absent, no name is checked.
   */
  envNames?: ReadonlySet<string>
  /**
   * The file `envNames` are declared in (`secrets.ts` of a workspace source directory), which a
   * `W_ENV_UNKNOWN` hint points at; absent, the hint points at the workspace's env variables.
   */
  envDeclaredIn?: string
  /**
   * By child workflow key, the fields of the data that child responds with on every run
   * (`childResultFields` of its compiled workflow). A call's `<call.result.data.<field>>` is then
   * typed by that field, so a JSON field stores it quoted when it is text and bare otherwise
   * instead of reporting `W_JSON_REF_UNTYPED`. Absent, such a reference is untyped.
   */
  childResults?: ReadonlyMap<string, ChildResultFields>
}

/** The compiled workflow (or `null` after an error) with its diagnostics, spans and lock hints. */
export interface CompileResult {
  /** `null` iff any diagnostic is an error. Name-keyed, like every CWM: ids bind in materialize. */
  workflow: CanonicalWorkflow | null
  /** Spans into the entry count from after a leading byte order mark (see `compileWorkflow`). */
  diagnostics: LocatedDiagnostic<CompileDiagnosticCode>[]
  /**
   * Refusable warnings the warning caps left out of `diagnostics`, one per code, block and file:
   * what `refuseEditedFindings` reads beside `diagnostics`, so a cap never hides a refusal.
   */
  withheld: LocatedDiagnostic<CompileDiagnosticCode>[]
  /**
   * Every other warning the caps left out, counted per code and block, so a caller counts every
   * finding.
   */
  omitted: OmittedFinding[]
  /** Where each anchor sits, to map later server findings back to lines. */
  spans: Partial<Record<AnchorKey, SourceSpan>>
  /**
   * Where `workflow()` writes the name and the description, so a server finding about the
   * workflow itself (a name another workflow holds, a block delete) points there.
   */
  metaSpans: Partial<Record<keyof CanonicalWorkflowMeta, SourceSpan>>
  /** Idents as written, `order` as declaration index, and code files, for the lock. */
  hints: SourceHints
  /** The header's major, or `null` when the header is missing. */
  sdkMajor: number | null
  /**
   * Every env name the source reads (`env.NAME`, and `$env.NAME` in code files), sorted by name:
   * what a workspace apply checks against the secrets its directory declares.
   */
  envReferences: EnvReference[]
  /**
   * Every edge the wiring denotes that passed validation, by block key, whether or not the
   * compile failed elsewhere: what an offline check records of a get's printed source as
   * `CompileInput.storedUnreadEdges`.
   */
  edges: StoredEdgeRef[]
  /**
   * Where the wiring that denotes each of {@link edges} is written, by the same index: its
   * statement, or the container callback an implied start edge comes from.
   */
  edgeSpans: SourceSpan[]
  /**
   * Every JSON field holding a bare reference nothing types, reported or not, by block key: what
   * an offline check records of a get's printed source as `CompileInput.storedUnreadUntypedFields`.
   */
  untypedJsonFields: UntypedJsonField[]
}

/** An env name the source reads, and where it is first read. */
export interface EnvReference {
  name: string
  span: SourceSpan
}

/** A JSON field holding bare references nothing types: the text it stores and those references. */
export interface UntypedJsonField {
  block: BlockKey
  param: SubBlockId
  value: string
  refs: string[]
}

/** One edge as `CompileInput.storedUnreadEdges` names it: block keys and the port's `portKey`. */
export interface StoredEdgeRef {
  from: BlockKey
  port: PortKey
  to: BlockKey
}

const WORKFLOW_OPTIONS = ['description', 'variables']

/**
 * Whether a top-level declaration names only values, not blocks: no declarator calls an SDK block
 * builder. One the inliner did not write in place is refused; a const's names go in `valueConsts`
 * so each later use says why (from `declinedConsts`) or to write the value there.
 */
function declaresValues(declaration: VariableDeclaration, scope: Scope): boolean {
  return declaration.declarations.every(({ init }) => {
    if (init?.type !== 'CallExpression') return true
    const path = calleePath(init.callee)
    const binding = path ? lookup(scope, path.root) : null
    if (!path || binding?.kind !== 'sdk') return true
    return path.rest.length === 0 && SDK_VALUE_FUNCTIONS.has(binding.name)
  })
}

/** Module scope: the SDK's named imports. */
function collectImports(ctx: CompileContext, node: Node, scope: Scope): void {
  if (node.type !== 'ImportDeclaration') return
  if (node.source.value !== SDK_MODULE || node.importKind === 'type') {
    unsupported(
      ctx,
      node,
      node.importKind === 'type'
        ? 'Type imports are not needed.'
        : `${node.source.value} cannot be imported.`,
      node.importKind === 'type' ? HINTS.types : HINTS.otherImport
    )
    return
  }
  for (const specifier of node.specifiers) {
    if (specifier.type !== 'ImportSpecifier' || specifier.importKind === 'type') {
      unsupported(
        ctx,
        specifier,
        'Import named SDK exports only.',
        "Write import { workflow } from '@sim/workflow-sdk'."
      )
      continue
    }
    const imported =
      specifier.imported.type === 'Identifier' ? specifier.imported.name : specifier.imported.value
    // The exported `vars` is the body parameter's `vars`, untyped (core.d.ts).
    scope.bindings.set(
      specifier.local.name,
      imported === 'vars' ? { kind: 'vars' } : { kind: 'sdk', name: imported }
    )
  }
}

/**
 * Whether a written `name` keeps a variable reachable by its key: references compile to
 * `<variable.key>`, and the resolver matches them against the stored name normalized. So the name
 * must normalize to the key, or the key is the `~n` form canonicalize gives a legacy collision.
 */
function namesVariableKey(name: string, key: VarKey): boolean {
  const normalized = normalizeWorkflowBlockName(name)
  return normalized === key || collisionSuffix(key, normalized)
}

/**
 * A variable's `value: stored()`, which get prints for a value holding a credential: the value the
 * stored workflow's variable `key` holds. With only the lock of the stored workflow
 * (`storedUnread`) a variable the lock records cannot be read, so it is `null` unread, as an
 * offline check needs nothing more. `undefined` after `E_STORED_VALUE_MISSING`.
 */
function storedVariableValue(
  ctx: CompileContext,
  key: VarKey,
  node: Node
): CanonicalVariable['value'] | undefined {
  const unread = ctx.stored ? undefined : ctx.storedUnread
  if (unread && Object.hasOwn(unread.variables, key)) return null
  const stored = ctx.stored && getOwn(ctx.stored.variables, key)
  if (stored) return stored.value
  ctx.reporter.report(
    'E_STORED_VALUE_MISSING',
    ctx.stored || unread
      ? `stored() keeps the value of variable ${key}, but the stored workflow has no such variable.`
      : `stored() keeps the value of variable ${key}, but there is no stored workflow to keep it from.`,
    rangeOf(ctx, node),
    { hint: `Write the value of ${key}.` }
  )
  return undefined
}

function compileVariables(ctx: CompileContext, node: Node, scope: Scope): void {
  if (node.type !== 'ObjectExpression') {
    unsupported(
      ctx,
      node,
      'variables is an object literal.',
      "Write variables: { name: { type: 'string', value: '' } }."
    )
    return
  }
  const overLimit = node.properties[ctx.limits.maxVariables]
  if (overLimit) {
    ctx.reporter.report(
      'E_LIMIT_EXCEEDED',
      `The workflow declares ${node.properties.length} variables; the limit is ${ctx.limits.maxVariables}.`,
      rangeOf(ctx, overLimit),
      { hint: 'Keep related values together in one object or array variable.' }
    )
    return
  }
  const entries = objectEntries(ctx, node)
  const addItem = ctx.comments.list(node.start ?? 0, node.end ?? 0, {
    owner: encodeAnchor({ kind: 'header' }),
    tail: 'last-item',
  })
  const firstByKey = new Map<VarKey, Node>()
  for (const [propertyKey, property] of entries) {
    const key = normalizeWorkflowBlockName(propertyKey)
    let name = propertyKey
    addItem(property, key ? encodeAnchor({ kind: 'var', variable: key }) : null)
    const first = firstByKey.get(key)
    if (first) {
      ctx.reporter.report(
        'E_DUPLICATE_VARIABLE',
        `${propertyKey} normalizes to ${key}, which is already declared.`,
        rangeOf(ctx, property),
        {
          hint: 'Variable names are unique after lowercasing and removing spaces and dots.',
          related: [{ at: rangeOf(ctx, first), message: 'First declared here.' }],
        }
      )
      continue
    }
    if (!key) {
      unsupported(ctx, property, 'A variable name cannot be empty.', 'Name the variable.')
      continue
    }
    firstByKey.set(key, property)
    recordSpan(ctx, { kind: 'var', variable: key }, property)
    const declaration = property.value
    if (declaration.type !== 'ObjectExpression') {
      unsupported(
        ctx,
        declaration,
        'A variable is { type, value }.',
        "Write { type: 'string', value: '' }."
      )
      continue
    }
    let type: VariableType | null = null
    let typeWritten = false
    let value: CanonicalVariable['value'] | undefined
    let valueWritten = false
    for (const [field, fieldProperty] of objectEntries(ctx, declaration)) {
      if (field === 'type') {
        typeWritten = true
        const text = literalText(fieldProperty.value)
        if (text !== null && isVariableType(text)) {
          type = text
        } else {
          unsupported(
            ctx,
            fieldProperty.value,
            'Unknown variable type.',
            `Types are ${VARIABLE_TYPES.join(', ')}.`
          )
        }
      } else if (field === 'name') {
        const text = literalText(fieldProperty.value)
        if (text === null) {
          unsupported(
            ctx,
            fieldProperty.value,
            'name is a string literal.',
            "Write name: 'Display name'."
          )
        } else if (!namesVariableKey(text, key)) {
          ctx.reporter.report(
            'E_VARIABLE_NAME_MISMATCH',
            `name '${text}' does not normalize to the variable key ${key}, so vars.${propertyKey} would not reach it.`,
            rangeOf(ctx, fieldProperty.value),
            {
              hint: 'Rename the property to the name, or drop name. A variable is keyed by its name lowercased, without spaces or dots.',
            }
          )
        } else {
          name = text
        }
      } else if (field === 'value') {
        valueWritten = true
        value = isStoredCall(scope, fieldProperty.value)
          ? storedVariableValue(ctx, key, fieldProperty.value)
          : compileJsonLiteral(ctx, fieldProperty.value)
        // Written or kept stored, as for a param: a credential in a variable travels with every copy.
        if (value !== undefined && holdsDetectedSecret(value)) {
          const { message, hint } = variableSecretFinding(key)
          ctx.reporter.report('W_LITERAL_SECRET', message, rangeOf(ctx, fieldProperty.value), {
            hint,
          })
        }
      } else {
        unsupported(
          ctx,
          fieldProperty,
          `${field} is not a variable field.`,
          'A variable is { type, value }.'
        )
      }
    }
    if (!typeWritten)
      unsupported(ctx, declaration, 'A variable needs a type.', "Write type: 'string'.")
    if (!valueWritten)
      unsupported(ctx, declaration, 'A variable needs a value.', "Write value: ''.")
    if (type === null || value === undefined) continue
    ctx.variables.set(key, { key, name, type, value })
  }
}

interface WorkflowHeader {
  name: string
  description: string | null
}

function compileWorkflowCall(
  ctx: CompileContext,
  call: CallExpression,
  moduleScope: Scope
): WorkflowHeader | null {
  const [nameNode, second, third, ...extra] = call.arguments
  for (const node of extra)
    unsupported(ctx, node, 'Too many arguments.', 'Write workflow(name, options, body).')
  const name = nameNode ? literalText(nameNode) : null
  if (name === null) {
    ctx.reporter.report(
      'E_NAME_NOT_LITERAL',
      'The workflow name must be a string literal.',
      rangeOf(ctx, nameNode ?? call),
      {
        hint: "Write workflow('Name', {}, ({ vars }) => { ... }).",
      }
    )
  } else if (nameNode) {
    ctx.metaSpans.name = ctx.reporter.span(rangeOf(ctx, nameNode))
    checkSuspiciousName(ctx, name, nameNode, 'workflow')
  }
  const optionsNode: Node | undefined = third ? second : undefined
  const bodyNode: Node | undefined = third ?? second

  let description: string | null = null
  if (optionsNode) {
    if (optionsNode.type !== 'ObjectExpression') {
      unsupported(
        ctx,
        optionsNode,
        'Workflow options are an object literal.',
        "Write { description: '...' }."
      )
    } else {
      for (const [key, property] of objectEntries(ctx, optionsNode)) {
        if (key === 'description') {
          ctx.metaSpans.description = ctx.reporter.span(rangeOf(ctx, property.value))
          description = literalText(property.value)
          if (description === null)
            unsupported(
              ctx,
              property.value,
              'description is a string literal.',
              "Write description: '...'."
            )
        } else if (key === 'variables') {
          compileVariables(ctx, property.value, moduleScope)
        } else {
          ctx.reporter.report(
            'E_UNKNOWN_PARAM',
            `${key} is not a workflow option.`,
            rangeOf(ctx, property),
            { hint: didYouMean(key, WORKFLOW_OPTIONS) }
          )
        }
      }
    }
  }

  if (
    !bodyNode ||
    bodyNode.type !== 'ArrowFunctionExpression' ||
    bodyNode.async ||
    bodyNode.body.type !== 'BlockStatement'
  ) {
    unsupported(
      ctx,
      bodyNode ?? call,
      'The workflow body is an arrow function with a block body.',
      "Write workflow('Name', {}, ({ vars }) => { ... })."
    )
    return name === null ? null : { name, description }
  }
  const scope: Scope = { parent: moduleScope, bindings: new Map(), container: null }
  bindBodyParams(ctx, bodyNode, scope)
  collectBody(ctx, bodyNode.body, scope, {
    owner: encodeAnchor({ kind: 'footer' }),
    tail: { anchor: encodeAnchor({ kind: 'footer' }), placement: 'leading' },
  })
  return name === null ? null : { name, description }
}

function bindBodyParams(ctx: CompileContext, body: ArrowFunctionExpression, scope: Scope): void {
  const [param, ...extra] = body.params
  for (const node of extra)
    unsupported(ctx, node, 'The body takes one parameter.', 'Write ({ vars }) => { ... }.')
  if (!param) return
  if (param.type !== 'ObjectPattern') {
    unsupported(
      ctx,
      param,
      'Destructure vars from the body parameter.',
      'Write ({ vars }) => { ... }.'
    )
    return
  }
  for (const property of param.properties) {
    if (
      property.type === 'ObjectProperty' &&
      !property.computed &&
      property.key.type === 'Identifier' &&
      property.key.name === 'vars' &&
      property.value.type === 'Identifier'
    ) {
      scope.bindings.set(property.value.name, { kind: 'vars' })
      continue
    }
    unsupported(
      ctx,
      property,
      'The body parameter offers only vars.',
      'Write ({ vars }) => { ... }.'
    )
  }
}

function emptyResult(reporter: Reporter, sdkMajor: number | null): CompileResult {
  return {
    workflow: null,
    diagnostics: reporter.diagnostics,
    withheld: reporter.withheld,
    omitted: reporter.omitted,
    spans: {},
    metaSpans: {},
    hints: { blocks: {} },
    sdkMajor,
    envReferences: [],
    edges: [],
    edgeSpans: [],
    untypedJsonFields: [],
  }
}

const BYTE_ORDER_MARK = '\uFEFF'

/** The display name of the block a stored reference (`<score.result.v>`) reads, if it names one. */
function readBlockName(ctx: CompileContext, token: string): string | null {
  const [head] = parseStoredPath(token.slice(1, -1)) ?? []
  return head?.kind === 'name' ? (ctx.declsByKey.get(head.name)?.name ?? null) : null
}

/** What the stored workflow says of a bare reference nothing types: see {@link untypedRefHeld}. */
type UntypedRefHistory = 'held' | 'retyped' | 'new'

/**
 * What the stored workflow says of a bare reference nothing types (`token`, in JSON field `param`
 * of source block `key`, which now stores `value`), through the block renames of the apply
 * (`renamed`, stored key → source key), whose reference rewrites are no edit of the source:
 * `held` when it already holds it that way, `retyped` when the field is unchanged but the
 * Function it reads typed it before this edit, else `new`. Against `stored`, the field stores
 * `value` already and the stored code of the Function it reads typed it or not: one that now
 * returns something unreadable where it returned a number makes the same bare token break the
 * JSON. Against what an offline check recorded of the printed source (`unread`), the field held
 * `value` and this reference, untyped or not, when the lock was written.
 */
function untypedRefHeld(
  stored: CanonicalWorkflow | undefined,
  unread: ReadonlyArray<UntypedJsonField> | undefined,
  renamed: ReadonlyMap<BlockKey, BlockKey>
): (key: BlockKey, param: SubBlockId, value: string, token: string) => UntypedRefHistory {
  const storedKeyOf = new Map([...renamed].map(([from, to]) => [to, from]))
  const rewrite = renamedReferenceRewriter([...renamed].map(([from, to]) => ({ from, to })))
  /** `lookup` of the source key, else of the stored key it was renamed from. */
  const throughRenames = <T>(key: BlockKey, lookup: (key: BlockKey) => T | undefined) => {
    const storedKey = storedKeyOf.get(key)
    return lookup(key) ?? (storedKey === undefined ? undefined : lookup(storedKey))
  }
  if (stored) {
    const block = (key: BlockKey) =>
      throughRenames(key, (candidate) => getOwn(stored.blocks, candidate))
    return (key, param, value, token) => {
      const held = block(key)
      const storedParam = held ? getOwn(held.params, param) : undefined
      if (
        storedParam?.kind !== 'value' ||
        typeof storedParam.value !== 'string' ||
        rewrite(storedParam.value) !== value
      ) {
        return 'new'
      }
      return referencedResultKind(token, block) === undefined ? 'held' : 'retyped'
    }
  }
  const fields = new Map(
    (unread ?? []).map((field) => [`${field.block}\u0000${field.param}`, field])
  )
  return (key, param, value, token) => {
    const field = throughRenames(key, (candidate) => fields.get(`${candidate}\u0000${param}`))
    if (field === undefined || rewrite(field.value) !== value) return 'new'
    return field.refs.some((ref) => rewrite(ref) === token) ? 'held' : 'retyped'
  }
}

/**
 * Statically interprets a workflow source file into the canonical model. Pass 1 collects
 * imports and every block declaration, nested bodies included; pass 2 evaluates values,
 * references, branches and wiring against the catalog. Nothing in the file is executed: values are
 * read from literal syntax only, and anything else is a located diagnostic.
 *
 * A leading byte order mark (Windows editors, PowerShell 5.1) is dropped before anything reads the
 * entry, so it cannot hide the SDK header. Every span of the entry, offsets included, is into the
 * text after it, which is also where editors put line 1 column 1.
 */
export function compileWorkflow(input: CompileInput): CompileResult {
  const file = input.entry.path
  const text = input.entry.text.startsWith(BYTE_ORDER_MARK)
    ? input.entry.text.slice(BYTE_ORDER_MARK.length)
    : input.entry.text
  const reporter = new Reporter()
  reporter.addFile(file, text)
  try {
    return compileEntry(input, file, text, reporter)
  } catch (error) {
    if (error instanceof ErrorLimitReached) return emptyResult(reporter, sdkHeader(text).sdkMajor)
    throw error
  }
}

function compileEntry(
  input: CompileInput,
  file: string,
  text: string,
  reporter: Reporter
): CompileResult {
  const limits = { ...DEFAULT_LIMITS, ...input.limits }
  if (utf8ByteLength(text, limits.maxTotalBytes) <= limits.maxTotalBytes)
    checkStorableText(file, text, reporter)
  const parsed = parseWorkflowSource(file, text, limits, reporter)
  if (parsed.sdkMajor === null) {
    reporter.report(
      'E_SDK_HEADER',
      'The first line must be the SDK header.',
      { file, start: 0, end: 0 },
      {
        hint: `Start the file with // @sim-sdk ${input.sdkMajor}.`,
      }
    )
  } else if (parsed.sdkMajor !== input.sdkMajor) {
    reporter.report(
      'E_SDK_MAJOR',
      `This file targets SDK ${parsed.sdkMajor}; this server reads SDK ${input.sdkMajor}.`,
      { file, start: 0, end: parsed.headerEnd },
      {
        hint:
          parsed.sdkMajor > input.sdkMajor
            ? `Write // @sim-sdk ${input.sdkMajor}, or update Sim.`
            : `Write // @sim-sdk ${input.sdkMajor}: run sim workflows source get to print the file again.`,
      }
    )
  }
  const ast = parsed.ast
  if (!ast) return emptyResult(reporter, parsed.sdkMajor)
  checkStorableLiterals(file, text, ast, reporter)
  const {
    over: overBudget,
    removed,
    refused,
    declined,
  } = inlineLiteralConsts(ast, text, limits.maxTotalBytes)
  if (overBudget) {
    reporter.report(
      'E_LIMIT_EXCEEDED',
      `Writing each const's value where it is read makes the workflow larger than ${limits.maxTotalBytes} bytes.`,
      { file, start: overBudget.start ?? 0, end: overBudget.end ?? 0 },
      {
        hint: 'Read a long value from one block (a workflow variable or a Function) instead of a const.',
      }
    )
    return emptyResult(reporter, parsed.sdkMajor)
  }
  if (refused.length > 0) {
    // What the file means at a refused read is unknown, so compiling on would only report
    // consequences of it.
    reportRefusedReads(file, reporter, refused)
    return emptyResult(reporter, parsed.sdkMajor)
  }

  const storedUnread = input.stored === undefined ? input.storedUnread : undefined
  const ctx: CompileContext = {
    file,
    reporter,
    catalog: input.catalog,
    files: input.files,
    limits,
    codeFiles: {
      reads: new Map(),
      refs: 0,
      bytes: utf8ByteLength(text),
      chains: [],
      sharedReads: [],
    },
    comments: new CommentCollector(file, reporter),
    decls: [],
    declsByKey: new Map(),
    declsByIdent: new Map(),
    declsByLookalike: new Map(),
    variables: new Map(),
    wiring: [],
    implied: [],
    spans: new Map(),
    metaSpans: {},
    knownKeys: input.knownKeys ?? new Set(),
    stored: input.stored,
    storedUnread,
    storedTypes: new Set(Object.values(input.stored?.blocks ?? {}).map((block) => block.type)),
    storedUnreadIdents: new Set(
      Object.values(storedUnread?.blocks ?? {}).map((entry) => entry.ident)
    ),
    envNames: input.envNames,
    envDeclaredIn: input.envDeclaredIn,
    envReferences: new Map(),
    jsonFields: [],
    dynamicOutputRefs: [],
    unresolvedTags: [],
    errorOutputRefs: [],
    refusedBranches: new Map(),
    valueConsts: new Map(),
    declinedConsts: declined,
  }

  const moduleScope: Scope = { parent: null, bindings: new Map(), container: null }
  const header = encodeAnchor({ kind: 'header' })
  const addModuleItem = ctx.comments.list(0, text.length, {
    owner: header,
    tail: { anchor: encodeAnchor({ kind: 'footer' }), placement: 'leading' },
  })
  if (parsed.sdkMajor !== null)
    recordSpan(ctx, { kind: 'header' }, { start: 0, end: parsed.headerEnd })

  for (const statement of ast.program.body) collectImports(ctx, statement, moduleScope)
  const valueDeclarations = new Set<Node>()
  for (const statement of ast.program.body) {
    if (statement.type !== 'VariableDeclaration' || !declaresValues(statement, moduleScope))
      continue
    valueDeclarations.add(statement)
    if (statement.kind !== 'const') continue
    for (const { id } of statement.declarations) {
      for (const name of boundNames(id)) {
        ctx.valueConsts.set(name, declined.get(statement) ?? ctx.valueConsts.get(name) ?? null)
      }
    }
  }
  for (const directive of ast.program.directives)
    unsupported(
      ctx,
      directive,
      'A string statement is not allowed at the top level.',
      HINTS.extraStatement
    )

  let workflowHeader: WorkflowHeader | null = null
  let exportCount = 0
  for (const statement of ast.program.body) {
    if (statement.type === 'ImportDeclaration') {
      addModuleItem(statement, header)
      continue
    }
    addModuleItem(statement, null)
    if (statement.type === 'ExportDefaultDeclaration') {
      exportCount++
      const declaration = statement.declaration
      const binding =
        declaration.type === 'CallExpression' && declaration.callee.type === 'Identifier'
          ? moduleScope.bindings.get(declaration.callee.name)
          : undefined
      if (
        exportCount > 1 ||
        declaration.type !== 'CallExpression' ||
        binding?.kind !== 'sdk' ||
        binding.name !== 'workflow'
      ) {
        reporter.report(
          'E_WORKFLOW_EXPORT',
          'The default export must be the one workflow(...) call.',
          rangeOf(ctx, declaration),
          {
            hint: "Write export default workflow('Name', {}, ({ vars }) => { ... }).",
          }
        )
        continue
      }
      workflowHeader = compileWorkflowCall(ctx, declaration, moduleScope) ?? workflowHeader
      continue
    }
    const hint =
      statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportAllDeclaration'
        ? hintForNode(statement)
        : valueDeclarations.has(statement)
          ? (declined.get(statement) ?? HINTS.topLevelValue)
          : HINTS.extraStatement
    unsupported(ctx, statement, `${nodeLabel(statement)} is not allowed at the top level.`, hint)
  }
  if (exportCount === 0) {
    reporter.report(
      'E_WORKFLOW_EXPORT',
      'The file has no export default workflow(...).',
      { file, start: 0, end: 0 },
      {
        hint: "Add export default workflow('Name', {}, ({ vars }) => { ... }).",
      }
    )
  }

  for (const decl of ctx.decls) {
    if (decl.collisionBase && !ctx.declsByKey.has(decl.collisionBase.base)) {
      reporter.report(
        'E_KEY_OVERRIDE',
        `${decl.key} is a collision key, but no block is keyed ${decl.collisionBase.base}.`,
        rangeOf(ctx, decl.collisionBase.node),
        {
          hint: 'A name~n key only keeps a legacy collision apart; remove meta.key.',
          blockKey: decl.key,
        }
      )
    }
  }

  const overLimit = ctx.decls[limits.maxBlocks]
  if (overLimit) {
    reporter.report(
      'E_LIMIT_EXCEEDED',
      `The workflow declares ${ctx.decls.length} blocks; the limit is ${limits.maxBlocks}.`,
      rangeOf(ctx, overLimit.anchorNode),
      { hint: 'Split the workflow, moving parts into child workflows.' }
    )
    return emptyResult(reporter, parsed.sdkMajor)
  }

  const compiled = new Map<BlockKey, CanonicalBlock>()
  const hints: SourceHints = { blocks: {} }
  for (const decl of ctx.decls) {
    const result = compileBlock(ctx, decl)
    if (!result) continue
    compiled.set(decl.key, result.block)
    setOwn(hints.blocks, decl.key, {
      ...(decl.ident !== null && { ident: decl.ident }),
      order: decl.order,
      ...(result.codeFile !== undefined && { codeFile: result.codeFile }),
    })
  }

  const unreadRenames = storedUnread
    ? lockIdentRenames(hints, storedUnread, (key) => Object.hasOwn(storedUnread.blocks, key))
    : new Map<BlockKey, BlockKey>()
  const renamed = new Map([...unreadRenames, ...(input.renamedKeys ?? [])])
  checkCodeFileRefs(ctx, renamed)
  checkUnresolvedTags(ctx, renamed)
  const heldUntyped = untypedRefHeld(
    input.stored,
    storedUnread && input.storedUnreadUntypedFields,
    renamed
  )

  const refTypes: RefTypeScope = {
    catalog: input.catalog,
    block: (key) => compiled.get(key),
    variable: (key) => ctx.variables.get(key),
    childResult: childResultScope((key) => compiled.get(key), input.childResults),
  }
  const isString = (token: string) => refValueKind(token, refTypes) === 'string'
  /** Bare references nothing types, reported once the unknown paths are known (see below). */
  const untyped: Array<{ token: string; range: Range; blockKey: BlockKey; retyped: boolean }> = []
  const untypedJsonFields: UntypedJsonField[] = []
  for (const { params, id, tree, refs } of ctx.jsonFields) {
    const value = jsonFieldText(tree, isString)
    setOwn(params, id, { kind: 'value', value })
    const untypedRefs = refs.filter((ref) => refValueKind(ref.token, refTypes) === 'untyped')
    const [first] = untypedRefs
    if (!first) continue
    untypedJsonFields.push({
      block: first.blockKey,
      param: id,
      value,
      refs: untypedRefs.map((ref) => ref.token),
    })
    for (const ref of untypedRefs) {
      const history = heldUntyped(ref.blockKey, id, value, ref.token)
      if (history === 'held') continue
      untyped.push({
        token: ref.token,
        range: ref.range,
        blockKey: ref.blockKey,
        retyped: history === 'retyped',
      })
    }
  }

  checkDynamicOutputRefs(ctx, (key) => compiled.get(key))

  const edges = new EdgeCollector(
    ctx,
    compiled,
    storedUnread && {
      lockKeys: new Map([
        ...Object.keys(storedUnread.blocks).map((key) => [key, key] as const),
        ...[...unreadRenames].map(([lockKey, key]) => [key, lockKey] as const),
      ]),
      ...(input.storedUnreadEdges
        ? {
            edges: new Set(
              input.storedUnreadEdges.map((edge) => edgeTupleKey(edge.from, edge.port, edge.to))
            ),
          }
        : {}),
    }
  )
  for (const entry of ctx.wiring) edges.statement(entry)
  for (const implied of ctx.implied) edges.implied(implied.container, implied.child, implied.body)
  edges.reportCycles(input.stored)
  edges.reportUnwiredBranches(input.stored)
  edges.reportUnwiredBodies()
  edges.reportUnhandledGuardrails(input.stored)
  const erroring = new Set<BlockKey>()
  for (const edge of edges.edges) {
    const source = compiled.get(edge.from)
    if (edge.port.kind === 'error' && source) source.errorPort = true
    if (edge.port.kind === 'error') erroring.add(edge.from)
  }
  checkErrorOutputRefs(ctx, erroring)
  // A reference to an output that does not exist, or to `x.error` where nothing errors, is that
  // one finding: whether text there stays text is moot until the path is fixed. An input
  // the start does not declare is not: a caller may still pass text there.
  const unknownAt = new Set([
    ...reporter.reportedAt('W_UNKNOWN_OUTPUT_PATH'),
    ...reporter.reportedAt('W_UNRESOLVED_REF'),
    ...ctx.errorOutputRefs
      .filter(({ target }) => !erroring.has(target.key))
      .map(({ at }) => `${at.file}:${at.start}`),
  ])
  for (const ref of untyped) {
    if (unknownAt.has(`${ref.range.file}:${ref.range.start}`)) continue
    const reads = ref.retyped ? readBlockName(ctx, ref.token) : null
    reporter.report(
      'W_JSON_REF_UNTYPED',
      `${reads ? `${reads} no longer declares what ${ref.token} holds (its code did before this edit)` : `Nothing declares the type of ${ref.token}`}; it is stored bare, so text that reads as JSON (123, true) would become that value, not text.`,
      ref.range,
      {
        hint: `Text: write t\`\${${text.slice(ref.range.start, ref.range.end)}}\` to keep it text. An array, object, number or boolean: leave it bare, and make its source say so to drop this warning (a Function returning Number(…) or a literal, an agent responseFormat field).`,
        blockKey: ref.blockKey,
      }
    )
  }

  const comments = (ast.comments ?? []).filter(
    (comment) => (comment.start ?? 0) >= parsed.headerEnd
  )
  reportRemovedComments(file, reporter, comments, removed)
  ctx.comments.assign(comments)
  recordSpan(ctx, { kind: 'footer' }, { start: text.length, end: text.length })

  const spans: Partial<Record<AnchorKey, SourceSpan>> = {}
  for (const [key, span] of ctx.spans) spans[key] = span

  const written = edges.written().sort((a, b) => compareEdges(a.edge, b.edge))
  const sortedEdges = written.map(({ edge }) => edge)
  const workflow: CanonicalWorkflow | null =
    reporter.hasErrors || !workflowHeader
      ? null
      : {
          modelVersion: 1,
          meta: workflowHeader,
          blocks: Object.fromEntries(compiled),
          edges: sortedEdges,
          variables: Object.fromEntries(ctx.variables),
          annotations: { comments: ctx.comments.comments },
        }
  return {
    workflow,
    diagnostics: reporter.diagnostics,
    withheld: reporter.withheld,
    omitted: reporter.omitted,
    spans,
    metaSpans: ctx.metaSpans,
    hints,
    sdkMajor: parsed.sdkMajor,
    envReferences: [...ctx.envReferences]
      .map(([name, span]) => ({ name, span }))
      .sort((a, b) => compareStrings(a.name, b.name)),
    edges: sortedEdges.map((edge) => ({ from: edge.from, port: portKey(edge.port), to: edge.to })),
    edgeSpans: written.map(({ node }) => reporter.span(rangeOf(ctx, node))),
    untypedJsonFields,
  }
}
