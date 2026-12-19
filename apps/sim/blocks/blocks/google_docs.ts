import { GoogleDocsIcon } from '@/components/icons'
import { getScopesForService } from '@/lib/oauth/utils'
import type { BlockConfig, BlockMeta, BlockToolParamsContext } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { blockFieldOrToolArg, mapperOperation, SERVICE_ACCOUNT_SUBBLOCKS } from '@/blocks/utils'

const DOCUMENT_FIELD = ['documentId', 'manualDocumentId'] as const
const FOLDER_FIELD = ['folderSelector', 'folderId'] as const
const NAMED_RANGE_FIELD = ['namedRangeId', 'namedRangeName'] as const

const TABLE_DIMENSION_OPERATIONS = [
  'insert_table_row',
  'insert_table_column',
  'delete_table_row',
  'delete_table_column',
]

/** Operations that gained tab support; their own tab field keeps a stale insert Tab ID from redirecting them. */
const RANGE_TAB_OPERATIONS = [
  'update_text_style',
  'update_paragraph_style',
  'create_paragraph_bullets',
  'delete_paragraph_bullets',
  'delete_content_range',
  'create_named_range',
  'delete_named_range',
  'replace_named_range_content',
]

/**
 * The tool params that operations fill from their own fields: Copy's title, a tab's title and ID,
 * and a named range's replacement text each have a field of their own, so a value typed for
 * another operation under the shared tool param name never reaches them. A tool call's arg under
 * the tool param name is used when the field is blank.
 */
function operationFields(
  operation: string,
  context: BlockToolParamsContext | undefined,
  fields: Record<string, unknown>
): Record<string, unknown> {
  switch (operation) {
    case 'copy_document':
      return { title: blockFieldOrToolArg(context, fields.copyTitle, fields.title) }
    case 'add_tab':
      return { title: blockFieldOrToolArg(context, fields.tabTitle, fields.title) }
    case 'update_tab':
      return {
        title: blockFieldOrToolArg(context, fields.tabTitle, fields.title),
        tabId: blockFieldOrToolArg(context, fields.targetTabId, fields.tabId),
      }
    case 'delete_tab':
      return { tabId: blockFieldOrToolArg(context, fields.targetTabId, fields.tabId) }
    case 'replace_named_range_content':
      return {
        text: blockFieldOrToolArg(context, fields.namedRangeText, fields.text),
        tabId: blockFieldOrToolArg(context, fields.rangeTabId, fields.tabId),
      }
    case 'update_text_style':
    case 'update_paragraph_style':
    case 'create_paragraph_bullets':
    case 'delete_paragraph_bullets':
    case 'delete_content_range':
    case 'create_named_range':
    case 'delete_named_range':
      return { tabId: blockFieldOrToolArg(context, fields.rangeTabId, fields.tabId) }
    default:
      return {}
  }
}

