import type { ResourceColumn } from '@/app/workspace/[workspaceId]/components/resource/resource'

/** The Logs list columns, shared with the route's loading frame so it paints the same layout. */
export const LOG_COLUMNS: readonly ResourceColumn[] = [
  { id: 'workflow', header: 'Workflow' },
  { id: 'status', header: 'Status' },
  { id: 'trigger', header: 'Trigger', dropOrder: 1 },
  { id: 'duration', header: 'Duration', align: 'end', dropOrder: 3 },
  { id: 'cost', header: 'Cost', align: 'end', dropOrder: 2 },
  { id: 'date', header: 'Started', widthMultiplier: 1.5, align: 'end', dropOrder: 4 },
]

/** The Logs and Dashboard views under the page title. */
export const LOGS_VIEWS = [
  { value: 'logs', label: 'Logs' },
  { value: 'dashboard', label: 'Dashboard' },
] as const
