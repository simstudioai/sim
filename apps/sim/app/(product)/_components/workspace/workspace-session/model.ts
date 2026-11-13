/**
 * The workspace heading the server-gated fixtures fill, and the read every workspace page reports.
 * The Logs records, which live adapters also fill, are in `shared/workspace-records.ts`.
 */

export interface WorkspaceSummary {
  id: string
  name: string
  description: string
}

/**
 * How a page's read stands. Pending paints only the page's chrome; a failure keeps the chrome and
 * offers Retry where the content would be.
 */
export type WorkspaceRead =
  | { status: 'ready' }
  | { status: 'pending' }
  | { status: 'error'; message: string; retrying?: boolean; onRetry: () => void }
