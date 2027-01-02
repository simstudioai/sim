'use client'
import { AuthButton, AuthStatusContent } from '@sim/auth-ui'
import { AuthSubmitButton } from '@/app/(auth)/components'

interface InviteStatusCardProps {
  title: string
  description: string | React.ReactNode
  details?: React.ReactNode
  actions?: Array<{
    label: string
    onClick: () => void
    disabled?: boolean
    loading?: boolean
    /** The -ing label while it runs (`Accepting…`); defaults to the label with an ellipsis. */
    loadingLabel?: string
  }>
}

const EMPTY_ACTIONS: NonNullable<InviteStatusCardProps['actions']> = []

export function InviteStatusCard({
  title,
  description,
  details,
  actions = EMPTY_ACTIONS,
}: InviteStatusCardProps) {
  return (
    <AuthStatusContent title={title} description={description} detail={details}>
      {actions.length > 0 &&
        actions.map((action, index) =>
          index === 0 ? (
            <AuthSubmitButton
              key={action.label}
              type='button'
              onClick={action.onClick}
              disabled={action.disabled}
              loading={action.loading}
              loadingLabel={action.loadingLabel ?? `${action.label}…`}
            >
              {action.label}
            </AuthSubmitButton>
          ) : (
            <AuthButton
              key={action.label}
              onClick={action.onClick}
              disabled={action.disabled}
              loading={action.loading}
              loadingLabel={action.loadingLabel ?? `${action.label}…`}
            >
              {action.label}
            </AuthButton>
          )
        )}
    </AuthStatusContent>
  )
}
