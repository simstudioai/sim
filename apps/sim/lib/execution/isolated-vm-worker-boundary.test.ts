/**
 * Guards the worker process boundary described in `.claude/rules/sim-sandbox.md`:
 * the isolated-vm worker loads only the modules a V8 escape may safely reach, and
 * the remote host relays exactly the message types the worker handles.
 *
 * Both files are parsed rather than pattern-matched, so a `require` split across
 * lines, a dynamic `import()`, or a computed specifier is still caught.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from '@babel/parser'
import { describe, expect, it } from 'vitest'
import { REMOTE_WORKER_MAX_MESSAGE_BYTES } from '@/lib/execution/isolated-vm-limits'

/** What the worker may load: the isolate runtime, and fs/path to read its checked-in bundles. */
const ALLOWED_WORKER_MODULES = new Set(['isolated-vm', 'node:fs', 'node:path'])

interface AstNode {
  type: string
  [key: string]: unknown
}

function parseSource(fileName: string): AstNode {
  const source = readFileSync(join(__dirname, fileName), 'utf8')
  const program: unknown = parse(source, { sourceType: 'script', errorRecovery: false }).program
  if (!isNode(program)) throw new Error(`${fileName} did not parse to a program`)
  return program
}

function isNode(value: unknown): value is AstNode {
  return typeof value === 'object' && value !== null && typeof (value as AstNode).type === 'string'
}

function walk(node: AstNode, visit: (node: AstNode) => void): void {
  visit(node)
  for (const [key, value] of Object.entries(node)) {
    if (key === 'loc' || key === 'start' || key === 'end') continue
    const children = Array.isArray(value) ? value : [value]
    for (const child of children) {
      if (isNode(child)) walk(child, visit)
    }
  }
}

function stringLiteral(node: unknown): string | null {
  if (!isNode(node)) return null
  if (node.type === 'StringLiteral') return node.value as string
  if (node.type === 'TemplateLiteral') {
    const quasis = node.quasis as AstNode[]
    if ((node.expressions as unknown[]).length === 0 && quasis.length === 1) {
      return (quasis[0].value as { cooked: string }).cooked
    }
  }
  return null
}

function isModuleLoader(callee: AstNode): boolean {
  if (callee.type === 'Import') return true
  if (callee.type === 'Identifier')
    return callee.name === 'require' || callee.name === 'createRequire'
  if (callee.type === 'MemberExpression' && isNode(callee.property)) {
    return callee.property.type === 'Identifier' && callee.property.name === 'require'
  }
  return false
}

/** Every module the worker loads; a non-literal specifier is recorded as `<dynamic>`. */
function loadedModules(program: AstNode): string[] {
  const modules: string[] = []
  walk(program, (node) => {
    if (node.type === 'ImportExpression') {
      modules.push(stringLiteral(node.source) ?? '<dynamic>')
      return
    }
    if (node.type !== 'CallExpression' || !isNode(node.callee)) return
    if (!isModuleLoader(node.callee)) return
    const [specifier] = node.arguments as unknown[]
    modules.push(stringLiteral(specifier) ?? '<dynamic>')
  })
  return modules
}

/**
 * Message types the worker's `process.on('message', handler)` dispatches on: every
 * `<param>.type === '<literal>'` comparison inside the handler.
 */
