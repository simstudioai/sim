import type { SourceProviderKey } from '@/lib/mothership/sources/types'

/**
 * The read tools whose results show an item the crawler knows, and whose it is. The executor looks
 * here after every call, so this holds no more than that; the provider says which item it was.
 */
export const SOURCE_READ_TOOLS: Readonly<Record<string, SourceProviderKey>> = {
  google_drive_get_content: 'google-drive',
  confluence_retrieve: 'confluence',
  jira_retrieve: 'jira',
  linear_get_issue: 'linear',
  github_get_issue: 'github',
  github_get_issue_v2: 'github',
  github_pr: 'github',
  github_pr_v2: 'github',
}
