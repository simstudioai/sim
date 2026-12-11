import { toBooleanFromInput } from '@sim/utils/coerce'
import { MicrosoftOneNoteIcon } from '@/components/icons'
import { getScopesForService } from '@/lib/oauth/utils'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { mapperOperation, parseOptionalNumberInput, toolCallArg } from '@/blocks/utils'

const NOTEBOOK_FIELD = ['notebookSelector', 'manualNotebookId'] as const
const SECTION_FIELD = ['sectionSelector', 'manualSectionId'] as const
const PAGE_FIELD = ['pageSelector', 'manualPageId'] as const

const NOTEBOOK_OPERATIONS = ['list_sections', 'create_section'] as const
const SECTION_OPERATIONS = ['list_pages', 'create_page'] as const
const PAGE_OPERATIONS = ['get_page_content', 'update_page', 'delete_page'] as const
const LIST_OPERATIONS = ['list_notebooks', 'list_sections', 'list_pages'] as const

function optionalString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  const trimmed = String(value).trim()
  return trimmed.length > 0 ? trimmed : undefined
}

export const MicrosoftOneNoteBlock: BlockConfig = {
  type: 'microsoft_onenote',
  name: 'Microsoft OneNote',
  description: 'Read and write OneNote notebooks, sections, and pages',
  authMode: AuthMode.OAuth,
  longDescription:
    "Work with the signed-in user's OneNote: list and create notebooks and sections, create pages from HTML or text, read page content, append or replace content on a page, and delete pages.",
  docsLink: 'https://docs.sim.ai/integrations/microsoft_onenote',
  category: 'tools',
  integrationType: IntegrationType.Documents,
  bgColor: '#FFFFFF',
  icon: MicrosoftOneNoteIcon,
  canvasPresentation: {
    defaultTitle: 'Microsoft OneNote',
    sentences: {
      byOperation: {
        list_notebooks: ['List notebooks'],
        create_notebook: [{ text: 'Create notebook', field: 'notebookName', core: true }],
        list_sections: [{ text: 'List sections in', field: NOTEBOOK_FIELD, core: true }],
        create_section: [
          { text: 'Create section', field: 'sectionName', core: true },
          { text: 'in', field: NOTEBOOK_FIELD, core: true },
        ],
        list_pages: [{ text: 'List pages in', field: SECTION_FIELD, core: true }],
        create_page: [
          'Create page',
          { text: 'titled', field: 'title' },
          { text: 'in', field: SECTION_FIELD, core: true },
        ],
        get_page_content: [{ text: 'Read', field: PAGE_FIELD, core: true }],
        update_page: [{ text: 'Update', field: PAGE_FIELD, core: true }],
        delete_page: [{ text: 'Delete', field: PAGE_FIELD, core: true }],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Create Page', id: 'create_page' },
        { label: 'Get Page Content', id: 'get_page_content' },
        { label: 'Update Page', id: 'update_page' },
        { label: 'Delete Page', id: 'delete_page' },
        { label: 'List Pages', id: 'list_pages' },
        { label: 'List Notebooks', id: 'list_notebooks' },
        { label: 'Create Notebook', id: 'create_notebook' },
        { label: 'List Sections', id: 'list_sections' },
        { label: 'Create Section', id: 'create_section' },
      ],
      value: () => 'list_notebooks',
    },
    {
      id: 'credential',
      title: 'Microsoft Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      serviceId: 'microsoft-onenote',
      requiredScopes: getScopesForService('microsoft-onenote'),
      placeholder: 'Select Microsoft account',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'Microsoft Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'notebookSelector',
      title: 'Notebook',
      type: 'project-selector',
      canonicalParamId: 'notebookId',
      serviceId: 'microsoft-onenote',
      selectorKey: 'microsoft.onenote.notebooks',
      placeholder: 'Select a notebook',
      dependsOn: ['credential'],
      mode: 'basic',
      condition: {
        field: 'operation',
        value: [...NOTEBOOK_OPERATIONS, ...SECTION_OPERATIONS, ...PAGE_OPERATIONS],
      },
      required: { field: 'operation', value: [...NOTEBOOK_OPERATIONS] },
    },
    {
      id: 'manualNotebookId',
      title: 'Notebook ID',
      type: 'short-input',
      canonicalParamId: 'notebookId',
      placeholder: 'Enter notebook ID',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: [...NOTEBOOK_OPERATIONS, ...SECTION_OPERATIONS, ...PAGE_OPERATIONS],
      },
      required: { field: 'operation', value: [...NOTEBOOK_OPERATIONS] },
    },
    {
      id: 'sectionSelector',
      title: 'Section',
      type: 'project-selector',
      canonicalParamId: 'sectionId',
      serviceId: 'microsoft-onenote',
      selectorKey: 'microsoft.onenote.sections',
      placeholder: 'Select a section',
      dependsOn: ['credential', 'notebookSelector'],
      mode: 'basic',
      condition: { field: 'operation', value: [...SECTION_OPERATIONS, ...PAGE_OPERATIONS] },
      required: { field: 'operation', value: [...SECTION_OPERATIONS] },
    },
    {
      id: 'manualSectionId',
      title: 'Section ID',
      type: 'short-input',
      canonicalParamId: 'sectionId',
      placeholder: 'Enter section ID',
      mode: 'advanced',
      condition: { field: 'operation', value: [...SECTION_OPERATIONS, ...PAGE_OPERATIONS] },
      required: { field: 'operation', value: [...SECTION_OPERATIONS] },
    },
    {
      id: 'pageSelector',
      title: 'Page',
      type: 'file-selector',
      canonicalParamId: 'pageId',
      serviceId: 'microsoft-onenote',
      selectorKey: 'microsoft.onenote.pages',
      placeholder: 'Select a page',
      dependsOn: ['credential', 'sectionSelector'],
      mode: 'basic',
      condition: { field: 'operation', value: [...PAGE_OPERATIONS] },
      required: { field: 'operation', value: [...PAGE_OPERATIONS] },
    },
    {
      id: 'manualPageId',
      title: 'Page ID',
      type: 'short-input',
      canonicalParamId: 'pageId',
      placeholder: 'Enter page ID',
      mode: 'advanced',
      condition: { field: 'operation', value: [...PAGE_OPERATIONS] },
      required: { field: 'operation', value: [...PAGE_OPERATIONS] },
    },
    {
      id: 'notebookName',
      title: 'Notebook Name',
      type: 'short-input',
      placeholder: 'Up to 128 characters, unique among your notebooks',
      condition: { field: 'operation', value: 'create_notebook' },
      required: { field: 'operation', value: 'create_notebook' },
    },
    {
      id: 'sectionName',
      title: 'Section Name',
      type: 'short-input',
      placeholder: 'Up to 50 characters, unique in the notebook',
      condition: { field: 'operation', value: 'create_section' },
      required: { field: 'operation', value: 'create_section' },
    },
    {
      id: 'title',
      title: 'Page Title',
      type: 'short-input',
      placeholder: 'Enter page title',
      condition: { field: 'operation', value: 'create_page' },
    },
    {
      id: 'contentFormat',
      title: 'Content Format',
      type: 'dropdown',
      options: [
        { label: 'HTML', id: 'html' },
        { label: 'Plain text', id: 'text' },
      ],
      value: () => 'html',
      condition: { field: 'operation', value: 'create_page' },
    },
    {
      id: 'content',
      title: 'Content',
      type: 'long-input',
      placeholder: 'e.g. <h1>Agenda</h1><ul><li>Item</li></ul>, or plain text',
      condition: { field: 'operation', value: 'create_page' },
      required: { field: 'operation', value: 'create_page' },
      wandConfig: {
        enabled: true,
        prompt:
          'Write the body of a OneNote page as simple HTML: headings, paragraphs, lists, and tables only. Return ONLY the HTML, without <html>, <head>, or <body> tags.',
      },
    },
    {
      id: 'changes',
      title: 'Changes',
      type: 'code',
      language: 'json',
      placeholder: '[{"target": "body", "action": "append", "content": "<p>Follow-up</p>"}]',
      condition: { field: 'operation', value: 'update_page' },
      required: { field: 'operation', value: 'update_page' },
      wandConfig: {
        enabled: true,
        generationType: 'json-object',
        prompt:
          'Generate a JSON array of OneNote page changes. Each item is {"target", "action", "position", "content"}: target is "body", "title", "#data-id", or a generated element ID; action is append, insert, prepend, or replace; position is after (default) or before; content is HTML. Replace needs a generated ID except for the title. Return ONLY the JSON array.',
      },
    },
    {
      id: 'includeIds',
      title: 'Include Element IDs',
      type: 'switch',
      mode: 'advanced',
      condition: { field: 'operation', value: 'get_page_content' },
    },
    {
      id: 'top',
      title: 'Max Results',
      type: 'short-input',
      placeholder: '1 to 100',
      mode: 'advanced',
      condition: { field: 'operation', value: [...LIST_OPERATIONS] },
    },
    {
      id: 'skip',
      title: 'Skip',
      type: 'short-input',
      placeholder: 'Number of results to skip',
      mode: 'advanced',
      condition: { field: 'operation', value: [...LIST_OPERATIONS] },
    },
  ],

  tools: {
    access: [
      'microsoft_onenote_list_notebooks',
      'microsoft_onenote_create_notebook',
      'microsoft_onenote_list_sections',
      'microsoft_onenote_create_section',
      'microsoft_onenote_list_pages',
      'microsoft_onenote_create_page',
      'microsoft_onenote_get_page_content',
      'microsoft_onenote_update_page',
      'microsoft_onenote_delete_page',
    ],
    config: {
      tool: (params) => `microsoft_onenote_${params.operation}`,
      params: (params, context) => {
        const operation = mapperOperation(params, context)
        const { oauthCredential, notebookId, sectionId, pageId } = params
        const paging = () => ({
          top: parseOptionalNumberInput(params.top, 'Max Results', {
            integer: true,
            min: 1,
            max: 100,
          }),
          skip: parseOptionalNumberInput(params.skip, 'Skip', { integer: true, min: 0 }),
        })
        switch (operation) {
          case 'list_notebooks':
            return {
              oauthCredential,
              ...paging(),
            }
          case 'create_notebook':
            return {
              oauthCredential,
              displayName:
                optionalString(params.notebookName) ?? toolCallArg(context, params.displayName),
            }
          case 'list_sections':
            return {
              oauthCredential,
              notebookId,
              ...paging(),
            }
          case 'create_section':
            return {
              oauthCredential,
              notebookId,
              displayName:
                optionalString(params.sectionName) ?? toolCallArg(context, params.displayName),
            }
          case 'list_pages':
            return {
              oauthCredential,
              sectionId,
              ...paging(),
            }
          case 'create_page':
            return {
              oauthCredential,
              sectionId,
              title: optionalString(params.title),
              content: params.content,
              contentFormat: params.contentFormat === 'text' ? 'text' : 'html',
            }
          case 'get_page_content':
            return {
              oauthCredential,
              pageId,
              includeIds: toBooleanFromInput(params.includeIds) ?? false,
            }
          case 'update_page':
            return { oauthCredential, pageId, changes: params.changes }
          case 'delete_page':
            return { oauthCredential, pageId }
          default:
            throw new Error(`Invalid Microsoft OneNote operation: ${operation}`)
        }
      },
    },
  },

  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Microsoft OneNote access token' },
    notebookId: { type: 'string', description: 'Notebook ID (canonical param)' },
    sectionId: { type: 'string', description: 'Section ID (canonical param)' },
    pageId: { type: 'string', description: 'Page ID (canonical param)' },
    notebookName: { type: 'string', description: 'Name for a new notebook' },
    sectionName: { type: 'string', description: 'Name for a new section' },
    title: { type: 'string', description: 'Title for a new page' },
    content: { type: 'string', description: 'HTML or plain-text body for a new page' },
    changes: { type: 'json', description: 'JSON array of page changes for Update Page' },
    includeIds: { type: 'boolean', description: 'Include generated element IDs in page content' },
    top: { type: 'number', description: 'Maximum number of results, from 1 to 100' },
    skip: { type: 'number', description: 'Number of results to skip' },
    contentFormat: { type: 'string', description: 'Page content format: html or text' },
  },

  outputs: {
    notebooks: {
      type: 'json',
      description: 'Notebooks (id, displayName, isDefault, isShared, userRole, webUrl, dates)',
      condition: { field: 'operation', value: 'list_notebooks' },
    },
    notebook: {
      type: 'json',
      description: 'The created notebook',
      condition: { field: 'operation', value: 'create_notebook' },
    },
    sections: {
      type: 'json',
      description: 'Sections (id, displayName, isDefault, webUrl, notebookId, notebookName)',
      condition: { field: 'operation', value: 'list_sections' },
    },
    section: {
      type: 'json',
      description: 'The created section',
      condition: { field: 'operation', value: 'create_section' },
    },
    pages: {
      type: 'json',
      description: 'Pages (id, title, level, order, webUrl, sectionId, dates)',
      condition: { field: 'operation', value: 'list_pages' },
    },
    page: {
      type: 'json',
      description: 'The created page',
      condition: { field: 'operation', value: 'create_page' },
    },
    hasMore: {
      type: 'boolean',
      description: 'Whether more results exist beyond this list',
      condition: { field: 'operation', value: [...LIST_OPERATIONS] },
    },
    content: {
      type: 'string',
      description: 'Page content as HTML',
      condition: { field: 'operation', value: 'get_page_content' },
    },
    pageId: {
      type: 'string',
      description: 'ID of the page that was read, updated, or deleted',
      condition: { field: 'operation', value: [...PAGE_OPERATIONS] },
    },
    updated: {
      type: 'boolean',
      description: 'Whether OneNote accepted the changes',
      condition: { field: 'operation', value: 'update_page' },
    },
    deleted: {
      type: 'boolean',
      description: 'Whether the page was deleted',
      condition: { field: 'operation', value: 'delete_page' },
    },
  },
}

