import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import {
  executionPayloadStoreMock,
  executionPayloadStoreMockFns,
} from '@sim/testing/mocks/execution-payload-store.mock'
import { maskClientMock, maskClientMockFns } from '@sim/testing/mocks/mask-client.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockCompact } = vi.hoisted(() => ({
  mockCompact: vi.fn(),
}))

vi.mock('@/lib/execution/payloads/store', () => executionPayloadStoreMock)
vi.mock('@/lib/execution/payloads/serializer', () => ({
  compactExecutionPayload: mockCompact,
}))
vi.mock('@/lib/execution/payloads/materialization.server', () => {
  const maxInlineMaterializationBytes = 16 * 1024 * 1024
  return {
    assertInlineMaterializationSize: (size: number, maxBytes?: number) => {
      if (size > (maxBytes ?? maxInlineMaterializationBytes)) {
        throw new Error('Execution memory limit exceeded. Reduce payload size and try again.')
      }
    },
  }
})
vi.mock('@/lib/guardrails/mask-client', () => maskClientMock)

import type { LargeArrayManifest } from '@/lib/execution/payloads/large-array-manifest'
import { isLargeArrayManifest } from '@/lib/execution/payloads/large-array-manifest-metadata'
import { maskPIIBatchViaHttp } from '@/lib/guardrails/mask-client'
import {
  redactLargeValueRefs,
  redactLargeValueRefsInValue,
} from '@/lib/logs/execution/pii-large-values'
import { PiiRedactionError } from '@/lib/logs/execution/pii-redaction'

const mockMaskBatch = maskClientMockFns.mockMaskPIIBatchViaHttp
const mockMaterializeRef = executionPayloadStoreMockFns.mockMaterializeLargeValueRef
const mockStoreLargeValue = executionPayloadStoreMockFns.mockStoreLargeValue

const REF = {
  __simLargeValueRef: true,
  version: 1,
  id: 'lv_abcdef123456',
  kind: 'object',
  size: 9_000_000,
} as const

const STORE = { workspaceId: 'ws-1', workflowId: 'wf-1', executionId: 'ex-1', userId: 'u-1' }

/** Chunk arrays keyed by ref id, served by mockMaterializeRef and captured by mockStoreLargeValue. */
const chunkData = new Map<string, unknown>()
let storedRefCounter = 0

function makeChunkRef(id: string, size: number, kind = 'array') {
  return { __simLargeValueRef: true, version: 1, id, kind, size } as const
}

function makeManifest(
  chunks: Array<{ id: string; size: number; items: unknown[] }>
): LargeArrayManifest {
  for (const chunk of chunks) {
    chunkData.set(chunk.id, chunk.items)
  }
  return {
    __simLargeArrayManifest: true,
    version: 2,
    kind: 'array',
    totalCount: chunks.reduce((sum, c) => sum + c.items.length, 0),
    chunkCount: chunks.length,
    byteSize: chunks.reduce((sum, c) => sum + c.size, 0),
    chunks: chunks.map((c) => ({
      ref: makeChunkRef(c.id, c.size),
      count: c.items.length,
      byteSize: c.size,
    })),
    preview: [{ note: 'raw unmasked preview' }],
  }
}

function installDefaultMocks() {
  mockMaskBatch.mockImplementation(async (texts: string[]) => ({
    masked: texts.map((t) => `MASKED(${t})`),
    scrubbedCount: 0,
  }))
  // compact echoes its input so we can assert the masked content is what's re-stored.
  mockCompact.mockImplementation(async (value: unknown) => value)
  mockMaterializeRef.mockImplementation(async (ref: { id: string }) => chunkData.get(ref.id))
  mockStoreLargeValue.mockImplementation(async (value: unknown, _json: string, size: number) => {
    const id = `lv_${String(storedRefCounter++).padStart(12, '0')}`
    chunkData.set(id, value)
    return { __simLargeValueRef: true, version: 1, id, kind: 'array', size }
  })
}

beforeEach(() => {
  chunkData.clear()
  storedRefCounter = 0
  installDefaultMocks()
})

