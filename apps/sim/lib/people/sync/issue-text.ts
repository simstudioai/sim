import type {
  DirectoryIssueField,
  PeopleSyncIssue,
  PeopleSyncIssueCategory,
  PeopleSyncStatus,
} from '@/lib/api/contracts/people-sync'
import { OKTA_DOMAIN_PATTERN } from '@/lib/core/security/input-validation'

type DirectorySource = PeopleSyncStatus['source']

/** How the issue list names a source in running text. */
export const DIRECTORY_SOURCE_TEXT: Record<DirectorySource, string> = {
  okta: 'Okta',
  entra: 'Microsoft Entra ID',
  scim: 'your identity provider',
}

export const ISSUE_CATEGORY_LABELS: Record<PeopleSyncIssueCategory, string> = {
  resolved: 'Resolved automatically',
  kept: 'Frozen since last sync',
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

/** Why the sync could not publish an account by its email. */
export function emailProblem(
  issue: Pick<PeopleSyncIssue, 'kind' | 'email'>,
  sourceText: string
): string {
  if (issue.kind === 'duplicate_email')
    return `Shares ${issue.email ?? 'an email'} with another account`
  return issue.email ? `Email not valid: ${issue.email}` : `No email in ${sourceText}`
}

/** What is wrong with the account in the source, and what the sync did about it. */
export function describeIssue(
  issue: PeopleSyncIssue,
  category: PeopleSyncIssueCategory,
  source: DirectorySource
): { problem: string; outcome: string } {
  switch (category) {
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
        problem: emailProblem(issue, DIRECTORY_SOURCE_TEXT[source]),
        outcome: category === 'kept' ? 'Kept with details from the last sync' : 'Left out',
      }
    case 'changed':
      switch (issue.kind) {
        case 'manager_ambiguous':
          return {
            problem: issue.reference
              ? `Manager ${issue.reference} matches more than one account`
              : 'Manager matches more than one account',
            outcome: 'No manager linked',
          }
        case 'manager_cleared':
          return { problem: 'Manager is part of a reporting loop', outcome: 'Manager removed' }
        default:
          return {
            problem: `${listFormat.format(issue.fields.map((field) => FIELD_LABELS[field]))} not text`,
            outcome: issue.keptPrevious ? 'Kept from the last sync' : 'Left empty',
          }
      }
  }
}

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
  if (source !== 'okta' || !target || !OKTA_DOMAIN_PATTERN.test(target)) return null
  return `https://${target.replace(/^([^.]+)\./, '$1-admin.')}/admin/user/profile/view/${id}`
}
