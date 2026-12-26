import type { AssistantActionsResponse } from '@/lib/api/contracts/assistant-actions'
import { getCustomSourceIcon } from '@/lib/credential-groups/custom-source-icon'
import { isCustomMcpToolId } from '@/lib/credential-groups/managed-mcp-connectors'
import { resolveCredentialDisplay } from '@/lib/integrations/credential-display'
import { humanizeDisplayIdentifier } from '@/lib/mothership/tools/display'
import { getToolMetadata } from '@/tools/metadata'

type PresentedAction = Pick<
  AssistantActionsResponse['actions'][number],
  'toolId' | 'name' | 'fields'
>

const VALUE_LABELS: Record<string, Map<string, string>> = {
  contentType: new Map([
    ['text', 'Plain text'],
    ['html', 'HTML'],
  ]),
  responseStatus: new Map([
    ['accepted', 'Yes'],
    ['declined', 'No'],
    ['tentative', 'Maybe'],
  ]),
  sendUpdates: new Map([
    ['all', 'All guests'],
    ['externalOnly', 'Guests outside Google Calendar'],
    ['none', 'No one'],
  ]),
}

/**
 * Whether Assistant runs this tool on the person's account, and what it does there. A custom
 * source's tool does not say: its calls carry a receipt when one exists.
 */
export function assistantActionEffect(toolId: string): 'read' | 'write' | 'unknown' | null {
  if (isCustomMcpToolId(toolId)) return 'unknown'
  const metadata = getToolMetadata(toolId)
  return metadata?.assistant ? (metadata.effect ?? 'unknown') : null
}

export function assistantActionAccountDisplay(
  account: NonNullable<AssistantActionsResponse['actions'][number]['account']>
) {
  return account.customSource
    ? { icon: getCustomSourceIcon(account.customSource.iconUrl) }
    : resolveCredentialDisplay({ ...account, type: 'managed_oauth' })
}

/** Readable labels and enum text leave the reviewed invocation unchanged. */
export function assistantActionFieldPresentation(field: PresentedAction['fields'][number]) {
  const identifier = field.name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
  return {
    label:
      field.label === field.name ? humanizeDisplayIdentifier(identifier, 'sentence') : field.label,
    value: VALUE_LABELS[field.name]?.get(field.value) ?? field.value,
  }
}

/** Display labels and preview fields only; model-facing tool definitions remain unchanged. */
const PRESENTATIONS: Record<string, { title: string; primary: string[] }> = {
  gmail_draft_v2: { title: 'Draft email', primary: ['subject', 'body'] },
  gmail_send_v2: { title: 'Send email', primary: ['subject', 'body'] },
  google_calendar_create_v2: {
    title: 'Create calendar event',
    primary: ['summary', 'startDateTime', 'endDateTime'],
  },
  google_calendar_quick_add_v2: { title: 'Create calendar event', primary: ['text'] },
  google_calendar_respond_v2: { title: 'Reply to invite', primary: ['responseStatus', 'comment'] },
  google_calendar_update_v2: {
    title: 'Update calendar event',
    primary: ['summary', 'startDateTime', 'endDateTime'],
  },
  google_docs_create: { title: 'Create Google Doc', primary: ['title', 'content'] },
  google_docs_write: { title: 'Update Google Doc', primary: ['content'] },
  google_drive_create_folder: { title: 'Create Drive folder', primary: ['fileName'] },
  google_drive_upload: { title: 'Save file to Drive', primary: ['fileName', 'content'] },
  google_sheets_add_sheet_v2: { title: 'Add sheet to spreadsheet', primary: ['title'] },
  google_sheets_append_v2: { title: 'Add rows to spreadsheet', primary: ['values'] },
  google_sheets_create_spreadsheet_v2: {
    title: 'Create Google Sheet',
    primary: ['title', 'sheetTitles'],
  },
  google_sheets_format_cells_v2: {
    title: 'Format spreadsheet cells',
    primary: [
      'bold',
      'italic',
      'underline',
      'strikethrough',
      'fontFamily',
      'fontSize',
      'textColor',
      'backgroundColor',
      'horizontalAlignment',
      'verticalAlignment',
      'wrapStrategy',
      'numberFormatType',
      'numberFormatPattern',
    ],
  },
  google_sheets_write_v2: { title: 'Update spreadsheet', primary: ['values'] },
  jira_add_comment: { title: 'Add Jira comment', primary: ['body'] },
  jira_create_sprint: { title: 'Create Jira sprint', primary: ['name', 'goal'] },
  jira_update: { title: 'Update Jira issue', primary: ['summary', 'description'] },
  jira_write: { title: 'Create Jira issue', primary: ['summary', 'description'] },
  microsoft_excel_write_v2: { title: 'Update Excel spreadsheet', primary: ['values', 'formulas'] },
  microsoft_teams_write_channel: { title: 'Send Teams message', primary: ['content'] },
  microsoft_teams_write_chat: { title: 'Send Teams message', primary: ['content'] },
  outlook_draft: { title: 'Draft email', primary: ['subject', 'body'] },
  outlook_send: { title: 'Send email', primary: ['subject', 'body'] },
  salesforce_create_task: { title: 'Create Salesforce task', primary: ['subject', 'description'] },
  salesforce_update_task: { title: 'Update Salesforce task', primary: ['subject', 'description'] },
  slack_message: { title: 'Send Slack message', primary: ['blocks', 'text'] },
}

export function assistantActionPresentation(action: PresentedAction) {
  const presentation = PRESENTATIONS[action.toolId]
  const fields = action.fields.filter((field) => field.value !== '')
  const targets = fields.filter((field) => field.target)
  const primary = presentation
    ? presentation.primary.flatMap((name) =>
        fields.filter((field) => field.name === name && !field.target)
      )
    : fields.filter((field) => !field.target).slice(0, 2)
  const primaryNames = new Set(primary.map((field) => field.name))
  return {
    title: presentation?.title ?? action.name,
    targets,
    primary,
    details: fields.filter((field) => !field.target && !primaryNames.has(field.name)),
  }
}