describe('redactLargeValueRefs', () => {
  it('hydrates, masks, and re-stores a large-value ref (content preserved, PII masked)', async () => {
    chunkData.set(REF.id, { note: 'contact bob', id: 42 })

    const result = await redactLargeValueRefs(
      { finalOutput: REF },
      { entityTypes: ['PERSON'], language: 'en', store: STORE }
    )

    expect(mockMaterializeRef).toHaveBeenCalledWith(
      REF,
      expect.objectContaining({
        executionId: 'ex-1',
        trackReference: false,
        maxBytes: 64 * 1024 * 1024,
      })
    )
    expect(result.finalOutput).toEqual({ note: 'MASKED(contact bob)', id: 42 })
    expect(mockCompact).toHaveBeenCalledTimes(1)
  })

  it('falls back to the marker when a ref cannot be materialized', async () => {
    mockMaterializeRef.mockResolvedValue(undefined)
    const result = await redactLargeValueRefs(
      { finalOutput: REF },
      { entityTypes: [], language: 'en', store: STORE }
    )
    expect(result.finalOutput).toBe('[REDACTION_FAILED]')
    expect(mockCompact).not.toHaveBeenCalled()
  })

  it('falls back to the marker when re-store throws (never leaks)', async () => {
    chunkData.set(REF.id, { note: 'secret@x.com' })
    mockCompact.mockRejectedValueOnce(new Error('s3 down'))
    const result = await redactLargeValueRefs(
      { finalOutput: REF },
      { entityTypes: [], language: 'en', store: STORE }
    )
    expect(result.finalOutput).toBe('[REDACTION_FAILED]')
  })

  it('aborts (throws) when one of several refs fails in throw mode', async () => {
    const refA = { ...REF, id: 'lv_aaaaaaaaaaaa' }
    const refB = { ...REF, id: 'lv_bbbbbbbbbbbb' }
    // refA materializes fine; refB can't — in throw mode the whole redaction must abort.
    chunkData.set(refA.id, { note: 'ok' })

    await expect(
      redactLargeValueRefs(
        { finalOutput: refA, traceSpans: [{ output: refB }] },
        { entityTypes: [], language: 'en', store: STORE, onFailure: 'throw' }
      )
    ).rejects.toBeInstanceOf(PiiRedactionError)
  })

  it('masks a single ref past the inline ceiling with the raised durable budget', async () => {
    const bigRef = { ...REF, id: 'lv_bigbigbigbig', size: 30 * 1024 * 1024 }
    chunkData.set(bigRef.id, { note: 'ssn 123-45-6789' })

    const result = await redactLargeValueRefs(
      { finalOutput: bigRef },
      { entityTypes: [], language: 'en', store: STORE, onFailure: 'throw' }
    )

    expect(mockMaterializeRef).toHaveBeenCalledWith(
      bigRef,
      expect.objectContaining({ maxBytes: 64 * 1024 * 1024 })
    )
    expect(result.finalOutput).toEqual({ note: 'MASKED(ssn 123-45-6789)' })
  })

  it('completes an oversized ref whose content nests another oversized ref (no gate deadlock)', async () => {
    const outer = { ...REF, id: 'lv_outerbig1234', size: 30 * 1024 * 1024 }
    const inner = { ...REF, id: 'lv_innerbig1234', size: 20 * 1024 * 1024 }
    chunkData.set(outer.id, { note: 'outer bob', deep: inner })
    chunkData.set(inner.id, { note: 'inner amy' })

    const result = await redactLargeValueRefs(
      { finalOutput: outer },
      { entityTypes: [], language: 'en', store: STORE, onFailure: 'throw' }
    )

    expect(result.finalOutput).toEqual({
      note: 'MASKED(outer bob)',
      deep: { note: 'MASKED(inner amy)' },
    })
  })
})

