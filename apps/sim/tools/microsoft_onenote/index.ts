import { createNotebookTool } from '@/tools/microsoft_onenote/create_notebook'
import { createPageTool } from '@/tools/microsoft_onenote/create_page'
import { createSectionTool } from '@/tools/microsoft_onenote/create_section'
import { deletePageTool } from '@/tools/microsoft_onenote/delete_page'
import { getPageContentTool } from '@/tools/microsoft_onenote/get_page_content'
import { listNotebooksTool } from '@/tools/microsoft_onenote/list_notebooks'
import { listPagesTool } from '@/tools/microsoft_onenote/list_pages'
import { listSectionsTool } from '@/tools/microsoft_onenote/list_sections'
import { updatePageTool } from '@/tools/microsoft_onenote/update_page'

export const microsoftOneNoteCreateNotebookTool = createNotebookTool
export const microsoftOneNoteCreatePageTool = createPageTool
export const microsoftOneNoteCreateSectionTool = createSectionTool
export const microsoftOneNoteDeletePageTool = deletePageTool
export const microsoftOneNoteGetPageContentTool = getPageContentTool
export const microsoftOneNoteListNotebooksTool = listNotebooksTool
export const microsoftOneNoteListPagesTool = listPagesTool
export const microsoftOneNoteListSectionsTool = listSectionsTool
export const microsoftOneNoteUpdatePageTool = updatePageTool
