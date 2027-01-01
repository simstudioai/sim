import { describeExpensifyError } from '@/tools/expensify/errors'
import type {
  ExpensifyDownloadFileParams,
  ExpensifyDownloadFileResponse,
} from '@/tools/expensify/types'
import {
  EXPENSIFY_AUTH_PARAMS,
  EXPENSIFY_ERROR_EXTRACTOR,
  EXPENSIFY_OAUTH,
  expensifyRequest,
  expensifyText,
  isExpensifyReply,
  optionalExpensifyText,
} from '@/tools/expensify/utils'
import type { ToolConfig } from '@/tools/types'

const FILE_SYSTEMS = new Set(['integrationServer', 'reconciliation'])

const MIME_TYPES: Record<string, string> = {
  csv: 'text/csv',
  txt: 'text/plain',
  json: 'application/json',
  xml: 'application/xml',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
}

/** Longest body that can be one of Expensify's `{ responseCode, responseMessage }` failures. */
const MAX_FAILURE_BYTES = 4096

/**
 * Expensify answers a failed download with HTTP 200 and a JSON reply instead of the file, so a
 * small body made only of `responseCode` and `responseMessage` is that failure.
 */
function failureIn(buffer: Buffer): string | undefined {
  if (buffer.length > MAX_FAILURE_BYTES) return undefined
  let data: unknown
  try {
    data = JSON.parse(buffer.toString('utf-8'))
  } catch {
    return undefined
  }
  if (!isExpensifyReply(data)) return undefined
  if (!Object.keys(data).every((key) => key === 'responseCode' || key === 'responseMessage')) {
    return undefined
  }
  return describeExpensifyError(data) ?? 'Expensify could not download the file'
}

/** The download's name without any path, as the export job named it. */
function baseName(fileName: string): string {
  return fileName.split(/[\\/]/).pop()?.trim() || 'expensify-export'
}

/** https://integrations.expensify.com/Integration-Server/doc/#downloader */
export const expensifyDownloadFileTool: ToolConfig<
  ExpensifyDownloadFileParams,
  ExpensifyDownloadFileResponse
> = {
  id: 'expensify_download_file',
  name: 'Expensify Download Export File',
  description:
    'Download a file made by Export Reports or Export Card Reconciliation, by the file name the export returned.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: EXPENSIFY_ERROR_EXTRACTOR,
  oauth: EXPENSIFY_OAUTH,
  params: {
    ...EXPENSIFY_AUTH_PARAMS,
    fileName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'File name returned by the export',
    },
    fileSystem: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Where the file was made: integrationServer (default) for Export Reports, or reconciliation for Export Card Reconciliation',
    },
  },
  request: expensifyRequest(
    (params) => {
      const fileSystem = optionalExpensifyText(params.fileSystem)
      if (fileSystem !== undefined && !FILE_SYSTEMS.has(fileSystem)) {
        throw new Error('File system must be integrationServer or reconciliation')
      }
      return {
        job: {
          type: 'download',
          fileName: expensifyText(params.fileName, 'File name'),
          fileSystem,
        },
      }
    },
    { retry: true, binary: true }
  ),
  transformResponse: async (response, params) => {
    const buffer = Buffer.from(await response.arrayBuffer())
    const failure = failureIn(buffer)
    if (failure) throw new Error(failure)
    const name = baseName(params?.fileName ?? '')
    const extension = name.includes('.') ? name.split('.').pop()?.toLowerCase() : undefined
    return {
      success: true,
      output: {
        file: {
          name,
          mimeType:
            (extension && MIME_TYPES[extension]) ||
            response.headers.get('content-type') ||
            'application/octet-stream',
          data: buffer,
          size: buffer.length,
        },
      },
    }
  },
  outputs: {
    file: { type: 'file', description: 'The downloaded export file' },
  },
}
