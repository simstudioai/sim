import { notFound } from 'next/navigation'

/**
 * Unmatched workspace paths render the workspace's own not-found inside the app shell; without
 * this route Next.js falls through to the root not-found, which drops the sidebar.
 */
export default function UnmatchedWorkspacePath() {
  notFound()
}
