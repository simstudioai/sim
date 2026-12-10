import { toBooleanFromInput } from '@sim/utils/coerce'
import type {
  GoogleDocsTableDimensionResponse,
  GoogleDocsToolParams,
} from '@/tools/google_docs/types'
import { DOCUMENT_METADATA_OUTPUT } from '@/tools/google_docs/types'
import {
  batchUpdateUrl,
  jsonAuthHeaders,
  readBatchUpdateResponse,
  requireIndex,
  resolveTabId,
} from '@/tools/google_docs/utils'
import type { ToolConfig } from '@/tools/types'

type TableDimensionTool = ToolConfig<GoogleDocsToolParams, GoogleDocsTableDimensionResponse>
type TableParams = TableDimensionTool['params']

/** `TableCellLocation` of the reference cell: the table's start index plus a row and column. */
function buildTableCellLocation(params: GoogleDocsToolParams) {
  const tabId = resolveTabId(params.tabId)
  const index = requireIndex(params.tableStartIndex, 'tableStartIndex')
  if (index < 1) {
    throw new Error('tableStartIndex must be at least 1')
  }
  return {
    tableStartLocation: { index, ...(tabId ? { tabId } : {}) },
    rowIndex: requireIndex(params.rowIndex ?? 0, 'rowIndex'),
    columnIndex: requireIndex(params.columnIndex ?? 0, 'columnIndex'),
  }
}

const TABLE_PARAMS: TableParams = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'The access token for the Google Docs API',
  },
  documentId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'The ID of the document holding the table',
  },
  tableStartIndex: {
    type: 'number',
    required: true,
    visibility: 'user-or-llm',
    description:
      "The index where the table starts: a startIndex from Read Document's tables output (or the tab's tables when reading every tab)",
  },
  rowIndex: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Zero-based row index of the reference cell. Default: 0',
  },
  columnIndex: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Zero-based column index of the reference cell. Default: 0',
  },
  tabId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'ID of the tab holding the table (from Read with includeTabsContent). When omitted, the first tab is used.',
  },
}

async function transformTableResponse(response: Response) {
  const { metadata } = await readBatchUpdateResponse(response)
  return { success: true, output: { updatedContent: true, metadata } }
}

export const insertTableRowTool: TableDimensionTool = {
  id: 'google_docs_insert_table_row',
  name: 'Insert Table Row in Google Docs Document',
  description:
    'Insert an empty row into a table in a Google Docs document, above or below the row of a reference cell.',
  version: '1.0',
  effect: 'write',
  oauth: { required: true, provider: 'google-docs' },
  params: {
    ...TABLE_PARAMS,
    insertBelow: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'When true, the row is inserted below the reference cell; otherwise above. Default: false',
    },
  },
  request: {
    url: batchUpdateUrl,
    method: 'POST',
    headers: jsonAuthHeaders,
    body: (params) => ({
      requests: [
        {
          insertTableRow: {
            tableCellLocation: buildTableCellLocation(params),
            insertBelow: toBooleanFromInput(params.insertBelow) ?? false,
          },
        },
      ],
    }),
  },
  transformResponse: transformTableResponse,
  outputs: {
    updatedContent: {
      type: 'boolean',
      description: 'Indicates if the row was inserted successfully',
    },
    metadata: DOCUMENT_METADATA_OUTPUT,
  },
}

export const insertTableColumnTool: TableDimensionTool = {
  id: 'google_docs_insert_table_column',
  name: 'Insert Table Column in Google Docs Document',
  description:
    'Insert an empty column into a table in a Google Docs document, left or right of the column of a reference cell.',
  version: '1.0',
  effect: 'write',
  oauth: { required: true, provider: 'google-docs' },
  params: {
    ...TABLE_PARAMS,
    insertRight: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'When true, the column is inserted to the right of the reference cell; otherwise to the left. Default: false',
    },
  },
  request: {
    url: batchUpdateUrl,
    method: 'POST',
    headers: jsonAuthHeaders,
    body: (params) => ({
      requests: [
        {
          insertTableColumn: {
            tableCellLocation: buildTableCellLocation(params),
            insertRight: toBooleanFromInput(params.insertRight) ?? false,
          },
        },
      ],
    }),
  },
  transformResponse: transformTableResponse,
  outputs: {
    updatedContent: {
      type: 'boolean',
      description: 'Indicates if the column was inserted successfully',
    },
    metadata: DOCUMENT_METADATA_OUTPUT,
  },
}

export const deleteTableRowTool: TableDimensionTool = {
  id: 'google_docs_delete_table_row',
  name: 'Delete Table Row in Google Docs Document',
  description:
    'Delete the row of a reference cell from a table in a Google Docs document. Deleting the last row deletes the whole table.',
  version: '1.0',
  effect: 'write',
  oauth: { required: true, provider: 'google-docs' },
  params: TABLE_PARAMS,
  request: {
    url: batchUpdateUrl,
    method: 'POST',
    headers: jsonAuthHeaders,
    body: (params) => ({
      requests: [{ deleteTableRow: { tableCellLocation: buildTableCellLocation(params) } }],
    }),
  },
  transformResponse: transformTableResponse,
  outputs: {
    updatedContent: {
      type: 'boolean',
      description: 'Indicates if the row was deleted successfully',
    },
    metadata: DOCUMENT_METADATA_OUTPUT,
  },
}

export const deleteTableColumnTool: TableDimensionTool = {
  id: 'google_docs_delete_table_column',
  name: 'Delete Table Column in Google Docs Document',
  description:
    'Delete the column of a reference cell from a table in a Google Docs document. Deleting the last column deletes the whole table.',
  version: '1.0',
  effect: 'write',
  oauth: { required: true, provider: 'google-docs' },
  params: TABLE_PARAMS,
  request: {
    url: batchUpdateUrl,
    method: 'POST',
    headers: jsonAuthHeaders,
    body: (params) => ({
      requests: [{ deleteTableColumn: { tableCellLocation: buildTableCellLocation(params) } }],
    }),
  },
  transformResponse: transformTableResponse,
  outputs: {
    updatedContent: {
      type: 'boolean',
      description: 'Indicates if the column was deleted successfully',
    },
    metadata: DOCUMENT_METADATA_OUTPUT,
  },
}
