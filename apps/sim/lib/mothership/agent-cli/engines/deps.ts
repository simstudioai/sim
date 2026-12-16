import { isRecordLike, toRecord } from '@sim/utils/object'
import type { CanonicalModeOverrides } from '@sim/workflow-code/catalog/canonical-index'
import { MCP_STRUCTURED_CONTENT_OUTPUT } from '@/lib/mcp/output-schema'
import { fetchWorkflowState } from '@/lib/mothership/agent-cli/engines/workflow-state'
import { type AgentCliEngine, agentCliFail, agentCliOk } from '@/lib/mothership/agent-cli/types'
import { getMcpStructuredContentOutputs } from '@/lib/workflows/blocks/outputs'
import { TriggerUtils } from '@/lib/workflows/triggers/triggers'
import { normalizeName, SPECIAL_REFERENCE_PREFIXES } from '@/executor/constants'
import { createEnvVarPattern, createReferencePattern } from '@/executor/utils/reference-validation'
import { splitLeadingBracketPath } from '@/executor/variables/resolvers/reference'

/**
 * `workflow deps <workflowId> <blockId>` — everything one block consumes, so the
 * agent knows exactly what to mock before running it in isolation with
 * run_block's variableInputs. Tokens are extracted with the same shapes the
 * executor resolves (`<ref.path>` templates, `{{ENV}}` secrets) and block heads
 * are matched through the executor's own name normalization — this command must
 * never re-invent resolution semantics.
 *
 * Graph predecessors are listed alongside the token references: run_block's
 * validation (`validateRunFromBlock`) requires every block with an edge into the
 * target to have executed, whether or not the target reads its output by token,
 * so a parent the block never references still needs a mock.
 */

// The executor's own token grammars — this command must classify exactly what
// the runtime resolves, never a private re-invention of the syntax.
const TEMPLATE_REF = createReferencePattern()
const ENV_REF = createEnvVarPattern()

/** Block types whose result contains the child's final output. */
const CHILD_WORKFLOW_BLOCK_TYPES: ReadonlySet<string> = new Set(['workflow', 'workflow_input'])
const CHILD_RETURNS_NOTE =
  "A child workflow's result is its actual final output. A Response block returns {data, status, headers}, with fields at result.data.<field>; otherwise use the final block's output shape."
const MOCK_NOTE = 'variableInputs: fill placeholders with representative upstream outputs'
const MAX_MOCK_ARRAY_LENGTH = 128
const MAX_DEPENDENCY_INPUT_CHARACTERS = 1024 * 1024
const MAX_DEPENDENCY_INPUT_NODES = 10_000
const MAX_DEPENDENCY_REFERENCES = 10_000
const MAX_DEPENDENCY_PATH_DEPTH = 128

interface PathNode {
  children: Map<string, PathNode>
}

interface MockShape {
  value: Record<string, unknown>
  omittedArrayPaths: string[]
}

function materializePathNode(node: PathNode, path: string[], omitted: string[]): unknown {
  if (node.children.size === 0) return null
  const keys = [...node.children.keys()]
  if (keys.every((key) => /^\d+$/.test(key))) {
    const largest = Math.max(...keys.map(Number))
    if (largest >= MAX_MOCK_ARRAY_LENGTH) {
      omitted.push(path.join('.'))
      return []
    }
    return Array.from({ length: largest + 1 }, (_, index) => {
      const child = node.children.get(String(index))
      return child ? materializePathNode(child, [...path, String(index)], omitted) : null
    })
  }
  return Object.fromEntries(
    [...node.children].map(([key, child]) => [
      key,
      materializePathNode(child, [...path, key], omitted),
    ])
  )
}

/**
 * A null-leaved object nested along each dotted path — the shape run_block's
 * variableInputs expects for that block, ready to paste and fill in. A path read
 * both whole and drilled into (`result` and `result.tier`) keeps the deeper shape.
 */