describe('redactManifest — chunk-wise', () => {
  it('masks a >16MB manifest chunk-by-chunk without tripping the inline ceiling', async () => {
    const manifest = makeManifest([
      { id: 'lv_chunk0chunk0', size: 9_000_000, items: [{ note: 'alpha' }, { note: 'beta' }] },
      { id: 'lv_chunk1chunk1', size: 9_000_000, items: [{ note: 'gamma' }, { note: 'delta' }] },
      { id: 'lv_chunk2chunk2', size: 9_000_000, items: [{ note: 'omega' }] },
    ])

    const result = await redactLargeValueRefs(
      { finalOutput: manifest },
      { entityTypes: ['PERSON'], language: 'en', store: STORE, onFailure: 'throw' }
    )

    const masked = result.finalOutput as LargeArrayManifest
    expect(isLargeArrayManifest(masked)).toBe(true)
    expect(masked.totalCount).toBe(5)

    const maskedItems = masked.chunks.flatMap((chunk) => chunkData.get(chunk.ref.id) as unknown[])
    expect(maskedItems).toEqual([
      { note: 'MASKED(alpha)' },
      { note: 'MASKED(beta)' },
      { note: 'MASKED(gamma)' },
      { note: 'MASKED(delta)' },
      { note: 'MASKED(omega)' },
    ])
    // Manifests re-store through the manifest writer, never the whole-value serializer.
    expect(mockCompact).not.toHaveBeenCalled()
    // One hydration per source chunk, read-only and with the raised per-chunk budget.
    const chunkReads = mockMaterializeRef.mock.calls.filter(([ref]) =>
      String((ref as { id: string }).id).startsWith('lv_chunk')
    )
    expect(chunkReads).toHaveLength(3)
    for (const [, context] of chunkReads) {
      expect(context).toMatchObject({ trackReference: false, maxBytes: 64 * 1024 * 1024 })
    }
  })

  it('derives the rebuilt preview from masked items, never the raw source preview', async () => {
    const manifest = makeManifest([
      { id: 'lv_chunk0chunk0', size: 9_000_000, items: [{ note: 'bob smith' }] },
      { id: 'lv_chunk1chunk1', size: 9_000_000, items: [{ note: 'amy jones' }] },
    ])

    const result = await redactLargeValueRefs(
      { finalOutput: manifest },
      { entityTypes: ['PERSON'], language: 'en', store: STORE }
    )

    const masked = result.finalOutput as LargeArrayManifest
    expect(masked.preview).toEqual([{ note: 'MASKED(bob smith)' }])
  })

  it('recursively masks a nested large-value ref inside a chunk item', async () => {
    const nestedRef = { ...REF, id: 'lv_nestednested' }
    chunkData.set(nestedRef.id, { note: 'nested bob' })
    const manifest = makeManifest([
      { id: 'lv_chunk0chunk0', size: 9_000_000, items: [{ note: 'top', deep: nestedRef }] },
    ])

    const result = await redactLargeValueRefs(
      { finalOutput: manifest },
      { entityTypes: [], language: 'en', store: STORE }
    )

    const masked = result.finalOutput as LargeArrayManifest
    const [item] = chunkData.get(masked.chunks[0].ref.id) as Array<Record<string, unknown>>
    expect(item.note).toBe('MASKED(top)')
    expect(item.deep).toEqual({ note: 'MASKED(nested bob)' })
  })

  describe('partial chunk failure', () => {
    it('scrubs the whole manifest to the marker in scrub mode', async () => {
      const manifest = makeManifest([
        { id: 'lv_chunk0chunk0', size: 9_000_000, items: [{ note: 'ok' }] },
        { id: 'lv_chunk1chunk1', size: 9_000_000, items: [{ note: 'lost' }] },
      ])
      chunkData.delete('lv_chunk1chunk1')

      const result = await redactLargeValueRefs(
        { finalOutput: manifest },
        { entityTypes: [], language: 'en', store: STORE }
      )

      expect(result.finalOutput).toBe('[REDACTION_FAILED]')
    })
  })

  it('fails fast when a chunk materializes with the wrong item count', async () => {
    const manifest = makeManifest([
      { id: 'lv_chunk0chunk0', size: 9_000_000, items: [{ note: 'a' }, { note: 'b' }] },
    ])
    chunkData.set('lv_chunk0chunk0', [{ note: 'a' }])

    const result = await redactLargeValueRefs(
      { finalOutput: manifest },
      { entityTypes: [], language: 'en', store: STORE }
    )

    expect(result.finalOutput).toBe('[REDACTION_FAILED]')
  })
})

