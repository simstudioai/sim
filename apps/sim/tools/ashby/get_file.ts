import { ASHBY_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'

interface AshbyGetFileParams {
  apiKey: string
  fileHandle: string
  fileName?: string
}

export const getFileTool: InternalToolConfig<AshbyGetFileParams> = {
  id: 'ashby_get_file',
  name: 'Ashby Get File',
  description: 'Download a resume or attachment from an Ashby file handle as a managed file.',
  version: '1.0.0',
  effect: 'read',
  oauth: ASHBY_CREDENTIAL_OAUTH,
  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Ashby API key with read access to the file',
    },
    fileHandle: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Opaque handle from an Ashby resume or file record',
    },
    fileName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filename from the Ashby file record, including its extension',
    },
  },
  operation: {
    input: ({ apiKey, fileHandle, fileName }) => ({ apiKey, fileHandle, fileName }),
  },
  transformResponse: async (response) => {
    const data = await response.json()
    if (!data.success) throw new Error(data.error || 'Could not download the Ashby file')
    return { success: true, output: data.output }
  },
  outputs: {
    file: { type: 'file', description: 'Downloaded Ashby file stored in this execution' },
  },
}
