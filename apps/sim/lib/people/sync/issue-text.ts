import type {
  DirectoryIssueField,
  PeopleSyncIssue,
  PeopleSyncIssueCategory,
  PeopleSyncStatus,
} from '@/lib/api/contracts/people-sync'

type DirectorySource = PeopleSyncStatus['source']

/** How the issue list names a source in running text. */
export const DIRECTORY_SOURCE_TEXT: Record<DirectorySource, string> = {
  okta: 'Okta',
  entra: 'Microsoft Entra ID',
  scim: 'your identity provider',
}

export const ISSUE_CATEGORY_LABELS: Record<PeopleSyncIssueCategory, string> = {
  review: 'Needs review',
  resolved: 'Resolved automatically',
  kept: 'Showing previous details',
  skipped: 'Skipped',
  changed: 'Changed',
}

const FIELD_LABELS: Record<DirectoryIssueField, string> = {
  title: 'Title',
  department: 'Department',
  location: 'Location',
  manager: 'Manager',
}

const listFormat = new Intl.ListFormat('en', { type: 'conjunction' })

/** What is wrong with the account in the source, and what the sync did about it. */
export function describeIssue(
  issue: PeopleSyncIssue,
  category: PeopleSyncIssueCategory,
  source: DirectorySource
): { problem: string; outcome: string } {
  switch (category) {
    case 'review':
      return {
        problem: `Shares ${issue.email ?? 'an email'}`,
        outcome: issue.keptPrevious ? 'Showing details from the last sync' : 'Left out',
      }
    case 'resolved':
      return {
        problem: `Shares ${issue.email ?? 'an email'}`,
        outcome: issue.chosenName
          ? `Left out; ${issue.chosenName} uses the email`
          : 'Left out; the account named by the email uses it',
      }
    case 'kept':
    case 'skipped':
      return {
        problem: issue.email
          ? `Email not valid: ${issue.email}`
          : `No email in ${DIRECTORY_SOURCE_TEXT[source]}`,
        outcome: category === 'kept' ? 'Showing details from the last sync' : 'Left out',
      }
    case 'changed':
      return issue.kind === 'manager_cleared'
        ? { problem: 'Manager is part of a reporting loop', outcome: 'Manager removed' }
        : {
            problem: `${listFormat.format(issue.fields.map((field) => FIELD_LABELS[field]))} too long or not text`,
            outcome: issue.keptPrevious ? 'Kept from the last sync' : 'Left empty',
          }
  }
}

const OKTA_HOST = /^([a-z0-9-]+)\.(okta\.com|oktapreview\.com|okta-emea\.com)$/

/**
 * The account's page in the source's admin console, or null when the source has none Sim can
 * address: SCIM, or an Okta organization reached through a custom domain.
 */
export function adminConsoleUrl(
  source: DirectorySource,
  target: string | undefined,
  externalId: string
): string | null {
  const id = encodeURIComponent(externalId)
  if (source === 'entra')
    return `https://entra.microsoft.com/#view/Microsoft_AAD_UsersAndTenants/UserProfileMenuBlade/~/overview/userId/${id}`
  const host = source === 'okta' && target ? OKTA_HOST.exec(target) : null
  return host ? `https://${host[1]}-admin.${host[2]}/admin/user/profile/view/${id}` : null
}