describe('encoded file bodies inside large values', () => {
  const encodedFile = Buffer.from(
    Array.from({ length: 48 * 1024 }, (_, i) => (i * 7919 + 13) % 256)
  ).toString('base64')

  it('replaces them in the execution log', async () => {
    chunkData.set(REF.id, { file: encodedFile, note: 'contact bob' })

    const result = await redactLargeValueRefs(
      { finalOutput: REF },
      { entityTypes: ['PERSON'], language: 'en', store: STORE }
    )

    expect(result.finalOutput).toEqual({
      file: '[BINARY_CONTENT_REDACTED]',
      note: 'MASKED(contact bob)',
    })
  })

  it('masks them as text in live block state', async () => {
    chunkData.set(REF.id, { file: encodedFile })

    const result = await redactLargeValueRefsInValue(
      { 'block-1': { output: REF } },
      { entityTypes: ['PERSON'], language: 'en', store: STORE, onFailure: 'throw' }
    )

    expect(result).toEqual({ 'block-1': { output: { file: `MASKED(${encodedFile})` } } })
  })
})

describe('mask priority', () => {
  it('masks large values in the execution log as background work and live ones as interactive work', async () => {
    chunkData.set(REF.id, { note: 'contact bob' })

    await redactLargeValueRefs(
      { finalOutput: REF },
      { entityTypes: [], language: 'en', store: STORE }
    )
    await redactLargeValueRefsInValue(
      { 'block-1': { output: REF } },
      { entityTypes: [], language: 'en', store: STORE, onFailure: 'throw' }
    )

    expect(vi.mocked(maskPIIBatchViaHttp).mock.calls.map((call) => call[4]?.priority)).toEqual([
      'background',
      'interactive',
    ])
  })
})

describe('redactLargeValueRefsInValue (arbitrary blockStates)', () => {
  it('hydrates + re-stores a ref nested in a non-RedactablePayload shape', async () => {
    chunkData.set(REF.id, { note: 'contact bob' })
    const blockStates = { 'block-1': { output: REF }, 'block-2': { output: { plain: 'hi' } } }

    const result = await redactLargeValueRefsInValue(blockStates, {
      entityTypes: ['PERSON'],
      language: 'en',
      store: STORE,
    })

    expect((result as any)['block-1'].output).toEqual({ note: 'MASKED(contact bob)' })
    expect((result as any)['block-2'].output).toEqual({ plain: 'hi' })
  })

  it('throws PiiRedactionError on failure when onFailure is throw (aborts resume, no marker)', async () => {
    mockMaterializeRef.mockResolvedValue(undefined)

    await expect(
      redactLargeValueRefsInValue(
        { 'block-1': { output: REF } },
        { entityTypes: [], language: 'en', store: STORE, onFailure: 'throw' }
      )
    ).rejects.toBeInstanceOf(PiiRedactionError)
  })
})

describe('redactLargeValueRefs with PII_REF_CONCURRENCY set', () => {
  afterEach(() => {
    resetEnvMock()
    vi.resetModules()
  })

  it('masks refs when the deployment sets the ref concurrency (env values arrive as strings)', async () => {
    setEnv({ PII_REF_CONCURRENCY: '2' })
    vi.resetModules()
    const { redactLargeValueRefs: redactWithConfiguredConcurrency } =
      await import('@/lib/logs/execution/pii-large-values')
    chunkData.set(REF.id, { note: 'contact bob', id: 42 })

    const result = await redactWithConfiguredConcurrency(
      { finalOutput: REF },
      { entityTypes: ['PERSON'], language: 'en', store: STORE }
    )

    expect(result.finalOutput).toEqual({ note: 'MASKED(contact bob)', id: 42 })
  })
})