function skeletonFromPaths(paths: readonly string[]): MockShape {
  const root: PathNode = { children: new Map() }
  for (const path of paths) {
    const segments = path
      .split('.')
      .filter(Boolean)
      .flatMap((part) => {
        const { property, pathParts } = splitLeadingBracketPath(part)
        return [property, ...pathParts]
      })
    if (segments.length > MAX_DEPENDENCY_PATH_DEPTH) {
      throw new Error(`Dependency path exceeds the maximum depth of ${MAX_DEPENDENCY_PATH_DEPTH}`)
    }
    let cursor = root
    for (const segment of segments) {
      const next = cursor.children.get(segment) ?? { children: new Map<string, PathNode>() }
      cursor.children.set(segment, next)
      cursor = next
    }
  }
  const omittedArrayPaths: string[] = []
  const value = Object.fromEntries(
    [...root.children].map(([key, child]) => [
      key,
      materializePathNode(child, [key], omittedArrayPaths),
    ])
  )
  return { value, omittedArrayPaths }
}

/** A null-leaved value in the shape a declared output tree describes, arrays with one item. */
function skeletonFromDeclaredOutput(node: unknown, depth = 0): unknown {
  if (!isRecordLike(node) || depth > MAX_DEPENDENCY_PATH_DEPTH) return null
  if (isRecordLike(node.properties)) {
    return Object.fromEntries(
      Object.entries(node.properties).map(([name, child]) => [
        name,
        skeletonFromDeclaredOutput(child, depth + 1),
      ])
    )
  }
  if (node.type === 'array' && isRecordLike(node.items)) {
    return [skeletonFromDeclaredOutput(node.items, depth + 1)]
  }
  return null
}

/** A dependency path as the segments the mock skeleton is built from. */
function pathSegments(path: string): string[] {
  return path
    .split('.')
    .filter(Boolean)
    .flatMap((part) => {
      const { property, pathParts } = splitLeadingBracketPath(part)
      return [property, ...pathParts]
    })
}

/**
 * Fills an MCP block's mocked `structuredContent` from its operation's declared
 * output schema, so a mock of a declaring operation starts from the reply's real
 * fields rather than from whatever names the consuming block guessed. Where the
 * consumer reads a value whole, every declared field below it is added beside
 * the ones it reads by name; an undeclared path it reads stays as read.
 */
function fillDeclaredStructuredContent(
  mock: Record<string, unknown>,
  block: Record<string, unknown> | undefined,
  paths: readonly string[]
): void {
  if (block?.type !== 'mcp' || !Object.hasOwn(mock, MCP_STRUCTURED_CONTENT_OUTPUT)) return
  // An invalid mode makes resolveMcpBlockConfig throw, which reads as no typed output.
  const modes = toRecord(toRecord(block.data).canonicalModes) as CanonicalModeOverrides
  const outputs = getMcpStructuredContentOutputs(toRecord(block.subBlocks), modes)
  const declared = outputs?.[MCP_STRUCTURED_CONTENT_OUTPUT]
  if (!declared) return
  const readWhole = new Set(paths.map((path) => pathSegments(path).join('.')))

  /** `within` holds once a value at or above `at` is read whole: then every declared field below it belongs in the mock. */
  const fill = (value: unknown, node: unknown, at: string, within: boolean): unknown => {
    if (value === null) return skeletonFromDeclaredOutput(node)
    if (!isRecordLike(node)) return value
    const whole = within || readWhole.has(at)
    if (Array.isArray(value))
      return value.map((item, index) => fill(item, node.items, `${at}.${index}`, whole))
    if (!isRecordLike(value) || !isRecordLike(node.properties)) return value
    const properties = node.properties
    const read = Object.entries(value).map(([key, child]): [string, unknown] => [
      key,
      Object.hasOwn(properties, key) ? fill(child, properties[key], `${at}.${key}`, whole) : child,
    ])
    const added = whole
      ? Object.entries(properties)
          .filter(([key]) => !Object.hasOwn(value, key))
          .map(([key, child]): [string, unknown] => [key, skeletonFromDeclaredOutput(child)])
      : []
    return Object.fromEntries([...added, ...read])
  }
  mock[MCP_STRUCTURED_CONTENT_OUTPUT] = fill(
    mock[MCP_STRUCTURED_CONTENT_OUTPUT],
    declared,
    MCP_STRUCTURED_CONTENT_OUTPUT,
    false
  )
}

interface DepView {
  token: string
  kind: 'block' | 'loop' | 'parallel' | 'variable' | 'env' | 'unknown'
  blockId?: string
  blockName?: string
  paths?: string[]
}

interface PredecessorView {
  blockId: string
  blockName?: string
  sourceHandle?: string
}