export const MicrosoftOneNoteBlockMeta = {
  tags: ['microsoft-365', 'note-taking', 'meeting'],
  url: 'https://www.microsoft.com/en-us/microsoft-365/onenote/digital-note-taking-app',
  templates: [
    {
      icon: MicrosoftOneNoteIcon,
      title: 'OneNote pre-meeting pages',
      prompt:
        'Build a scheduled workflow that checks my Outlook calendar each morning and, for every meeting today, creates a OneNote page in my Meetings section titled with the meeting name, time, and attendees, with an empty agenda and notes list.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['meeting', 'calendar', 'automation'],
      alsoIntegrations: ['outlook'],
      featured: true,
    },
    {
      icon: MicrosoftOneNoteIcon,
      title: 'OneNote meeting summaries',
      prompt:
        'Create a workflow that takes a Fireflies meeting transcript, summarizes decisions and action items, and creates a OneNote page with the summary in the team notebook.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['meeting', 'automation'],
      alsoIntegrations: ['fireflies'],
    },
    {
      icon: MicrosoftOneNoteIcon,
      title: 'OneNote form responses',
      prompt:
        'Build a workflow that creates a OneNote page for each new Typeform submission, laying out the answers as a table so the team can annotate them.',
      modules: ['workflows'],
      category: 'operations',
      tags: ['automation'],
      alsoIntegrations: ['typeform'],
    },
    {
      icon: MicrosoftOneNoteIcon,
      title: 'OneNote email notes',
      prompt:
        'Create a workflow that watches Outlook for flagged emails and saves each one as a OneNote page with the sender, subject, and a short summary of what needs doing.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['email', 'automation'],
      alsoIntegrations: ['outlook'],
    },
    {
      icon: MicrosoftOneNoteIcon,
      title: 'OneNote action items to Planner',
      prompt:
        'Build a scheduled workflow that reads the OneNote pages changed today in my Meetings section, extracts action items with owners, and creates a Microsoft Planner task for each.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['meeting', 'automation'],
      alsoIntegrations: ['microsoft_planner'],
    },
    {
      icon: MicrosoftOneNoteIcon,
      title: 'OneNote notebook Q&A agent',
      prompt:
        'Create an agent that answers questions from a OneNote notebook: it lists the sections and pages, reads the relevant pages, and replies with an answer that links to the source pages.',
      modules: ['agent'],
      category: 'productivity',
      tags: ['research'],
    },
    {
      icon: MicrosoftOneNoteIcon,
      title: 'OneNote daily journal',
      prompt:
        'Build a scheduled workflow that appends a dated summary of the day’s closed Linear issues and merged GitHub pull requests to a running OneNote page.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['automation'],
      alsoIntegrations: ['linear', 'github'],
    },
  ],
  skills: [
    {
      name: 'prepare-meeting-page',
      description:
        'Create a OneNote page for an upcoming meeting with its title, time, attendees, and an agenda, ready for notes.',
      content:
        '# Prepare Meeting Page\n\nCreate a OneNote page before a meeting so notes have a home.\n\n## Steps\n1. Get the meeting title, start time, and attendees from the calendar event.\n2. Pick the section for meeting notes (List Notebooks, then List Sections, if it is not known).\n3. Create Page in that section, titled "<meeting title> - <date>", with the time and attendees, an Agenda heading with any agenda items, and an empty Notes heading.\n\n## Output\nThe new page title and its OneNote link (webUrl).',
    },
    {
      name: 'save-meeting-summary',
      description:
        'Write a meeting summary with decisions and action items to a new OneNote page in a chosen section.',
      content:
        '# Save Meeting Summary\n\n## Steps\n1. Summarize the transcript or notes into Decisions, Action Items (with owners and dates), and Open Questions.\n2. Format them as HTML headings and lists.\n3. Create Page in the requested section with the meeting name and date as the title.\n\n## Output\nThe page link (webUrl) and the action items listed.',
    },
    {
      name: 'append-to-onenote-page',
      description:
        'Add new content to the end of an existing OneNote page without changing what is already there.',
      content:
        '# Append to OneNote Page\n\n## Steps\n1. Find the page: List Pages in its section and match the title, or use the page ID you were given.\n2. Update Page with changes [{"target": "body", "action": "append", "content": "<p>...</p>"}].\n3. To add under a specific heading or list, first Get Page Content with includeIds, then target that element\'s generated ID.\n\n## Output\nConfirm the page that was updated.',
    },
    {
      name: 'answer-from-notebook',
      description: 'Answer a question from the pages of a OneNote notebook, citing the pages used.',
      content:
        '# Answer From Notebook\n\n## Steps\n1. List Sections in the notebook and pick the sections likely to hold the answer.\n2. List Pages in each of those sections (one section at a time) and pick relevant titles.\n3. Get Page Content for the most relevant pages, reading as few as needed.\n4. Answer from what the pages say only.\n\n## Output\nThe answer, followed by the titles and links of the pages it came from. Say so if the notebook does not contain the answer.',
    },
    {
      name: 'extract-onenote-action-items',
      description:
        'Pull action items and owners out of recent OneNote meeting pages for follow-up.',
      content:
        '# Extract OneNote Action Items\n\n## Steps\n1. List Pages in the meeting-notes section; pages come newest first.\n2. Get Page Content for pages changed in the requested period.\n3. Collect each action item with its owner, due date, and the page it came from.\n\n## Output\nA list of action items grouped by owner, each linking its source page.',
    },
  ],
} as const satisfies BlockMeta
