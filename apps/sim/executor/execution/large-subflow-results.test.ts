import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { parse } from '@babel/parser'
import type { DelegatedPrincipal, SessionPrincipal } from '@sim/auth/principal'
import {
  createSerializedBlock,
  createSerializedWorkflow,
} from '@sim/testing/factories/serialized-block.factory'
import { isolatedVmMock, isolatedVmMockFns } from '@sim/testing/mocks/isolated-vm.mock'
import {
  largeValueMetadataMock,
  largeValueMetadataMockFns,
} from '@sim/testing/mocks/large-value-metadata.mock'
import { storageServiceMock, storageServiceMockFns } from '@sim/testing/mocks/storage-service.mock'
import { toolsMock, toolsMockFns } from '@sim/testing/mocks/tools.mock'
import { uploadsMock } from '@sim/testing/mocks/uploads.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { functionExecuteBodySchema } from '@/lib/api/contracts'
import type { IsolatedVMBrokerHandler } from '@/lib/execution/isolated-vm'
import { clearLargeValueCacheForTests } from '@/lib/execution/payloads/cache'
import { executeFunctionRequest } from '@/lib/function-execution/execute-request'
import { BlockType } from '@/executor/constants'
import { DAGExecutor } from '@/executor/execution/executor'
import { FunctionBlockHandler } from '@/executor/handlers/function/handler'
import type { SerializedWorkflow } from '@/serializer/types'
import { buildFunctionExecuteBody } from '@/tools/function/execute'

const { fetchPage } = vi.hoisted(() => ({ fetchPage: vi.fn() }))

vi.mock('@/tools', () => toolsMock)
vi.mock('@/lib/execution/isolated-vm', () => isolatedVmMock)
vi.mock('@/lib/execution/payloads/large-value-metadata', () => largeValueMetadataMock)
vi.mock('@/lib/uploads', () => uploadsMock)
vi.mock('@/lib/uploads/core/storage-service', () => storageServiceMock)

/** The Function block is real; the block inside the container returns the next page. */
vi.mock('@/executor/handlers/registry', () => ({
  createBlockHandlers: () => [
    new FunctionBlockHandler(),
    {
      canHandle: () => true,
      execute: async (_ctx: unknown, block: { metadata?: { name?: string } }) =>
        block.metadata?.name === 'Page' ? fetchPage() : {},
    },
  ],
}))

const PRINCIPAL: SessionPrincipal = { kind: 'session', userId: 'user-1', sessionId: 'session-1' }
const EXECUTION = {
  workspaceId: 'workspace-1',
  workflowId: 'workflow-1',
  executionId: 'execution-1',
}
const DELEGATED: DelegatedPrincipal = {
  kind: 'delegated',
  serviceId: 'executor',
  subjectUserId: 'user-1',
  workspaceId: EXECUTION.workspaceId,
  delegationId: 'function-test',
  audience: 'sim:function-executions',
  issuedAt: new Date(Date.now() - 1_000),
  expiresAt: new Date(Date.now() + 60_000),
  delegationContext: {
    kind: 'workflow_execution',
    workflowId: EXECUTION.workflowId,
    executionId: EXECUTION.executionId,
  },
}

type CallBroker = (name: string, args: unknown) => Promise<unknown>

/** The reader the sandbox installs as `sim.values.readNested`, taken from the worker that ships. */
function loadNestedValueReader(): (callBroker: CallBroker) => (value: unknown) => Promise<unknown> {
  const source = readFileSync(join(__dirname, '../../lib/execution/isolated-vm-worker.cjs'), 'utf8')
  const declaration = parse(source, { sourceType: 'script' }).program.body.find(
    (node) => node.type === 'FunctionDeclaration' && node.id?.name === 'createNestedValueReader'
  )
  return runInNewContext(`(${source.slice(declaration?.start ?? 0, declaration?.end ?? 0)})`)
}

const container = { id: 'pages', nodes: ['page'] }
const containers = {
  Loop: {
    type: BlockType.LOOP,
    startHandle: 'loop-start-source',
    exitHandle: 'loop-end-source',
    config: { loops: { pages: { ...container, iterations: 3, loopType: 'for' } }, parallels: {} },
  },
  /** One branch per batch, so earlier branches are already stored when the last one finishes. */
  Parallel: {
    type: BlockType.PARALLEL,
    startHandle: 'parallel-start-source',
    exitHandle: 'parallel-end-source',
    config: {
      loops: {},
      parallels: { pages: { ...container, count: 3, parallelType: 'count', batchSize: 1 } },
    },
  },
} as const

