import { Text } from '@react-email/components'
import { formatCount } from '@sim/utils/formatting'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout, EmailStrong } from '@/components/emails/components'

/** One inactive workspace as the report lists it. */
export interface InactiveWorkspaceEmailRow {
  name: string
  /** Team, Managed or Member. */
  kindLabel: string
  ownerName: string | null
  /** Already formatted, or null when nothing was recorded. */
  lastVisit: string | null
  lastRun: string | null
}

interface InactiveWorkspacesEmailProps {
  organizationName: string
  /** Every inactive workspace, of which `workspaces` lists the first few. */
  total: number
  workspaces: InactiveWorkspaceEmailRow[]
  /** The organization's Workspaces settings, on the Inactive group. */
  reviewLink: string
}

const SECONDARY_TEXT = { ...baseStyles.paragraph, margin: '0 0 12px' } as const

/**
 * The monthly report sent to an organization's owners and admins of the workspaces nobody has
 * visited or run anything in for 90 days. It only reports; nothing is archived automatically.
 */
export function InactiveWorkspacesEmail({
  organizationName,
  total,
  workspaces,
  reviewLink,
}: InactiveWorkspacesEmailProps) {
  const noun = total === 1 ? 'workspace has' : 'workspaces have'
  return (
    <EmailLayout
      preview={`${total} ${noun} gone unused in ${organizationName}`}
      showUnsubscribe={true}
    >
      <Text style={baseStyles.paragraph}>
        {formatCount(total)} {noun} had no visits and no runs in the last 90 days in{' '}
        <EmailStrong>{organizationName}</EmailStrong>. Nothing has been changed. Review them and
        delete the ones nobody needs.
      </Text>
      {workspaces.map((row) => (
        <Text key={`${row.name}-${row.ownerName}`} style={SECONDARY_TEXT}>
          <EmailStrong>{row.name}</EmailStrong> · {row.kindLabel}
          {row.ownerName ? ` · ${row.ownerName}` : ''}
          <br />
          Last visit: {row.lastVisit ?? 'none recorded'} · Last run: {row.lastRun ?? 'never'}
        </Text>
      ))}
      {total > workspaces.length ? (
        <Text style={baseStyles.paragraph}>
          {`And ${formatCount(total - workspaces.length)} more.`}
        </Text>
      ) : null}
      <EmailButton href={reviewLink}>Review inactive workspaces</EmailButton>
    </EmailLayout>
  )
}
