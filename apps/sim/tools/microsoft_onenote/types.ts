import type { ToolResponse } from '@/tools/types'

export interface OneNoteNotebook {
  id: string
  displayName: string | null
  isDefault: boolean | null
  isShared: boolean | null
  userRole: string | null
  createdDateTime: string | null
  lastModifiedDateTime: string | null
  webUrl: string | null
}

export interface OneNoteSection {
  id: string
  displayName: string | null
  isDefault: boolean | null
  createdDateTime: string | null
  lastModifiedDateTime: string | null
  webUrl: string | null
  notebookId: string | null
  notebookName: string | null
}

export interface OneNotePage {
  id: string
  title: string | null
  createdDateTime: string | null
  lastModifiedDateTime: string | null
  level: number | null
  order: number | null
  webUrl: string | null
  sectionId: string | null
}

interface OneNoteAuthParams {
  accessToken: string
}

export interface OneNoteListNotebooksParams extends OneNoteAuthParams {
  top?: number
  skip?: number
}

export interface OneNoteListNotebooksResponse extends ToolResponse {
  output: { notebooks: OneNoteNotebook[]; hasMore: boolean }
}

export interface OneNoteCreateNotebookParams extends OneNoteAuthParams {
  displayName: string
}

export interface OneNoteCreateNotebookResponse extends ToolResponse {
  output: { notebook: OneNoteNotebook }
}

export interface OneNoteListSectionsParams extends OneNoteAuthParams {
  notebookId: string
  top?: number
  skip?: number
}

export interface OneNoteListSectionsResponse extends ToolResponse {
  output: { sections: OneNoteSection[]; hasMore: boolean }
}

export interface OneNoteCreateSectionParams extends OneNoteAuthParams {
  notebookId: string
  displayName: string
}

export interface OneNoteCreateSectionResponse extends ToolResponse {
  output: { section: OneNoteSection }
}

export interface OneNoteListPagesParams extends OneNoteAuthParams {
  sectionId: string
  top?: number
  skip?: number
}

export interface OneNoteListPagesResponse extends ToolResponse {
  output: { pages: OneNotePage[]; hasMore: boolean }
}

export interface OneNoteCreatePageParams extends OneNoteAuthParams {
  sectionId: string
  title?: string
  content: string
  contentFormat?: 'html' | 'text'
}

export interface OneNoteCreatePageResponse extends ToolResponse {
  output: { page: OneNotePage }
}

export interface OneNoteGetPageContentParams extends OneNoteAuthParams {
  pageId: string
  includeIds?: boolean
}

export interface OneNoteGetPageContentResponse extends ToolResponse {
  output: { pageId: string; content: string }
}

export interface OneNoteUpdatePageParams extends OneNoteAuthParams {
  pageId: string
  changes: string | OneNotePageChange[]
}

export interface OneNotePageChange {
  target: string
  action: 'append' | 'insert' | 'prepend' | 'replace'
  position?: 'after' | 'before'
  content: string
}

export interface OneNoteUpdatePageResponse extends ToolResponse {
  output: { pageId: string; updated: boolean }
}

export interface OneNoteDeletePageParams extends OneNoteAuthParams {
  pageId: string
}

export interface OneNoteDeletePageResponse extends ToolResponse {
  output: { pageId: string; deleted: boolean }
}
