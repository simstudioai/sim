'use client'

import { ActivityRow } from '@sim/emcn'
import { Plus, RefreshCw } from '@sim/emcn/icons'
import { SettingsRowActions } from '@/components/settings/settings-row-actions'
import { toastError } from '@/lib/api/client/error-toast'
import type { ViewerConnectorMembership } from '@/lib/api/contracts/knowledge/connectors'
import { useStartConnectorMemberEnrollment } from '@/hooks/queries/kb/connectors'

type UnconnectedMembership = Exclude<ViewerConnectorMembership, 'connected'>

/** Revoked and unverified viewers get the server's refusal as the row, with no action to retry. */
const MEMBERSHIP_STATES: Record<UnconnectedMembership, { title: string; action?: string }> = {
  not_enrolled: { title: 'Your account is not connected', action: 'Connect your account' },
  invited: { title: 'Your account is not connected', action: 'Connect your account' },
  needs_reauth: { title: 'Your account needs to be reconnected', action: 'Reconnect' },
  revoked: { title: 'An admin removed your access to Connections' },
  unverified_email: { title: 'Verify your email address before connecting an account' },
}

interface ConnectorMemberEnrollmentProps {
  /** The connection's name, for the action's accessible name. */
  subject: string
  knowledgeBaseId: string
  connectorId: string
  isSearchIndex: boolean
  membership: UnconnectedMembership
}

export function ConnectorMemberEnrollment({
  subject,
  knowledgeBaseId,
  connectorId,
  isSearchIndex,
  membership,
}: ConnectorMemberEnrollmentProps) {
  const enrollment = useStartConnectorMemberEnrollment()
  const { title, action } = MEMBERSHIP_STATES[membership]

  return (
    <ActivityRow
      readOnly
      flush
      title={title}
      actions={
        action ? (
          <SettingsRowActions
            subject={subject}
            actions={[
              {
                id: 'enroll',
                label: enrollment.isPending
                  ? action === 'Reconnect'
                    ? 'Reconnecting…'
                    : 'Connecting…'
                  : action,
                icon: action === 'Reconnect' ? RefreshCw : Plus,
                primary: true,
                disabled: enrollment.isPending,
                onSelect: () =>
                  enrollment.mutate(
                    { knowledgeBaseId, connectorId, directOAuth: isSearchIndex },
                    { onError: (error) => toastError("Couldn't connect account", error) }
                  ),
              },
            ]}
          />
        ) : undefined
      }
    />
  )
}