export const GoogleDocsBlock: BlockConfig = {
  type: 'google_docs',
  name: 'Google Docs',
  description: 'Read, write, create, and edit documents',
  authMode: AuthMode.OAuth,
  longDescription:
    'Read, write, create, copy, and export documents; insert text, tables, images, and page breaks; find and replace text; apply text styling; grow or shrink tables; add headers, footers, and tabs; and target any tab of a multi-tab document.',
  docsLink: 'https://docs.sim.ai/integrations/google_docs',
  category: 'tools',
  integrationType: IntegrationType.Documents,
  bgColor: '#FFFFFF',
  icon: GoogleDocsIcon,
  canvasPresentation: {
    defaultTitle: 'Google Docs',
    sentences: {
      byOperation: {
        read: [{ text: 'Read content from', field: DOCUMENT_FIELD, core: true }],
        write: [
          { text: 'Append', field: 'content', core: true },
          { text: 'to', field: DOCUMENT_FIELD, core: true },
        ],
        create: [
          { text: 'Create document', field: 'title', core: true },
          { text: 'in folder', field: FOLDER_FIELD },
          { text: ', containing', field: 'content' },
        ],
        insert_text: [
          { text: 'Insert', field: 'text', core: true },
          { text: 'into', field: DOCUMENT_FIELD, core: true },
          { text: ', at index', field: 'index' },
        ],
        replace_text: [
          { text: 'Replace', field: 'searchText', core: true },
          { text: 'with', field: 'replaceText' },
          { text: 'throughout', field: DOCUMENT_FIELD, core: true },
        ],
        insert_table: [
          { text: 'Insert a table into', field: DOCUMENT_FIELD, core: true },
          { text: ', with', field: 'rows', after: 'rows' },
          { text: 'by', field: 'columns', after: 'columns' },
        ],
        insert_image: [
          { text: 'Insert image', field: 'imageUrl', core: true },
          { text: 'into', field: DOCUMENT_FIELD, core: true },
          { text: ', at index', field: 'index' },
        ],
        insert_page_break: [
          { text: 'Insert a page break into', field: DOCUMENT_FIELD, core: true },
          { text: ', at index', field: 'index' },
        ],
        update_text_style: [
          { text: 'Restyle text in', field: DOCUMENT_FIELD, core: true },
          { text: ', from index', field: 'startIndex' },
          { text: 'to', field: 'endIndex' },
        ],
        update_paragraph_style: [
          { text: 'Set paragraphs in', field: DOCUMENT_FIELD, core: true },
          { text: 'to', field: 'namedStyleType' },
          { text: ', aligned', field: 'alignment' },
        ],
        create_paragraph_bullets: [
          { text: 'Add list formatting in', field: DOCUMENT_FIELD, core: true },
          { text: ', using', field: 'bulletPreset' },
          { text: ', from index', field: 'startIndex' },
        ],
        delete_paragraph_bullets: [
          { text: 'Remove list formatting in', field: DOCUMENT_FIELD, core: true },
          { text: ', from index', field: 'startIndex' },
          { text: 'to', field: 'endIndex' },
        ],
        delete_content_range: [
          { text: 'Delete content in', field: DOCUMENT_FIELD, core: true },
          { text: ', from index', field: 'startIndex' },
          { text: 'to', field: 'endIndex' },
        ],
        create_named_range: [
          { text: 'Create named range', field: 'name', core: true },
          { text: 'in', field: DOCUMENT_FIELD, core: true },
          { text: ', from index', field: 'startIndex' },
        ],
        delete_named_range: [
          {
            text: 'Delete named range',
            field: NAMED_RANGE_FIELD,
            core: true,
          },
          { text: 'from', field: DOCUMENT_FIELD, core: true },
        ],
        copy_document: [
          { text: 'Copy', field: DOCUMENT_FIELD, core: true },
          { text: 'as', field: 'copyTitle' },
          { text: 'into folder', field: FOLDER_FIELD },
        ],
        export_document: [
          { text: 'Export', field: DOCUMENT_FIELD, core: true },
          { text: 'as', field: 'exportFormat' },
        ],
        insert_table_row: [
          { text: 'Insert a table row in', field: DOCUMENT_FIELD, core: true },
          { text: ', table at index', field: 'tableStartIndex' },
        ],
        insert_table_column: [
          { text: 'Insert a table column in', field: DOCUMENT_FIELD, core: true },
          { text: ', table at index', field: 'tableStartIndex' },
        ],
        delete_table_row: [
          { text: 'Delete a table row in', field: DOCUMENT_FIELD, core: true },
          { text: ', table at index', field: 'tableStartIndex' },
        ],
        delete_table_column: [
          { text: 'Delete a table column in', field: DOCUMENT_FIELD, core: true },
          { text: ', table at index', field: 'tableStartIndex' },
        ],
        replace_image: [
          { text: 'Replace image', field: 'imageObjectId', core: true },
          { text: 'in', field: DOCUMENT_FIELD, core: true },
          { text: 'with', field: 'imageUrl' },
        ],
        replace_named_range_content: [
          { text: 'Replace named range', field: NAMED_RANGE_FIELD, core: true },
          { text: 'in', field: DOCUMENT_FIELD, core: true },
          { text: 'with', field: 'namedRangeText' },
        ],
        create_header: [{ text: 'Add a header to', field: DOCUMENT_FIELD, core: true }],
        create_footer: [{ text: 'Add a footer to', field: DOCUMENT_FIELD, core: true }],
        add_tab: [
          { text: 'Add a tab to', field: DOCUMENT_FIELD, core: true },
          { text: 'titled', field: 'tabTitle' },
        ],
        update_tab: [
          { text: 'Rename tab', field: 'targetTabId', core: true },
          { text: 'to', field: 'tabTitle', core: true },
          { text: 'in', field: DOCUMENT_FIELD, core: true },
        ],
        delete_tab: [
          { text: 'Delete tab', field: 'targetTabId', core: true },
          { text: 'from', field: DOCUMENT_FIELD, core: true },
        ],
      },
    },
  },
  subBlocks: [
    // Operation selector
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Read Document', id: 'read' },
        { label: 'Write to Document', id: 'write' },
        { label: 'Create Document', id: 'create' },
        { label: 'Insert Text', id: 'insert_text' },
        { label: 'Find & Replace Text', id: 'replace_text' },
        { label: 'Insert Table', id: 'insert_table' },
        { label: 'Insert Image', id: 'insert_image' },
        { label: 'Insert Page Break', id: 'insert_page_break' },
        { label: 'Apply Text Style', id: 'update_text_style' },
        { label: 'Apply Paragraph Style', id: 'update_paragraph_style' },
        { label: 'Create Bullets', id: 'create_paragraph_bullets' },
        { label: 'Delete Bullets', id: 'delete_paragraph_bullets' },
        { label: 'Delete Content Range', id: 'delete_content_range' },
        { label: 'Create Named Range', id: 'create_named_range' },
        { label: 'Delete Named Range', id: 'delete_named_range' },
        { label: 'Replace Named Range Content', id: 'replace_named_range_content' },
        { label: 'Copy Document', id: 'copy_document' },
        { label: 'Export Document', id: 'export_document' },
        { label: 'Insert Table Row', id: 'insert_table_row' },
        { label: 'Insert Table Column', id: 'insert_table_column' },
        { label: 'Delete Table Row', id: 'delete_table_row' },
        { label: 'Delete Table Column', id: 'delete_table_column' },
        { label: 'Replace Image', id: 'replace_image' },
        { label: 'Create Header', id: 'create_header' },
        { label: 'Create Footer', id: 'create_footer' },
        { label: 'Add Tab', id: 'add_tab' },
        { label: 'Rename Tab', id: 'update_tab' },
        { label: 'Delete Tab', id: 'delete_tab' },
      ],
      value: () => 'read',
    },
    // Google Docs Credentials
    {
      id: 'credential',
      title: 'Google Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      required: true,
      serviceId: 'google-docs',
      requiredScopes: getScopesForService('google-docs'),
      placeholder: 'Select Google account',
    },
    {
      id: 'manualCredential',
      title: 'Google Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    ...SERVICE_ACCOUNT_SUBBLOCKS,
    // Document selector (basic mode)
    {
      id: 'documentId',
      title: 'Select Document',
      type: 'file-selector',
      canonicalParamId: 'documentId',
      serviceId: 'google-docs',
      selectorKey: 'google.drive',
      requiredScopes: [],
      mimeType: 'application/vnd.google-apps.document',
      placeholder: 'Select a document',
      dependsOn: ['credential'],
      mode: 'basic',
      condition: { field: 'operation', value: 'create', not: true },
    },
    // Manual document ID input (advanced mode)
    {
      id: 'manualDocumentId',
      title: 'Document ID',
      type: 'short-input',
      canonicalParamId: 'documentId',
      placeholder: 'Enter document ID',
      dependsOn: ['credential'],
      mode: 'advanced',
      condition: { field: 'operation', value: 'create', not: true },
    },
    // Create-specific Fields
    {
      id: 'title',
      title: 'Document Title',
      type: 'short-input',
      placeholder: 'Enter title for the new document',
      condition: { field: 'operation', value: 'create' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate a clear, descriptive document title based on the user's request.
The title should be concise but informative about the document's purpose.

Return ONLY the document title - no explanations, no extra text.`,
        placeholder: 'Describe the document...',
      },
    },
    {
      id: 'copyTitle',
      title: 'Copy Title',
      type: 'short-input',
      placeholder: 'Title of the copy (default: "Copy of <original title>")',
      condition: { field: 'operation', value: 'copy_document' },
    },
    {
      id: 'tabTitle',
      title: 'Tab Title',
      type: 'short-input',
      placeholder: 'Title of the tab',
      condition: { field: 'operation', value: ['add_tab', 'update_tab'] },
      required: { field: 'operation', value: 'update_tab' },
    },
    // Folder selector (basic mode)
    {
      id: 'folderSelector',
      title: 'Select Parent Folder',
      type: 'file-selector',
      canonicalParamId: 'folderId',
      serviceId: 'google-docs',
      selectorKey: 'google.drive',
      requiredScopes: [],
      mimeType: 'application/vnd.google-apps.folder',
      placeholder: 'Select a parent folder',
      dependsOn: ['credential'],
      mode: 'basic',
      condition: { field: 'operation', value: ['create', 'copy_document'] },
    },
    // Manual folder ID input (advanced mode)
    {
      id: 'folderId',
      title: 'Parent Folder ID',
      type: 'short-input',
      canonicalParamId: 'folderId',
      placeholder: 'Enter parent folder ID (leave empty for the default folder)',
      dependsOn: ['credential'],
      mode: 'advanced',
      condition: { field: 'operation', value: ['create', 'copy_document'] },
    },
    // Content Field for write operation
    {
      id: 'content',
      title: 'Content',
      type: 'long-input',
      placeholder: 'Enter document content',
      condition: { field: 'operation', value: 'write' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate document content based on the user's request.
The content should be well-structured and appropriate for a Google Doc.

Return ONLY the document content - no explanations, no extra text.`,
        placeholder: 'Describe the document content you want to write...',
      },
    },
    // Content Field for create operation
    {
      id: 'content',
      title: 'Content',
      type: 'long-input',
      placeholder: 'Enter document content',
      condition: { field: 'operation', value: 'create' },
      wandConfig: {
        enabled: true,
        prompt: `Generate initial document content based on the user's request.
The content should be well-structured and appropriate for a new Google Doc.

Return ONLY the document content - no explanations, no extra text.`,
        placeholder: 'Describe the document content you want to create...',
      },
    },
    // Markdown formatting toggle for create operation
    {
      id: 'markdown',
      title: 'Interpret content as Markdown',
      type: 'switch',
      condition: { field: 'operation', value: 'create' },
      description:
        'Convert headings, bold/italic, lists, tables, links, code, and blockquotes into formatted Google Docs content. When off, content is inserted as plain text.',
    },
    // Insert Text fields
    {
      id: 'text',
      title: 'Text',
      type: 'long-input',
      placeholder: 'Enter text to insert',
      condition: { field: 'operation', value: 'insert_text' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate text to insert into a Google Doc based on the user's request.
The text should be well-structured and appropriate for the document.

Return ONLY the text to insert - no explanations, no extra text.`,
        placeholder: 'Describe the text you want to insert...',
      },
    },
    {
      id: 'namedRangeText',
      title: 'Replacement Text',
      type: 'long-input',
      placeholder: 'Text to put in place of the named range content',
      condition: { field: 'operation', value: 'replace_named_range_content' },
      required: true,
    },
    // Find & Replace fields
    {
      id: 'searchText',
      title: 'Find',
      canvasNoun: 'text to find',
      type: 'short-input',
      placeholder: 'Text to find',
      condition: { field: 'operation', value: 'replace_text' },
      required: true,
    },
    {
      id: 'replaceText',
      title: 'Replace With',
      type: 'short-input',
      placeholder: 'Replacement text (leave empty to delete matches)',
      condition: { field: 'operation', value: 'replace_text' },
    },
    {
      id: 'matchCase',
      title: 'Match Case',
      type: 'switch',
      condition: { field: 'operation', value: 'replace_text' },
      description: 'When on, only case-sensitive matches are replaced.',
    },
    {
      id: 'searchByRegex',
      title: 'Use Regular Expression',
      type: 'switch',
      condition: { field: 'operation', value: 'replace_text' },
      description: 'When on, the Find text is treated as a regular expression.',
      mode: 'advanced',
    },
    // Insert Table fields
    {
      id: 'rows',
      title: 'Rows',
      type: 'short-input',
      placeholder: 'e.g., 3',
      condition: { field: 'operation', value: 'insert_table' },
      required: true,
    },
    {
      id: 'columns',
      title: 'Columns',
      type: 'short-input',
      placeholder: 'e.g., 2',
      condition: { field: 'operation', value: 'insert_table' },
      required: true,
    },
    // Insert Image fields
    {
      id: 'imageUrl',
      title: 'Image URL',
      type: 'short-input',
      placeholder: 'Public URL of the image (PNG, JPEG, or GIF)',
      condition: { field: 'operation', value: ['insert_image', 'replace_image'] },
      required: true,
    },
    {
      id: 'width',
      title: 'Width (PT)',
      type: 'short-input',
      placeholder: 'Optional width in points',
      condition: { field: 'operation', value: 'insert_image' },
      mode: 'advanced',
    },
    {
      id: 'height',
      title: 'Height (PT)',
      type: 'short-input',
      placeholder: 'Optional height in points',
      condition: { field: 'operation', value: 'insert_image' },
      mode: 'advanced',
    },
    // Range fields shared by style/bullet/range/named-range operations
    {
      id: 'startIndex',
      title: 'Start Index',
      type: 'short-input',
      placeholder: 'Start character index (inclusive)',
      condition: {
        field: 'operation',
        value: [
          'update_text_style',
          'update_paragraph_style',
          'create_paragraph_bullets',
          'delete_paragraph_bullets',
          'delete_content_range',
          'create_named_range',
        ],
      },
      required: true,
    },
    {
      id: 'endIndex',
      title: 'End Index',
      type: 'short-input',
      placeholder: 'End character index (exclusive)',
      condition: {
        field: 'operation',
        value: [
          'update_text_style',
          'update_paragraph_style',
          'create_paragraph_bullets',
          'delete_paragraph_bullets',
          'delete_content_range',
          'create_named_range',
        ],
      },
      required: true,
    },
    {
      id: 'bold',
      title: 'Bold',
      type: 'switch',
      condition: { field: 'operation', value: 'update_text_style' },
    },
    {
      id: 'italic',
      title: 'Italic',
      type: 'switch',
      condition: { field: 'operation', value: 'update_text_style' },
    },
    {
      id: 'underline',
      title: 'Underline',
      type: 'switch',
      condition: { field: 'operation', value: 'update_text_style' },
    },
    {
      id: 'fontSize',
      title: 'Font Size (PT)',
      type: 'short-input',
      placeholder: 'Optional font size in points',
      condition: { field: 'operation', value: 'update_text_style' },
      mode: 'advanced',
    },
    // Apply Paragraph Style fields
    {
      id: 'namedStyleType',
      title: 'Paragraph Style',
      type: 'dropdown',
      options: [
        { label: 'Default (unchanged)', id: '' },
        { label: 'Normal Text', id: 'NORMAL_TEXT' },
        { label: 'Title', id: 'TITLE' },
        { label: 'Subtitle', id: 'SUBTITLE' },
        { label: 'Heading 1', id: 'HEADING_1' },
        { label: 'Heading 2', id: 'HEADING_2' },
        { label: 'Heading 3', id: 'HEADING_3' },
        { label: 'Heading 4', id: 'HEADING_4' },
        { label: 'Heading 5', id: 'HEADING_5' },
        { label: 'Heading 6', id: 'HEADING_6' },
      ],
      condition: { field: 'operation', value: 'update_paragraph_style' },
    },
    {
      id: 'alignment',
      title: 'Alignment',
      type: 'dropdown',
      options: [
        { label: 'Default (unchanged)', id: '' },
        { label: 'Left', id: 'LEFT' },
        { label: 'Center', id: 'CENTER' },
        { label: 'Right', id: 'RIGHT' },
        { label: 'Justify', id: 'JUSTIFY' },
      ],
      condition: { field: 'operation', value: 'update_paragraph_style' },
    },
    // Create Bullets fields
    {
      id: 'bulletPreset',
      title: 'Bullet Style',
      type: 'dropdown',
      options: [
        { label: 'Disc / Circle / Square', id: 'BULLET_DISC_CIRCLE_SQUARE' },
        { label: 'Checkbox', id: 'BULLET_CHECKBOX' },
        { label: 'Arrow / Diamond / Disc', id: 'BULLET_ARROW_DIAMOND_DISC' },
        { label: 'Star / Circle / Square', id: 'BULLET_STAR_CIRCLE_SQUARE' },
        { label: 'Numbered: Decimal / Alpha / Roman', id: 'NUMBERED_DECIMAL_ALPHA_ROMAN' },
        { label: 'Numbered: Decimal Nested', id: 'NUMBERED_DECIMAL_NESTED' },
        { label: 'Diamond X / Arrow 3D / Square', id: 'BULLET_DIAMONDX_ARROW3D_SQUARE' },
        { label: 'Arrow 3D / Circle / Square', id: 'BULLET_ARROW3D_CIRCLE_SQUARE' },
        {
          label: 'Numbered: Decimal / Alpha / Roman (parens)',
          id: 'NUMBERED_DECIMAL_ALPHA_ROMAN_PARENS',
        },
        {
          label: 'Numbered: Upper Alpha / Alpha / Roman',
          id: 'NUMBERED_UPPERALPHA_ALPHA_ROMAN',
        },
        {
          label: 'Numbered: Upper Roman / Upper Alpha / Decimal',
          id: 'NUMBERED_UPPERROMAN_UPPERALPHA_DECIMAL',
        },
        { label: 'Numbered: Zero Decimal / Alpha / Roman', id: 'NUMBERED_ZERODECIMAL_ALPHA_ROMAN' },
      ],
      fillWhenShown: 'BULLET_DISC_CIRCLE_SQUARE',
      condition: { field: 'operation', value: 'create_paragraph_bullets' },
    },
    // Create Named Range fields
    {
      id: 'name',
      title: 'Range Name',
      type: 'short-input',
      placeholder: 'Name for the range (1-256 characters)',
      condition: { field: 'operation', value: 'create_named_range' },
      required: true,
    },
    // Delete Named Range fields
    {
      id: 'namedRangeId',
      title: 'Named Range ID',
      type: 'short-input',
      placeholder: 'ID of the named range',
      condition: {
        field: 'operation',
        value: ['delete_named_range', 'replace_named_range_content'],
      },
    },
    {
      id: 'namedRangeName',
      title: 'Named Range Name',
      type: 'short-input',
      placeholder: 'Name of the named range(s)',
      condition: {
        field: 'operation',
        value: ['delete_named_range', 'replace_named_range_content'],
      },
    },
    // Export fields
    {
      id: 'exportFormat',
      title: 'Format',
      type: 'dropdown',
      options: [
        { label: 'PDF', id: 'pdf' },
        { label: 'Word (DOCX)', id: 'docx' },
        { label: 'Markdown', id: 'markdown' },
        { label: 'Plain Text', id: 'txt' },
        { label: 'OpenDocument (ODT)', id: 'odt' },
        { label: 'Rich Text (RTF)', id: 'rtf' },
        { label: 'Web Page (HTML)', id: 'html' },
        { label: 'EPUB', id: 'epub' },
      ],
      value: () => 'pdf',
      condition: { field: 'operation', value: 'export_document' },
    },
    {
      id: 'fileName',
      title: 'File Name',
      type: 'short-input',
      placeholder: 'Name of the exported file (default: the document title)',
      condition: { field: 'operation', value: 'export_document' },
      mode: 'advanced',
    },
    // Table row/column fields
    {
      id: 'tableStartIndex',
      title: 'Table Start Index',
      type: 'short-input',
      placeholder: 'Table startIndex (from Read Document tables output)',
      condition: { field: 'operation', value: TABLE_DIMENSION_OPERATIONS },
      required: true,
    },
    {
      id: 'rowIndex',
      title: 'Row Index',
      type: 'short-input',
      placeholder: 'Zero-based row of the reference cell (default: 0)',
      condition: { field: 'operation', value: TABLE_DIMENSION_OPERATIONS },
    },
    {
      id: 'columnIndex',
      title: 'Column Index',
      type: 'short-input',
      placeholder: 'Zero-based column of the reference cell (default: 0)',
      condition: { field: 'operation', value: TABLE_DIMENSION_OPERATIONS },
    },
    {
      id: 'insertBelow',
      title: 'Insert Below',
      type: 'switch',
      condition: { field: 'operation', value: 'insert_table_row' },
      description: 'When on, the row goes below the reference cell; otherwise above.',
    },
    {
      id: 'insertRight',
      title: 'Insert Right',
      type: 'switch',
      condition: { field: 'operation', value: 'insert_table_column' },
      description: 'When on, the column goes right of the reference cell; otherwise left.',
    },
    // Replace Image fields
    {
      id: 'imageObjectId',
      title: 'Image Object ID',
      type: 'short-input',
      placeholder: 'Object ID of the image to replace (from Insert Image)',
      condition: { field: 'operation', value: 'replace_image' },
      required: true,
    },
    // Tab fields
    {
      id: 'parentTabId',
      title: 'Parent Tab ID',
      type: 'short-input',
      placeholder: 'Nest under this tab (empty: top-level tab)',
      condition: { field: 'operation', value: 'add_tab' },
      mode: 'advanced',
    },
    {
      id: 'tabIndex',
      title: 'Tab Position',
      type: 'short-input',
      placeholder: 'Zero-based position among sibling tabs (empty: last)',
      condition: { field: 'operation', value: 'add_tab' },
      mode: 'advanced',
    },
    {
      id: 'targetTabId',
      title: 'Tab ID',
      type: 'short-input',
      placeholder: 'ID of the tab (from Read with Read All Tabs on)',
      condition: { field: 'operation', value: ['update_tab', 'delete_tab'] },
      required: true,
    },
    // Read options
    {
      id: 'includeTabsContent',
      title: 'Read All Tabs',
      type: 'switch',
      condition: { field: 'operation', value: 'read' },
      description:
        'When on, reads every tab of the document instead of only the first tab, and returns each tab separately.',
      mode: 'advanced',
    },
    {
      id: 'suggestionsViewMode',
      title: 'Suggested Edits',
      type: 'dropdown',
      options: [
        { label: 'Default (based on access)', id: '' },
        { label: 'Show inline', id: 'SUGGESTIONS_INLINE' },
        { label: 'Preview with suggestions accepted', id: 'PREVIEW_SUGGESTIONS_ACCEPTED' },
        { label: 'Preview with suggestions rejected', id: 'PREVIEW_WITHOUT_SUGGESTIONS' },
      ],
      condition: { field: 'operation', value: 'read' },
      mode: 'advanced',
    },
    // Target tab (advanced) for multi-tab documents
    {
      id: 'tabId',
      title: 'Tab ID',
      type: 'short-input',
      placeholder: 'Tab ID (empty: first tab; for Find & Replace: all tabs)',
      condition: {
        field: 'operation',
        value: [
          'write',
          'insert_text',
          'replace_text',
          'insert_table',
          'insert_image',
          'insert_page_break',
          ...TABLE_DIMENSION_OPERATIONS,
          'replace_image',
          'create_header',
          'create_footer',
        ],
      },
      mode: 'advanced',
    },
    {
      id: 'rangeTabId',
      title: 'Tab ID',
      type: 'short-input',
      placeholder: 'Tab ID (empty: first tab; for delete/replace named ranges: all tabs)',
      condition: { field: 'operation', value: RANGE_TAB_OPERATIONS },
      mode: 'advanced',
    },
    // Shared insertion index (advanced) for the insert operations
    {
      id: 'index',
      title: 'Insertion Index',
      type: 'short-input',
      placeholder: 'Character index (leave empty to append at end)',
      condition: {
        field: 'operation',
        value: ['insert_text', 'insert_table', 'insert_image', 'insert_page_break'],
      },
      mode: 'advanced',
    },
    {
      id: 'segmentId',
      title: 'Header or Footer ID',
      type: 'short-input',
      placeholder: 'Write into this header or footer (empty: document body)',
      condition: { field: 'operation', value: 'insert_text' },
      mode: 'advanced',
    },
  ],
  tools: {
    access: [
      'google_docs_read',
      'google_docs_write',
      'google_docs_create',
      'google_docs_insert_text',
      'google_docs_replace_text',
      'google_docs_insert_table',
      'google_docs_insert_image',
      'google_docs_insert_page_break',
      'google_docs_update_text_style',
      'google_docs_update_paragraph_style',
      'google_docs_create_paragraph_bullets',
      'google_docs_delete_paragraph_bullets',
      'google_docs_delete_content_range',
      'google_docs_create_named_range',
      'google_docs_delete_named_range',
      'google_docs_replace_named_range_content',
      'google_docs_copy',
      'google_docs_export',
      'google_docs_insert_table_row',
      'google_docs_insert_table_column',
      'google_docs_delete_table_row',
      'google_docs_delete_table_column',
      'google_docs_replace_image',
      'google_docs_create_header',
      'google_docs_create_footer',
      'google_docs_add_tab',
      'google_docs_update_tab',
      'google_docs_delete_tab',
    ],
    config: {
      tool: (params) => {
        switch (params.operation) {
          case 'read':
            return 'google_docs_read'
          case 'write':
            return 'google_docs_write'
          case 'create':
            return 'google_docs_create'
          case 'insert_text':
            return 'google_docs_insert_text'
          case 'replace_text':
            return 'google_docs_replace_text'
          case 'insert_table':
            return 'google_docs_insert_table'
          case 'insert_image':
            return 'google_docs_insert_image'
          case 'insert_page_break':
            return 'google_docs_insert_page_break'
          case 'update_text_style':
            return 'google_docs_update_text_style'
          case 'update_paragraph_style':
            return 'google_docs_update_paragraph_style'
          case 'create_paragraph_bullets':
            return 'google_docs_create_paragraph_bullets'
          case 'delete_paragraph_bullets':
            return 'google_docs_delete_paragraph_bullets'
          case 'delete_content_range':
            return 'google_docs_delete_content_range'
          case 'create_named_range':
            return 'google_docs_create_named_range'
          case 'delete_named_range':
            return 'google_docs_delete_named_range'
          case 'replace_named_range_content':
            return 'google_docs_replace_named_range_content'
          case 'copy_document':
            return 'google_docs_copy'
          case 'export_document':
            return 'google_docs_export'
          case 'insert_table_row':
            return 'google_docs_insert_table_row'
          case 'insert_table_column':
            return 'google_docs_insert_table_column'
          case 'delete_table_row':
            return 'google_docs_delete_table_row'
          case 'delete_table_column':
            return 'google_docs_delete_table_column'
          case 'replace_image':
            return 'google_docs_replace_image'
          case 'create_header':
            return 'google_docs_create_header'
          case 'create_footer':
            return 'google_docs_create_footer'
          case 'add_tab':
            return 'google_docs_add_tab'
          case 'update_tab':
            return 'google_docs_update_tab'
          case 'delete_tab':
            return 'google_docs_delete_tab'
          default:
            throw new Error(`Invalid Google Docs operation: ${params.operation}`)
        }
      },
      params: (params, context) => {
        const {
          oauthCredential,
          documentId,
          folderId,
          copyTitle,
          tabTitle,
          namedRangeText,
          targetTabId,
          rangeTabId,
          ...rest
        } = params
        const operation = mapperOperation(params, context)

        const effectiveDocumentId = documentId ? String(documentId).trim() : ''
        const effectiveFolderId = folderId ? String(folderId).trim() : ''

        const toNumber = (value: unknown): number | undefined => {
          if (value === undefined || value === null || value === '') return undefined
          const parsed = Number(value)
          return Number.isFinite(parsed) ? parsed : undefined
        }

        const numericFields = [
          'index',
          'rows',
          'columns',
          'width',
          'height',
          'startIndex',
          'endIndex',
          'fontSize',
          'tableStartIndex',
          'rowIndex',
          'columnIndex',
          'tabIndex',
        ] as const

        const coerced: Record<string, unknown> = {}
        for (const field of numericFields) {
          const value = (rest as Record<string, unknown>)[field]
          const num = toNumber(value)
          if (num !== undefined) coerced[field] = num
          else delete (rest as Record<string, unknown>)[field]
        }

        return {
          ...rest,
          ...coerced,
          ...operationFields(operation, context, {
            copyTitle,
            tabTitle,
            namedRangeText,
            targetTabId,
            rangeTabId,
            title: rest.title,
            text: rest.text,
            tabId: rest.tabId,
          }),
          documentId: effectiveDocumentId || undefined,
          folderId: effectiveFolderId || undefined,
          oauthCredential,
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Google Docs access token' },
    documentId: { type: 'string', description: 'Document identifier (canonical param)' },
    title: { type: 'string', description: 'Document title' },
    folderId: { type: 'string', description: 'Parent folder identifier (canonical param)' },
    content: { type: 'string', description: 'Document content' },
    markdown: {
      type: 'boolean',
      description: 'Interpret content as Markdown when creating a document',
    },
    text: { type: 'string', description: 'Text to insert' },
    index: { type: 'number', description: 'Insertion character index' },
    searchText: { type: 'string', description: 'Text to find' },
    replaceText: { type: 'string', description: 'Replacement text' },
    matchCase: { type: 'boolean', description: 'Case-sensitive find & replace' },
    rows: { type: 'number', description: 'Number of table rows' },
    columns: { type: 'number', description: 'Number of table columns' },
    imageUrl: { type: 'string', description: 'Public URL of image to insert' },
    width: { type: 'number', description: 'Image width in points' },
    height: { type: 'number', description: 'Image height in points' },
    startIndex: { type: 'number', description: 'Start character index of style range' },
    endIndex: { type: 'number', description: 'End character index of style range' },
    bold: { type: 'boolean', description: 'Apply bold styling' },
    italic: { type: 'boolean', description: 'Apply italic styling' },
    underline: { type: 'boolean', description: 'Apply underline styling' },
    fontSize: { type: 'number', description: 'Font size in points' },
    namedStyleType: { type: 'string', description: 'Named paragraph style to apply' },
    alignment: { type: 'string', description: 'Paragraph alignment to apply' },
    bulletPreset: { type: 'string', description: 'Bullet glyph preset to apply' },
    name: { type: 'string', description: 'Name for a created named range' },
    namedRangeId: { type: 'string', description: 'ID of a named range to delete' },
    namedRangeName: { type: 'string', description: 'Name of named range(s) to delete' },
    includeTabsContent: { type: 'boolean', description: 'Read every tab of the document' },
    suggestionsViewMode: { type: 'string', description: 'How suggested edits are returned' },
    tabId: { type: 'string', description: 'Target tab ID in a multi-tab document' },
    copyTitle: { type: 'string', description: 'Title of the copied document' },
    tabTitle: { type: 'string', description: 'Title of the tab to add or rename to' },
    namedRangeText: { type: 'string', description: 'Replacement text for a named range' },
    targetTabId: { type: 'string', description: 'ID of the tab to rename or delete' },
    rangeTabId: {
      type: 'string',
      description: 'Tab for range, style, bullet and named-range operations',
    },
    searchByRegex: { type: 'boolean', description: 'Treat find text as a regular expression' },
    segmentId: { type: 'string', description: 'Header or footer ID to insert text into' },
    exportFormat: { type: 'string', description: 'Format to export the document to' },
    fileName: { type: 'string', description: 'Name of the exported file' },
    tableStartIndex: { type: 'number', description: 'Character index where the table starts' },
    rowIndex: { type: 'number', description: 'Zero-based row of the reference table cell' },
    columnIndex: { type: 'number', description: 'Zero-based column of the reference table cell' },
    insertBelow: { type: 'boolean', description: 'Insert the table row below the reference cell' },
    insertRight: {
      type: 'boolean',
      description: 'Insert the table column right of the reference cell',
    },
    imageObjectId: { type: 'string', description: 'Object ID of the image to replace' },
    parentTabId: { type: 'string', description: 'Parent tab ID for a new tab' },
    tabIndex: { type: 'number', description: 'Zero-based position of a new tab' },
  },
  outputs: {
    content: { type: 'string', description: 'Document content' },
    tables: {
      type: 'json',
      description: 'Top-level tables of a read document: [{startIndex, rows, columns}]',
      condition: { field: 'operation', value: 'read' },
    },
    metadata: {
      type: 'json',
      description: 'Document metadata (documentId, title, mimeType, url, revisionId on read)',
    },
    tabs: {
      type: 'json',
      description:
        'Document tabs when Read All Tabs is on: [{tabId, title, parentTabId, index, nestingLevel, content}]',
    },
    updatedContent: { type: 'boolean', description: 'Content update status' },
    occurrencesChanged: {
      type: 'number',
      description: 'Number of occurrences replaced during find & replace',
    },
    objectId: { type: 'string', description: 'ID of an inserted inline image object' },
    namedRangeId: { type: 'string', description: 'ID of a created named range' },
    file: {
      type: 'file',
      description: 'Exported document file',
      condition: { field: 'operation', value: 'export_document' },
    },
    exportedMimeType: {
      type: 'string',
      description: 'MIME type of the exported file',
      condition: { field: 'operation', value: 'export_document' },
    },
    headerId: {
      type: 'string',
      description: 'ID of a created header',
      condition: { field: 'operation', value: 'create_header' },
    },
    footerId: {
      type: 'string',
      description: 'ID of a created footer',
      condition: { field: 'operation', value: 'create_footer' },
    },
    tabId: {
      type: 'string',
      description: 'ID of the added, renamed, or deleted tab',
      condition: { field: 'operation', value: ['add_tab', 'update_tab', 'delete_tab'] },
    },
    title: {
      type: 'string',
      description: 'Title of an added tab',
      condition: { field: 'operation', value: 'add_tab' },
    },
    index: {
      type: 'number',
      description: 'Zero-based index of an added tab within its parent',
      condition: { field: 'operation', value: 'add_tab' },
    },
    parentTabId: {
      type: 'string',
      description: 'Parent tab ID of an added tab',
      condition: { field: 'operation', value: 'add_tab' },
    },
  },
}

export const GoogleDocsBlockMeta = {
  tags: ['google-workspace', 'document-processing', 'content-management'],
  url: 'https://www.google.com/docs/about',
  templates: [
    {
      icon: GoogleDocsIcon,
      title: 'Google Docs review request',
      prompt:
        'Build a workflow that reads a Google Doc when its title is marked ready for review, summarizes the key points with an agent, and posts a review request with the doc link to the named reviewers in Slack.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['team', 'automation'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: GoogleDocsIcon,
      title: 'Google Docs change digester',
      prompt:
        'Create a scheduled weekly workflow that reads each tracked Google Doc, compares its content against the snapshot stored in a table, summarizes what changed with an agent, and posts a digest to the team in Slack.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['team', 'reporting'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: GoogleDocsIcon,
      title: 'Google Docs translation copy',
      prompt:
        'Build a workflow that takes a Google Docs document and creates translated copies into target languages with Google Translate, links them in the source, and notifies the localization team.',
      modules: ['agent', 'workflows'],
      category: 'marketing',
      tags: ['content', 'enterprise'],
      alsoIntegrations: ['google_translate'],
    },
    {
      icon: GoogleDocsIcon,
      title: 'Meeting notes to Google Docs',
      prompt:
        'Create a workflow that after a meeting pulls the transcript, summarizes decisions, action items, and owners with an agent, and creates a formatted Google Docs document in the shared team folder with a link posted to Slack.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['team', 'meeting', 'reporting'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: GoogleDocsIcon,
      title: 'Google Docs proposal generator',
      prompt:
        'Build a workflow that on a closed-won deal reads the account details, creates a Google Docs document from the proposal template, fills in customer name, scope, and pricing, and shares the draft with the account owner for review.',
      modules: ['agent', 'workflows'],
      category: 'sales',
      tags: ['sales', 'content', 'automation'],
    },
    {
      icon: GoogleDocsIcon,
      title: 'Google Docs weekly report',
      prompt:
        'Create a scheduled weekly workflow that reads metrics from my tables, writes a narrative status report with an agent, and appends the new section to a running Google Docs document so leadership has one living record.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['reporting', 'analysis'],
    },
    {
      icon: GoogleDocsIcon,
      title: 'Google Docs knowledge sync',
      prompt:
        'Build a workflow that reads a set of Google Docs in a folder, extracts their content, and upserts it into a knowledge base so the team can ask questions and get answers grounded in the latest docs.',
      modules: ['knowledge-base', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['team', 'research', 'sync'],
    },
  ],
  skills: [
    {
      name: 'create-document-from-content',
      description: 'Create a new Google Doc with a title and formatted content in a chosen folder.',
      content:
        '# Create a Document from Content\n\nGenerate a new Google Doc from supplied or drafted content.\n\n## Steps\n1. Determine the document title and the body content from the request.\n2. If the content uses headings, bold, lists, tables, or links, enable the Markdown option so it renders as formatted Doc content; otherwise leave it off for plain text.\n3. Optionally set the parent folder ID to file the doc in the right place.\n4. Run the Create Document operation with the title, content, and folder.\n\n## Output\nConfirm creation and return the document ID and link. If a folder was specified, confirm it was placed there.',
    },
    {
      name: 'summarize-document',
      description:
        'Read a Google Doc and produce a concise summary with key points and action items.',
      content:
        '# Summarize a Document\n\nRead a Doc and distill it.\n\n## Steps\n1. Obtain the document ID (select the doc or pass its ID).\n2. Run the Read Document operation to pull the full text.\n3. Identify the main thesis, key points, decisions, and any action items or owners.\n4. Keep the summary faithful to the source; do not invent details not present.\n\n## Output\nA short summary: a one-line gist, 3-6 bullet key points, and an Action Items section (owner + task) if any exist. Reference the doc link.',
    },
    {
      name: 'append-to-document',
      description:
        'Write additional content into an existing Google Doc, such as a running log or report section.',
      content:
        '# Append to a Document\n\nAdd a new section to an existing Doc.\n\n## Steps\n1. Obtain the target document ID.\n2. Draft the content to add, clearly delimited (e.g., a dated heading for a running log).\n3. Run the Write to Document operation with the document ID and the new content.\n4. For recurring updates, prefix each entry with a date or section header so the doc stays organized.\n\n## Output\nConfirm the content was written and return the document link. Summarize in one line what was appended.',
    },
  ],
} as const satisfies BlockMeta
