import { authInternalMock, authInternalMockFns } from '@sim/testing/mocks/auth-internal.mock'
import { fileParsersMock, fileParsersMockFns } from '@sim/testing/mocks/file-parsers.mock'
import {
  fileUtilsServerMock,
  fileUtilsServerMockFns,
} from '@sim/testing/mocks/file-utils-server.mock'
import { urlsMockFns } from '@sim/testing/mocks/urls.mock'
import { interruptibleSleep } from '@sim/utils/helpers'
import { PDFDocument } from 'pdf-lib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockExecuteMistralParse, mockAdmit } = vi.hoisted(() => ({
  mockExecuteMistralParse: vi.fn(),
  mockAdmit: vi.fn(),
}))

vi.mock('@/lib/core/rate-limiter/provider-admission', () => ({
  PROVIDER_QUOTA_COOLDOWN_MS: 300_000,
  ProviderQuotaExhaustedError: class ProviderQuotaExhaustedError extends Error {},
  isProviderQuotaExhausted: vi.fn().mockResolvedValue(false),
  recordProviderCooldown: vi.fn().mockResolvedValue(undefined),
  waitForProviderAdmission: mockAdmit,
}))

vi.mock('@/lib/auth/internal', () => authInternalMock)

vi.mock('@/lib/file-parsers', () => fileParsersMock)

vi.mock('@/lib/internal/mistral/operations', () => ({
  executeMistralParse: mockExecuteMistralParse,
}))

vi.mock('@/lib/uploads/utils/file.server', () => fileUtilsServerMock)

import { env } from '@/lib/core/config/env'
import { RESOLVED_SECRET_PROVENANCE_FIELD } from '@/lib/execution/private-tool-metadata'
import { processDocument } from '@/lib/knowledge/documents/processor'
import { runWithKnowledgeModelInputProvenance } from '@/lib/knowledge/model-input-provenance'

const mockParseBuffer = fileParsersMockFns.mockParseBuffer
const mockGenerateInternalToken = authInternalMockFns.mockGenerateInternalToken

const mockGetInternalApiBaseUrl = urlsMockFns.mockGetInternalApiBaseUrl

const mockDownloadFileFromUrl = fileUtilsServerMockFns.mockDownloadFileFromUrl

describe('knowledge document model-input provenance', () => {
  beforeEach(async () => {
    mockAdmit.mockReset().mockResolvedValue(undefined)
    const pdf = await PDFDocument.create()
    pdf.addPage()
    mockDownloadFileFromUrl.mockReset().mockResolvedValue(Buffer.from(await pdf.save()))
    mockParseBuffer.mockReset().mockResolvedValue({ content: '', metadata: { pageCount: 1 } })
    Object.assign(env, {
      OCR_PROVIDER: 'azure-mistral',
      OCR_AZURE_API_KEY: 'test-key',
      OCR_AZURE_ENDPOINT: 'https://example.openai.azure.com',
      OCR_AZURE_MODEL_NAME: 'mistral-ocr',
      MISTRAL_API_KEY: '',
    })
    mockGenerateInternalToken.mockResolvedValue('internal-token')
    mockGetInternalApiBaseUrl.mockReturnValue('http://sim.local')
    mockExecuteMistralParse.mockResolvedValue({
      success: true,
      output: {
        pages: [{ markdown: 'Extracted document text' }],
        usage_info: { pages_processed: 1 },
      },
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  /**
   * The refusal guards egress to an external model, so it is asserted against the
   * outbound request rather than the storage read. A PDF is now parsed locally
   * first and only reaches OCR when it has no usable text layer — local parsing is
   * not model input, as the case above establishes — so the bytes are read before
   * the projection is checked, and never leave the worker when it refuses.
   */
  it('rejects secret-bearing opaque document bytes before external OCR', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      runWithKnowledgeModelInputProvenance(
        undefined,
        () =>
          processDocument(
            'https://example.com/secret.pdf',
            'secret.pdf',
            'application/pdf',
            1024,
            200,
            100,
            { userId: 'user-1' }
          ),
        { opaqueInputSafe: false }
      )
    ).rejects.toThrow('Knowledge model input could not be safely projected')

    expect(fetchMock).not.toHaveBeenCalled()
    expect(mockAdmit).not.toHaveBeenCalled()
    expect(mockExecuteMistralParse).not.toHaveBeenCalled()
  })

  it('attaches exact-empty provenance to the internal Mistral OCR request', async () => {
    Object.assign(env, {
      OCR_PROVIDER: 'mistral',
      MISTRAL_API_KEY: 'mistral-key',
    })
    const processed = await runWithKnowledgeModelInputProvenance(
      undefined,
      () =>
        processDocument(
          'https://example.com/document.pdf',
          'document.pdf',
          'application/pdf',
          1024,
          200,
          1,
          { userId: 'user-1' }
        ),
      { opaqueInputSafe: true }
    )

    expect(processed.metadata.processingMethod).toBe('mistral-ocr')
    expect(mockExecuteMistralParse).toHaveBeenCalledOnce()
    const [requestBody, context] = mockExecuteMistralParse.mock.calls[0] as [
      Record<string, unknown>,
      { headers: Headers },
    ]
    const headers = context.headers
    expect(headers.get('x-sim-private-model-input-provenance')).toBe(
      'resolved-secret-provenance-v1'
    )
    expect(requestBody[RESOLVED_SECRET_PROVENANCE_FIELD]).toEqual({
      version: 1,
      complete: true,
      entries: [],
    })
  })
  it('bounds Azure OCR admission and response reading with one overall deadline', async () => {
    vi.useFakeTimers()
    const setTimer = vi.spyOn(globalThis, 'setTimeout')
    const clearTimer = vi.spyOn(globalThis, 'clearTimeout')
    mockDownloadFileFromUrl.mockResolvedValue(Buffer.from('synthetic image'))
    mockAdmit.mockImplementationOnce(() => interruptibleSleep(90_000))
    const cancelBody = vi.fn()
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(new ReadableStream({ cancel: cancelBody })))
    vi.stubGlobal('fetch', fetchMock)
    const pending = runWithKnowledgeModelInputProvenance(
      undefined,
      () =>
        processDocument(
          'https://example.com/fixture.png',
          'fixture.png',
          'image/png',
          1024,
          200,
          1,
          { userId: 'user-1' }
        ),
      { opaqueInputSafe: true }
    )
    const rejected = expect(pending).rejects.toMatchObject({ name: 'TimeoutError' })
    await vi.advanceTimersByTimeAsync(119_999)
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(cancelBody).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await rejected
    expect(cancelBody).toHaveBeenCalledOnce()
    expect(mockAdmit).toHaveBeenCalledOnce()
    /** Only this call's deadline timers: other work in the worker may hold fake timers too. */
    const deadlineTimers = setTimer.mock.results.filter(
      (_, index) => setTimer.mock.calls[index][1] === 120_000
    )
    expect(deadlineTimers).not.toHaveLength(0)
    for (const timer of deadlineTimers) expect(clearTimer).toHaveBeenCalledWith(timer.value)
  })
})