interface StateEdge {
  source?: unknown
  target?: unknown
  sourceHandle?: unknown
}

function isTriggerBlock(block: Record<string, unknown>): boolean {
  return (
    typeof block.type === 'string' &&
    TriggerUtils.isTriggerBlock({ type: block.type, triggerMode: block.triggerMode === true })
  )
}

/** Blocks with an edge into `blockId`, minus entry/trigger blocks and the block itself. */
function collectPredecessors(
  state: Record<string, unknown>,
  blocks: Record<string, Record<string, unknown>>,
  blockId: string,
  idToName: ReadonlyMap<string, string>
): PredecessorView[] {
  const edges = Array.isArray(state.edges) ? (state.edges as StateEdge[]) : []
  const seen = new Set<string>()
  const predecessors: PredecessorView[] = []
  for (const edge of edges) {
    const source = edge.source
    if (typeof source !== 'string' || edge.target !== blockId || source === blockId) continue
    const sourceBlock = blocks[source]
    if (!sourceBlock || seen.has(source) || isTriggerBlock(sourceBlock)) continue
    seen.add(source)
    predecessors.push({
      blockId: source,
      blockName: idToName.get(source),
      ...(typeof edge.sourceHandle === 'string' ? { sourceHandle: edge.sourceHandle } : {}),
    })
  }
  return predecessors
}

