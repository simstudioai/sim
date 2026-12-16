import type { InternalToolConfig, ToolResponse } from '@/tools/types'

interface FileAppendParams {
  fileName: string
  folderPath?: string
  folderPaths?: string[]
  includeSubfolders?: boolean
  content: string
  workspaceId?: string
}

export const fileAppendTool: InternalToolConfig<FileAppendParams, ToolResponse> = {
  id: 'file_append',
  name: 'File Append',
  description:
    'Append content to an existing workspace file. The file must already exist. Content is added to the end of the file.',
  version: '1.0.0',
  effect: 'write',
  contentUse: 'none',

  params: {
    fileName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Name of an existing workspace file to append to.',
    },
    folderPath: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: `Single folder in which to resolve the file name. Canonical folder path, percent-encoded, e.g. "/Reports/Q3%20Results". The workspace root is "/". Use folderPaths for multiple folders; do not provide both fields.`,
    },
    folderPaths: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      maxItems: 64,
      items: { type: 'string' },
      description:
        'Folders to search for the named file. The name must resolve to exactly one file across the selected scopes. Do not provide folderPath as well.',
    },
    includeSubfolders: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Whether the folder scope includes nested folders. Defaults to true; set false to target only files directly in the folder.',
    },
    content: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The text content to append to the file.',
    },
  },

  operation: {
    input: (params) => ({
      operation: 'append',
      fileName: params.fileName,
      folderPath: params.folderPath?.trim() || undefined,
      folderPaths: params.folderPaths,
      includeSubfolders: params.includeSubfolders,
      content: params.content,
      workspaceId: params.workspaceId,
    }),
    secretProvenance: {
      request: () => [{ key: 'content', inputPaths: [['content']] }],
    },
  },

  transformResponse: async (response) => {
    const data = await response.json()
    if (!response.ok || !data.success) {
      return { success: false, output: {}, error: data.error || 'Failed to append to file' }
    }
    return { success: true, output: data.data }
  },

  outputs: {
    id: { type: 'string', description: 'File ID' },
    name: { type: 'string', description: 'File name' },
    size: { type: 'number', description: 'File size in bytes' },
    url: { type: 'string', description: 'URL to access the file', optional: true },
    version: { type: 'number', description: 'Version number of the content this write recorded' },
    revision: {
      type: 'string',
      description:
        'Opaque token for the content this write produced. Pass it back as expectedRevision to make a later write conditional on nothing having changed since.',
    },
  },
}
