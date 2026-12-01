import type { DirectoryIssueField } from '@/lib/api/contracts/people-sync'

/** A field the source returned too long or as the wrong type, which the reader left empty. */
export interface DirectoryFieldIssue {
  kind: 'field_cleared'
  field: DirectoryIssueField
}

/** Source identities and reporting references, independent of Sim accounts and memberships. */
export interface DirectoryPerson {
  externalId: string
  managerExternalId: string | null
  name: string
  /** Normalized; empty when the source gives no address. */
  email: string
  /** The source's sign-in name: Okta `login`, Entra `userPrincipalName`, SCIM `userName`. */
  login: string | null
  title: string | null
  department: string | null
  location: string | null
  /** `YYYY-MM-DD`, when the source records a hire or start date. */
  startDate: string | null
  /** IANA time zone, when the source records one. */
  timezone: string | null
  issues: DirectoryFieldIssue[]
}

export interface DirectoryReportRequest {
  managerId: string
  cursor: string | null
}

export type DirectoryReportResult =
  | { managerId: string; reportIds: string[]; next: string | null }
  | { managerId: string; retryAfterMs: number }

/** A stateless page reader. The caller owns the checkpoints for users and individual manager lists. */
export interface DirectoryReader {
  sourceId: string
  users: (cursor: string | null) => Promise<{ people: DirectoryPerson[]; next: string | null }>
  reports?: (items: readonly DirectoryReportRequest[]) => Promise<DirectoryReportResult[]>
}
