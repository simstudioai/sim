import { utf8ByteLength } from '@sim/utils/paste'
import type { InternalToolConfig, ToolResponse } from '@/tools/types'

interface FileWriteParams {
  fileName?: string
  folderPath?: string
  content?: string
  encoding?: 'utf-8' | 'base64'
  fileInput?: unknown
  contentType?: string
  overwrite?: boolean
  expectedRevision?: string
  workspaceId?: string
}

export const fileWriteTool: InternalToolConfig<FileWriteParams, ToolResponse> = {
  id: 'file_write',
  name: 'File Write',
  description:
    'Create a new workspace file from text, from base64-encoded bytes, or from an existing file. If a file with the same name already exists, a numeric suffix is added (e.g., "data (1).csv") unless overwrite is enabled.',
  version: '1.0.0',
  effect: 'write',
  contentUse: 'none',

  params: {
    fileName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'File name (e.g., "data.csv"). Required when writing text; optional when storing a file, which keeps its own name unless this overrides it. If the name already exists, a numeric suffix is added automatically unless overwrite is enabled.',
    },
    folderPath: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: `Folder to create the file in. Omit for the workspace root. Canonical folder path, percent-encoded, e.g. "/Reports/Q3%20Results". The workspace root is "/".`,
    },
    content: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'The content to write to the file: text, or base64 when encoding is "base64". Provide exactly one of content or fileInput.',
    },
    encoding: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description:
        'How content is encoded: "utf-8" (default) for text, or "base64" for the bytes of a binary file such as a .docx or .png built by an earlier block. Base64 must use the standard alphabet with padding and no whitespace or data: prefix.',
    },
    fileInput: {
      type: 'file',
      required: false,
      visibility: 'user-or-llm',
      description:
        'An existing file to store in the workspace, such as one produced by an earlier tool. Use this for anything that is not text — PDFs, images, audio, archives. Provide exactly one of content or fileInput.',
    },
    contentType: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description:
        'MIME type for new files (e.g., "text/plain"). Auto-detected from the file extension, or taken from the stored file, if omitted.',
    },
    overwrite: {
      type: 'boolean',
      required: false,
      visibility: 'user-only',
      description:
        'Replace the contents of an existing file at the exact target path (folder and name) instead of creating a suffixed copy. Creates the file when that path does not exist yet.',
    },
    expectedRevision: {
      type: 'string',
      required: false,
      visibility: 'llm-only',
      description:
        'Refuse the write unless the file still holds the content this revision names, as returned by Get File or an earlier write. Use it so an edit computed from what you read cannot overwrite someone else\u2019s change.',
    },
  },

  operation: {
    input: (params) => ({
      operation: 'write',
      fileName: params.fileName,
      folderPath: params.folderPath?.trim() || undefined,
      content: params.content,
      encoding: params.encoding,
      fileInput: params.fileInput,
      contentType: params.contentType,
      overwrite: params.overwrite,
      expectedRevision: params.expectedRevision,
      workspaceId: params.workspaceId,
    }),
    secretProvenance: {
      /**
       * Only `content`, text or base64, carries caller-authored bytes. A stored file's bytes come
       * from an already-tracked object, whose own provenance follows it rather than being
       * re-derived from this request.
       */
      request: () => [{ key: 'content', inputPaths: [['content']] }],
    },
  },

  /**
   * A dry run's placeholder names the file the call asks for (a write that would collide is
   * suffixed live) and sizes the text it writes, as masked; the size of base64 or a stored file,
   * and a stored file's name unless `fileName` overrides it, stay placeholders.
   */
  dryRunOutput: ({ fileName, content, encoding }) => ({
    name: fileName,
    size: content === undefined || encoding === 'base64' ? undefined : utf8ByteLength(content),
  }),

  transformResponse: async (response) => {
    const data = await response.json()
    if (!response.ok || !data.success) {
      return { success: false, output: {}, error: data.error || 'Failed to write file' }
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
