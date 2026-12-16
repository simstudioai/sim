import type { UserFile } from '@/executor/types'
import type { GoogleDocsTabContent, GoogleDocsTableLocation } from '@/tools/google_docs/utils'
import type { ToolOutputProperty, ToolResponse } from '@/tools/types'

interface GoogleDocsMetadata {
  documentId: string
  title: string
  mimeType?: string
  createdTime?: string
  modifiedTime?: string
  url?: string
  revisionId?: string | null
}

export interface GoogleDocsReadResponse extends ToolResponse {
  output: {
    content: string
    metadata: GoogleDocsMetadata
    tables: GoogleDocsTableLocation[]
    tabs?: GoogleDocsTabContent[]
  }
}

export interface GoogleDocsWriteResponse extends ToolResponse {
  output: {
    updatedContent: boolean
    metadata: GoogleDocsMetadata
  }
}

export interface GoogleDocsCreateResponse extends ToolResponse {
  output: {
    metadata: GoogleDocsMetadata
  }
}

export interface GoogleDocsInsertTextResponse extends ToolResponse {
  output: {
    updatedContent: boolean
    metadata: GoogleDocsMetadata
  }
}

export interface GoogleDocsReplaceTextResponse extends ToolResponse {
  output: {
    occurrencesChanged: number
    metadata: GoogleDocsMetadata
  }
}

export interface GoogleDocsInsertTableResponse extends ToolResponse {
  output: {
    updatedContent: boolean
    metadata: GoogleDocsMetadata
  }
}

export interface GoogleDocsInsertImageResponse extends ToolResponse {
  output: {
    objectId: string | null
    metadata: GoogleDocsMetadata
  }
}

export interface GoogleDocsInsertPageBreakResponse extends ToolResponse {
  output: {
    updatedContent: boolean
    metadata: GoogleDocsMetadata
  }
}

export interface GoogleDocsUpdateTextStyleResponse extends ToolResponse {
  output: {
    updatedContent: boolean
    metadata: GoogleDocsMetadata
  }
}

export interface GoogleDocsDeleteContentRangeResponse extends ToolResponse {
  output: {
    updatedContent: boolean
    metadata: GoogleDocsMetadata
  }
}

export interface GoogleDocsUpdateParagraphStyleResponse extends ToolResponse {
  output: {
    updatedContent: boolean
    metadata: GoogleDocsMetadata
  }
}

export interface GoogleDocsCreateParagraphBulletsResponse extends ToolResponse {
  output: {
    updatedContent: boolean
    metadata: GoogleDocsMetadata
  }
}

export interface GoogleDocsDeleteParagraphBulletsResponse extends ToolResponse {
  output: {
    updatedContent: boolean
    metadata: GoogleDocsMetadata
  }
}

export interface GoogleDocsCreateNamedRangeResponse extends ToolResponse {
  output: {
    namedRangeId: string | null
    metadata: GoogleDocsMetadata
  }
}

export interface GoogleDocsDeleteNamedRangeResponse extends ToolResponse {
  output: {
    updatedContent: boolean
    metadata: GoogleDocsMetadata
  }
}

export interface GoogleDocsCopyResponse extends ToolResponse {
  output: {
    metadata: GoogleDocsMetadata
  }
}

export interface GoogleDocsExportResponse extends ToolResponse {
  output: {
    file: UserFile
    exportedMimeType: string
  }
}

export interface GoogleDocsTableDimensionResponse extends ToolResponse {
  output: {
    updatedContent: boolean
    metadata: GoogleDocsMetadata
  }
}

export interface GoogleDocsReplaceImageResponse extends ToolResponse {
  output: {
    updatedContent: boolean
    metadata: GoogleDocsMetadata
  }
}

export interface GoogleDocsReplaceNamedRangeContentResponse extends ToolResponse {
  output: {
    updatedContent: boolean
    metadata: GoogleDocsMetadata
  }
}

export interface GoogleDocsCreateHeaderResponse extends ToolResponse {
  output: {
    headerId: string | null
    metadata: GoogleDocsMetadata
  }
}

export interface GoogleDocsCreateFooterResponse extends ToolResponse {
  output: {
    footerId: string | null
    metadata: GoogleDocsMetadata
  }
}

export interface GoogleDocsAddTabResponse extends ToolResponse {
  output: {
    tabId: string | null
    title: string | null
    index: number | null
    parentTabId: string | null
    metadata: GoogleDocsMetadata
  }
}

export interface GoogleDocsTabChangeResponse extends ToolResponse {
  output: {
    tabId: string
    metadata: GoogleDocsMetadata
  }
}

export interface GoogleDocsToolParams {
  accessToken: string
  documentId?: string
  manualDocumentId?: string
  title?: string
  content?: string
  folderId?: string
  folderSelector?: string
  markdown?: boolean
  text?: string
  index?: number
  searchText?: string
  replaceText?: string
  matchCase?: boolean
  rows?: number
  columns?: number
  imageUrl?: string
  width?: number
  height?: number
  startIndex?: number
  endIndex?: number
  bold?: boolean
  italic?: boolean
  underline?: boolean
  fontSize?: number
  namedStyleType?: string
  alignment?: string
  bulletPreset?: string
  name?: string
  namedRangeId?: string
  namedRangeName?: string
  includeTabsContent?: boolean
  suggestionsViewMode?: string
  tabId?: string
  segmentId?: string
  exportFormat?: string
  fileName?: string
  tableStartIndex?: number
  rowIndex?: number
  columnIndex?: number
  insertBelow?: boolean
  insertRight?: boolean
  imageObjectId?: string
  parentTabId?: string
  tabIndex?: number
  searchByRegex?: boolean
}

export const DOCUMENT_METADATA_OUTPUT: ToolOutputProperty = {
  type: 'json',
  description: 'Updated document metadata including ID, title, and URL',
  properties: {
    documentId: { type: 'string', description: 'Google Docs document ID' },
    title: { type: 'string', description: 'Document title' },
    mimeType: { type: 'string', description: 'Document MIME type' },
    url: { type: 'string', description: 'Document URL' },
  },
}
