import {
  createExecutionContext,
  createMockResponse,
  inputValidationMock,
  inputValidationMockFns,
} from '@sim/testing'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)

import { executeMicrosoftWordTool } from '@/lib/internal/microsoft-word/execute-tool'
import { isInternalToolFileResult } from '@/lib/internal/tool-operations/file-result'
import type { InternalToolOperationCall } from '@/lib/internal/tool-operations/types'
import { buildDocxFromContent, DOCX_MIME_TYPE } from '@/lib/microsoft-word/document.server'

const { mockValidateUrlWithDNS, mockSecureFetchWithPinnedIP } = inputValidationMockFns

const PINNED_IP = '93.184.216.34'

const baseBody = {
  accessToken: 'token-123',
  documentId: 'doc-abc',
  content: 'Appended paragraph',
}

/** A Graph `driveItem` metadata response carrying a content tag. */
function itemResponse(cTag: string) {
  const body = {
    id: 'doc-abc',
    name: 'notes.docx',
    cTag,
    file: { mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  }
  return {
    ok: true,
    status: 200,
    statusText: '',
    headers: new Headers(),
    body: null,
    text: async () => JSON.stringify(body),
    json: async () => body,
    arrayBuffer: async () => new ArrayBuffer(0),
  }
}

/** A Graph content response carrying a real `.docx` package. */
async function docxResponse() {
  const buffer = await buildDocxFromContent('Existing paragraph')
  return {
    ok: true,
    status: 200,
    statusText: '',
    headers: new Headers(),
    body: null,
    text: async () => '',
    json: async () => ({}),
    arrayBuffer: async () =>
      buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
  }
}

function preconditionFailedResponse() {
  return {
    ok: false,
    status: 412,
    statusText: 'Precondition Failed',
    headers: new Headers(),
    body: null,
    text: async () => '',
    json: async () => ({}),
    arrayBuffer: async () => new ArrayBuffer(0),
  }
}

beforeEach(() => {
  mockValidateUrlWithDNS.mockResolvedValue({
    isValid: true,
    resolvedIP: PINNED_IP,
    originalHostname: 'graph.microsoft.com',
  })
})

function runTool(toolId: string, input: unknown) {
  const request: InternalToolOperationCall = {
    toolId,
    input,
    headers: new Headers(),
    context: createExecutionContext({ workflowId: 'workflow-1' }),
    requestId: 'request-1',
  }
  return executeMicrosoftWordTool(request)
}

async function executeTool(toolId: string, input: unknown): Promise<Response> {
  const result = await runTool(toolId, input)
  if (!(result instanceof Response)) throw new Error('Expected a JSON response')
  return result
}

const documentInput = { accessToken: 'token-123', documentId: 'doc-abc' }

/** A Graph `driveItem` metadata response for a `.docx` of the given byte size. */
function sizedItemResponse(size: number) {
  return createMockResponse({
    json: { id: 'doc-abc', name: 'report.docx', size, file: { mimeType: DOCX_MIME_TYPE } },
  })
}

/** A failed Graph request carrying a Graph error body. */
function graphErrorResponse(status: number, message: string) {
  return createMockResponse({ status, json: { error: { code: 'error', message } } })
}

function executeAppend(input: typeof baseBody): Promise<Response> {
  return executeTool('microsoft_word_append', input)
}

describe('Microsoft Word direct input validation', () => {
  it.each([{ folderId: 'not a valid id' }, { driveId: 'bad/../drive' }])(
    'rejects malformed create paths before provider work',
    async (extra) => {
      const response = await executeTool('microsoft_word_create', {
        accessToken: 'token-123',
        name: 'Document',
        content: 'Hello',
        ...extra,
      })

      expect(response.status).toBe(400)
      expect(mockSecureFetchWithPinnedIP).not.toHaveBeenCalled()
    }
  )
})

describe('Microsoft Word append operation', () => {
  it('refuses to overwrite when the service rejects the precondition', async () => {
    mockSecureFetchWithPinnedIP
      .mockResolvedValueOnce(itemResponse('tag-1'))
      .mockResolvedValueOnce(await docxResponse())
      .mockResolvedValueOnce(preconditionFailedResponse())

    const response = await executeAppend(baseBody)

    expect(response.status).toBe(409)
    const data = (await response.json()) as { success: boolean; error: string }
    expect(data.success).toBe(false)
    expect(data.error).toMatch(/no other change was overwritten/)

    /** A refused upload session prevents any content write. */
    expect(mockSecureFetchWithPinnedIP.mock.calls.some((call) => call[2]?.method === 'PUT')).toBe(
      false
    )
  })

  it('refuses to write Word bytes over a drive item that is not a .docx', async () => {
    const pdf = {
      id: 'doc-abc',
      name: 'invoice.pdf',
      cTag: 'tag-1',
      file: { mimeType: 'application/pdf' },
    }
    mockSecureFetchWithPinnedIP.mockResolvedValueOnce({
      ok: true,
      status: 200,
      statusText: '',
      headers: new Headers(),
      body: null,
      text: async () => JSON.stringify(pdf),
      json: async () => pdf,
      arrayBuffer: async () => new ArrayBuffer(0),
    })

    const response = await executeAppend(baseBody)

    expect(response.status).toBe(400)
    const data = (await response.json()) as { error: string }
    expect(data.error).toMatch(/not a Word document/)
    expect(mockSecureFetchWithPinnedIP.mock.calls.some((call) => call[2]?.method === 'PUT')).toBe(
      false
    )
  })

  it('refuses to write when Graph reports no version to compare against', async () => {
    const untagged = {
      id: 'doc-abc',
      name: 'notes.docx',
      file: {
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      },
    }
    mockSecureFetchWithPinnedIP.mockResolvedValueOnce({
      ok: true,
      status: 200,
      statusText: '',
      headers: new Headers(),
      body: null,
      text: async () => JSON.stringify(untagged),
      json: async () => untagged,
      arrayBuffer: async () => new ArrayBuffer(0),
    })

    const response = await executeAppend(baseBody)

    expect(response.status).toBe(409)
    const data = (await response.json()) as { error: string }
    expect(data.error).toMatch(/did not report a version/)
    expect(mockSecureFetchWithPinnedIP.mock.calls.some((call) => call[2]?.method === 'PUT')).toBe(
      false
    )
  })
})

describe('Microsoft Word export PDF operation', () => {
  it('names the 2 MB conversion limit when a larger document fails to convert', async () => {
    mockSecureFetchWithPinnedIP
      .mockResolvedValueOnce(sizedItemResponse(3 * 1024 * 1024))
      .mockResolvedValueOnce(graphErrorResponse(406, 'Conversion failed'))

    const response = await executeTool('microsoft_word_export_pdf', documentInput)

    expect(response.status).toBe(406)
    const data = (await response.json()) as { error: string }
    expect(data.error).toMatch(/"report\.docx" is 3 MB/)
    expect(data.error).toMatch(/2 MB limit/)
    expect(data.error).toMatch(/Conversion failed/)
  })

  it.each([
    { case: 'a document within the limit', size: 1024 * 1024, status: 406 },
    { case: 'an expired token on a larger document', size: 3 * 1024 * 1024, status: 401 },
  ])('passes a failure on $case through unchanged', async ({ size, status }) => {
    mockSecureFetchWithPinnedIP
      .mockResolvedValueOnce(sizedItemResponse(size))
      .mockResolvedValueOnce(graphErrorResponse(status, 'Graph said no'))

    const response = await executeTool('microsoft_word_export_pdf', documentInput)

    expect(response.status).toBe(status)
    const data = (await response.json()) as { error: string }
    expect(data.error).toMatch(/Graph said no/)
    expect(data.error).not.toMatch(/2 MB/)
  })

  it('still converts a document over 2 MB when Graph accepts it', async () => {
    mockSecureFetchWithPinnedIP
      .mockResolvedValueOnce(sizedItemResponse(3 * 1024 * 1024))
      .mockResolvedValueOnce(await docxResponse())

    const result = await runTool('microsoft_word_export_pdf', documentInput)

    expect(isInternalToolFileResult(result)).toBe(true)
    if (!isInternalToolFileResult(result)) return
    expect(result.files[0]?.name).toBe('report.pdf')
    expect(result.files[0]?.mimeType).toBe('application/pdf')
  })
})

describe('Microsoft Word download operation', () => {
  it('returns the original .docx bytes as a file', async () => {
    const docx = await docxResponse()
    const expectedBytes = Buffer.from(await docx.arrayBuffer())
    mockSecureFetchWithPinnedIP
      .mockResolvedValueOnce(sizedItemResponse(expectedBytes.length))
      .mockResolvedValueOnce(docx)

    const result = await runTool('microsoft_word_download', documentInput)

    expect(isInternalToolFileResult(result)).toBe(true)
    if (!isInternalToolFileResult(result)) return
    expect(result.files[0]?.name).toBe('report.docx')
    expect(result.files[0]?.mimeType).toBe(DOCX_MIME_TYPE)
    expect(Buffer.compare(result.files[0]?.buffer ?? Buffer.alloc(0), expectedBytes)).toBe(0)
    const contentCall = mockSecureFetchWithPinnedIP.mock.calls[1]
    expect(contentCall?.[0]).toMatch(/\/items\/doc-abc\/content$/)
    expect(contentCall?.[2]?.stripAuthOnRedirect).toBe(true)
  })
})