export const workflowDepsCommand: AgentCliEngine = {
  contentUse: 'none',
  openReadResources: true,
  async execute(rest, runtime) {
    const [workflowId, blockId] = rest
    if (!workflowId || !blockId)
      return agentCliFail('Usage: sim workflows deps <workflowId> <blockId>')
    const state = await fetchWorkflowState(runtime, workflowId)
    const blocks = (state.blocks ?? {}) as Record<string, Record<string, unknown>>
    const block = blocks[blockId]
    if (!block) return agentCliFail(`No block ${blockId} in workflow ${workflowId}`)

    const nameToId = new Map<string, string>()
    const idToName = new Map<string, string>()
    for (const [id, raw] of Object.entries(blocks)) {
      const name = typeof raw.name === 'string' ? raw.name : undefined
      if (name) {
        nameToId.set(normalizeName(name), id)
        idToName.set(id, name)
      }
    }

    const leaves: string[] = []
    const pending: unknown[] = [block.subBlocks ?? block]
    let inputNodes = 0
    let inputCharacters = 0
    while (pending.length > 0) {
      const value = pending.pop()
      inputNodes++
      if (typeof value === 'string') {
        inputCharacters += value.length
        if (inputCharacters > MAX_DEPENDENCY_INPUT_CHARACTERS) {
          return agentCliFail(
            `Dependency input exceeds the maximum of ${MAX_DEPENDENCY_INPUT_CHARACTERS} characters`
          )
        }
        leaves.push(value)
      } else if (Array.isArray(value) || isRecordLike(value)) {
        const children: unknown[] = Array.isArray(value) ? value : []
        if (inputNodes + pending.length + children.length > MAX_DEPENDENCY_INPUT_NODES) {
          return agentCliFail(
            `Dependency input exceeds the maximum of ${MAX_DEPENDENCY_INPUT_NODES} values`
          )
        }
        if (!Array.isArray(value)) {
          for (const key in value) {
            if (!Object.hasOwn(value, key)) continue
            if (inputNodes + pending.length + children.length >= MAX_DEPENDENCY_INPUT_NODES) {
              return agentCliFail(
                `Dependency input exceeds the maximum of ${MAX_DEPENDENCY_INPUT_NODES} values`
              )
            }
            children.push(value[key])
          }
        }
        for (let index = children.length - 1; index >= 0; index--) pending.push(children[index])
      }
    }

    const seenTokens = new Set<string>()
    const deps: DepView[] = []
    const byBlock = new Map<string, { dependency: DepView; paths: Set<string> }>()
    const envs = new Set<string>()
    let referenceCount = 0
    for (const leaf of leaves) {
      for (const match of leaf.matchAll(TEMPLATE_REF)) {
        if (++referenceCount > MAX_DEPENDENCY_REFERENCES) {
          return agentCliFail(
            `Dependency input exceeds the maximum of ${MAX_DEPENDENCY_REFERENCES} references`
          )
        }
        const token = match[1]
        if (!token || seenTokens.has(token)) continue
        seenTokens.add(token)
        const [head = '', ...pathParts] = token.split('.')
        const path = pathParts.join('.')
        const special = (SPECIAL_REFERENCE_PREFIXES as readonly string[]).includes(head)
        if (special) {
          deps.push({ token, kind: head as 'loop' | 'parallel' | 'variable' })
          continue
        }
        const refBlockId = Object.hasOwn(blocks, head) ? head : nameToId.get(normalizeName(head))
        if (refBlockId && refBlockId !== blockId) {
          const existing = byBlock.get(refBlockId)
          if (existing) {
            if (path && !existing.paths.has(path)) {
              existing.paths.add(path)
              existing.dependency.paths?.push(path)
            }
          } else {
            const dependency: DepView = {
              token,
              kind: 'block',
              blockId: refBlockId,
              blockName: idToName.get(refBlockId),
              paths: path ? [path] : [],
            }
            byBlock.set(refBlockId, { dependency, paths: new Set(dependency.paths) })
            deps.push(dependency)
          }
        } else if (!refBlockId) {
          deps.push({ token, kind: 'unknown' })
        }
      }
      for (const match of leaf.matchAll(ENV_REF)) {
        if (++referenceCount > MAX_DEPENDENCY_REFERENCES) {
          return agentCliFail(
            `Dependency input exceeds the maximum of ${MAX_DEPENDENCY_REFERENCES} references`
          )
        }
        const key = match[1]?.trim()
        if (key) envs.add(key)
      }
    }

    const blockDeps = deps.filter((d) => d.kind === 'block')
    const predecessors = collectPredecessors(state, blocks, blockId, idToName)

    // Paste-ready skeleton for run_block's variableInputs: mock each upstream
    // block's output at the paths this block actually reads, and every graph
    // parent it never reads at all — run_block refuses to start without them.
    const shapes = blockDeps.map((d) => {
      const shape = skeletonFromPaths(d.paths ?? [])
      fillDeclaredStructuredContent(
        shape.value,
        d.blockId ? blocks[d.blockId] : undefined,
        d.paths ?? []
      )
      return { name: d.blockName ?? d.blockId ?? d.token, ...shape }
    })
    const mock: Record<string, Record<string, unknown>> = Object.fromEntries(
      shapes.map((shape) => [shape.name, shape.value])
    )
    const omittedArrays = shapes.flatMap((shape) =>
      shape.omittedArrayPaths.map((path) => ({ blockName: shape.name, path }))
    )
    for (const predecessor of predecessors) {
      const key = predecessor.blockName ?? predecessor.blockId
      if (!Object.hasOwn(mock, key)) {
        Object.defineProperty(mock, key, {
          value: {},
          enumerable: true,
          configurable: true,
          writable: true,
        })
      }
    }
    const unshapedMocks = Object.entries(mock)
      .filter(([, shape]) => Object.keys(shape).length === 0)
      .map(([name]) => name)

    const upstreamIds = new Set<string>()
    for (const dep of blockDeps) if (dep.blockId) upstreamIds.add(dep.blockId)
    for (const predecessor of predecessors) upstreamIds.add(predecessor.blockId)
    const childReturns = [...upstreamIds]
      .filter((id) => {
        const type = blocks[id]?.type
        return typeof type === 'string' && CHILD_WORKFLOW_BLOCK_TYPES.has(type)
      })
      .map((id) => ({ blockId: id, blockName: idToName.get(id), note: CHILD_RETURNS_NOTE }))

    return agentCliOk(
      JSON.stringify(
        {
          blockId,
          blockName: idToName.get(blockId),
          references: deps,
          predecessors,
          env: [...envs].sort(),
          mock,
          mockNote: MOCK_NOTE,
          ...(omittedArrays.length
            ? {
                mockOmittedArrays: omittedArrays,
                mockArrayNote: `These arrays exceed the ${MAX_MOCK_ARRAY_LENGTH}-element example limit; [] is a placeholder, not a complete mock. Supply actual representative data for the referenced indices.`,
              }
            : {}),
          ...(unshapedMocks.length
            ? {
                mockEmptyNote: `${unshapedMocks.join(', ')}: mocked as {} because no field of their output is read here — run_block only needs the entry present.`,
              }
            : {}),
          ...(childReturns.length ? { childReturns } : {}),
        },
        null,
        2
      )
    )
  },
}
