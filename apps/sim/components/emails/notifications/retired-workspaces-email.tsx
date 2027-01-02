import { Link, Text } from '@react-email/components'
import { formatCount } from '@sim/utils/formatting'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout, EmailStrong } from '@/components/emails/components'

/** One retired workspace as the notice lists it. */
export interface RetiredWorkspaceEmailRow {
  name: string
  /** The departed member, or null when their account is gone. */
  memberName: string | null
  /** Already formatted. */
  deletesOn: string
  /** The workspace's report: what it holds and whether each item was used. */
  reportLink: string
}

interface RetiredWorkspacesEmailProps {
  organizationName: string
  workspaces: RetiredWorkspaceEmailRow[]
  /** The organization's Workspaces settings, on the Retired group. */
  reviewLink: string
}

const SECONDARY_TEXT = { ...baseStyles.paragraph, margin: '0 0 12px' } as const

/**
 * Tells an organization's owners and admins that members left and their member workspaces were
 * retired: nothing in them runs, and each is deleted on its date unless someone deletes or transfers
 * it, or the member rejoins, first.
 */
export function RetiredWorkspacesEmail({
  organizationName,
  workspaces,
  reviewLink,
}: RetiredWorkspacesEmailProps) {
  const single = workspaces.length === 1
  return (
    <EmailLayout
      preview={
        single
          ? `A member's workspace was retired in ${organizationName}`
          : `${workspaces.length} members' workspaces were retired in ${organizationName}`
      }
      showUnsubscribe={true}
    >
      <Text style={baseStyles.paragraph}>
        {single ? 'A member left ' : `${formatCount(workspaces.length)} members left `}
        <EmailStrong>{organizationName}</EmailStrong>.{' '}
        {single
          ? 'Their workspace no longer runs and is deleted on the date shown unless you transfer it or they rejoin. Review it and keep what your team needs.'
          : 'Their workspaces no longer run, and each is deleted on the date shown unless you transfer it or its member rejoins. Review them and keep what your team needs.'}
      </Text>
      {workspaces.map((row) => (
        <Text key={row.reportLink} style={SECONDARY_TEXT}>
          <Link href={row.reportLink} style={baseStyles.link}>
            <EmailStrong>{row.name}</EmailStrong>
          </Link>
          {row.memberName ? ` · ${row.memberName}` : ''}
          <br />
          Deletes {row.deletesOn}
        </Text>
      ))}
      <EmailButton href={reviewLink}>Review retired workspaces</EmailButton>
    </EmailLayout>
  )
}