function handledInboundTypes(program: AstNode): Set<string> {
  const handlers: AstNode[] = []
  walk(program, (node) => {
    if (node.type !== 'CallExpression' || !isNode(node.callee)) return
    const callee = node.callee
    if (callee.type !== 'MemberExpression') return
    const object = callee.object as AstNode
    const property = callee.property as AstNode
    const [event, handler] = node.arguments as unknown[]
    if (
      object.type === 'Identifier' &&
      object.name === 'process' &&
      property.type === 'Identifier' &&
      property.name === 'on' &&
      stringLiteral(event) === 'message' &&
      isNode(handler)
    ) {
      handlers.push(handler)
    }
  })
  expect(handlers, 'worker must register exactly one IPC message handler').toHaveLength(1)

  const [handler] = handlers
  const [param] = handler.params as AstNode[]
  expect(param?.type, 'message handler must take the message as a named parameter').toBe(
    'Identifier'
  )
  const paramName = param.name as string

  const types = new Set<string>()
  walk(handler, (node) => {
    if (node.type !== 'BinaryExpression' || !['===', '=='].includes(node.operator as string)) return
    for (const [side, other] of [
      [node.left, node.right],
      [node.right, node.left],
    ] as const) {
      if (!isNode(side) || side.type !== 'MemberExpression') continue
      const object = side.object as AstNode
      const property = side.property as AstNode
      const literal = stringLiteral(other)
      if (
        object.type === 'Identifier' &&
        object.name === paramName &&
        property.type === 'Identifier' &&
        property.name === 'type' &&
        literal !== null
      ) {
        types.add(literal)
      }
    }
  })
  return types
}

/** The literal members of the host's `ALLOWED_INBOUND_TYPES = new Set([...])`. */
function hostAllowedInboundTypes(program: AstNode): Set<string> {
  let members: Set<string> | null = null
  walk(program, (node) => {
    if (node.type !== 'VariableDeclarator') return
    const id = node.id as AstNode
    if (id.type !== 'Identifier' || id.name !== 'ALLOWED_INBOUND_TYPES') return
    const init = node.init as AstNode
    expect(init?.type, 'ALLOWED_INBOUND_TYPES must be a `new Set([...])` literal').toBe(
      'NewExpression'
    )
    const [array] = init.arguments as AstNode[]
    expect(array?.type).toBe('ArrayExpression')
    const values = (array.elements as unknown[]).map(stringLiteral)
    expect(values, 'ALLOWED_INBOUND_TYPES members must be string literals').not.toContain(null)
    members = new Set(values as string[])
  })
  expect(members, 'ALLOWED_INBOUND_TYPES not found in isolated-vm-host.cjs').not.toBeNull()
  return members ?? new Set()
}

/** Evaluates a numeric literal or a product of them, the only shapes a size constant takes. */
function numericProduct(node: AstNode): number {
  if (node.type === 'NumericLiteral') return node.value as number
  if (node.type === 'BinaryExpression' && node.operator === '*') {
    return numericProduct(node.left as AstNode) * numericProduct(node.right as AstNode)
  }
  throw new Error(`Expected a numeric product, found ${node.type}`)
}

/** The value of the host's `const <name> = <numeric product>`. */
function hostNumericConstant(program: AstNode, name: string): number | null {
  let value: number | null = null
  walk(program, (node) => {
    if (node.type !== 'VariableDeclarator') return
    const id = node.id as AstNode
    if (id.type === 'Identifier' && id.name === name) value = numericProduct(node.init as AstNode)
  })
  return value
}

describe('isolated-vm worker boundary', () => {
  const worker = parseSource('isolated-vm-worker.cjs')

  it('loads only the allowlisted modules', () => {
    const disallowed = loadedModules(worker).filter((name) => !ALLOWED_WORKER_MODULES.has(name))
    expect(
      disallowed,
      'the worker holds no app modules: move credentialed work into a host-side broker'
    ).toEqual([])
  })

  it('handles exactly the inbound message types the remote host relays', () => {
    const host = parseSource('isolated-vm-host.cjs')
    expect(hostAllowedInboundTypes(host)).toEqual(handledInboundTypes(worker))
  })

  it('accepts on the host every frame the app is willing to send it', () => {
    const host = parseSource('isolated-vm-host.cjs')
    expect(hostNumericConstant(host, 'MAX_MESSAGE_BYTES')).toBe(REMOTE_WORKER_MAX_MESSAGE_BYTES)
  })
})