function readerWorkflow(kind: keyof typeof containers, code: string): SerializedWorkflow {
  const { type, startHandle, exitHandle, config } = containers[kind]
  return {
    ...createSerializedWorkflow(
      [
        createSerializedBlock({ id: 'start', name: 'start', type: BlockType.STARTER }),
        createSerializedBlock({ id: 'pages', name: 'Pages', type }),
        createSerializedBlock({ id: 'page', name: 'Page', type: BlockType.API }),
        createSerializedBlock({
          id: 'reader',
          name: 'Reader',
          type: BlockType.FUNCTION,
          params: { language: 'javascript', code },
        }),
      ],
      [
        { source: 'start', target: 'pages' },
        { source: 'pages', target: 'page', sourceHandle: startHandle },
        { source: 'pages', target: 'reader', sourceHandle: exitHandle },
      ]
    ),
    loops: config.loops,
    parallels: config.parallels,
  } as SerializedWorkflow
}

const text = (character: string) => ({ text: character.repeat(3.5 * 1024 * 1024) })

describe('subflow results over the large-value threshold', () => {
  beforeEach(() => {
    clearLargeValueCacheForTests()
    const stored = new Map<string, Buffer>()
    storageServiceMockFns.mockUploadFile.mockImplementation(async ({ customKey, file }) => {
      stored.set(customKey, file)
      return { key: customKey }
    })
    storageServiceMockFns.mockDownloadFile.mockImplementation(async ({ key }) => stored.get(key))
    largeValueMetadataMockFns.mockRegisterLargeValueOwner.mockResolvedValue(true)

    const createNestedValueReader = loadNestedValueReader()
    isolatedVmMockFns.mockExecuteInIsolatedVM.mockImplementation(
      async (
        request: { code: string; contextVariables: Record<string, unknown> },
        options: { brokers: Record<string, IsolatedVMBrokerHandler> }
      ) => ({
        result: await runInNewContext(`(async () => { ${request.code} })()`, {
          ...request.contextVariables,
          sim: {
            values: {
              readNested: createNestedValueReader(async (name, args) =>
                structuredClone(await options.brokers[name](args, 1))
              ),
            },
          },
        }),
        stdout: '',
      })
    )
    toolsMockFns.mockExecuteTool.mockImplementation(async (_toolId, params) => {
      const response = await executeFunctionRequest(
        { headers: new Headers(), signal: new AbortController().signal },
        functionExecuteBodySchema.parse(buildFunctionExecuteBody(params)),
        { attributedUserId: 'user-1', principal: DELEGATED }
      )
      return response.json()
    })
  })

  it.each(['Loop', 'Parallel'] as const)(
    'gives a JavaScript function every iteration of a %s, past what one read may load',
    async (kind) => {
      const note = 'n'.repeat(2 * 1024 * 1024)
      const rows = Array.from({ length: 5 }, () => [note])
      /** Over the threshold itself, so this list is stored apart from the list of rows. */
      rows[1] = Array(5).fill(note)
      /** Data shaped like a stored reference, but missing its kind. */
      const lookalike = { __simLargeValueRef: true, version: 1, id: 'lv_ABCDEFGHIJKL', size: 1 }
      fetchPage
        .mockResolvedValueOnce(text('a'))
        .mockResolvedValueOnce({ ...text('b'), lookalike })
        .mockResolvedValueOnce({ rows })

      const result = await new DAGExecutor({
        workflow: readerWorkflow(
          kind,
          `const pages = <pages.results>
           return pages.map(([page]) => page.rows
             ? page.rows.map((row) => row.map((note) => note.length))
             : [page.text[0], page.text.length, page.lookalike])`
        ),
        contextExtensions: { ...EXECUTION, principal: PRINCIPAL },
      }).execute(EXECUTION.workflowId)

      expect(result.error).toBeUndefined()
      expect(result.logs?.find((log) => log.blockId === 'reader')?.output?.result).toEqual([
        ['a', 3.5 * 1024 * 1024, null],
        ['b', 3.5 * 1024 * 1024, lookalike],
        rows.map((row) => row.map((entry) => entry.length)),
      ])
    }
  )
})
