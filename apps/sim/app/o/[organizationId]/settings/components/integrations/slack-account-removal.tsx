'use client'

import { ChipConfirmModal } from '@sim/emcn'
import type { OrganizationAccountsSettings } from '@/lib/api/contracts/organization-accounts'
import { useUpdateOrganizationAccounts } from '@/hooks/queries/organization-accounts'

interface OrganizationSlackAccountRemovalProps {
  organizationId: string
  group: NonNullable<OrganizationAccountsSettings['credentialGroup']>
  onClose: () => void
  onRemoved: () => void
}

export function OrganizationSlackAccountRemoval({
  organizationId,
  group,
  onClose,
  onRemoved,
}: OrganizationSlackAccountRemovalProps) {
  const update = useUpdateOrganizationAccounts()
  return (
    <ChipConfirmModal
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title='Remove Slack app setup'
      text="This disconnects your organization's Slack accounts and clears their saved app configuration. Remove any connections using these accounts first"
      confirm={{
        label: 'Remove',
        pendingLabel: 'Removing…',
        variant: 'destructive',
        onClick: async () => {
          await update.mutateAsync({
            organizationId,
            groupId: group.id,
            update: {
              options: group.options
                .filter((option) => option.provider !== 'slack')
                .map(({ id, provider, label, required }) => ({ id, provider, label, required })),
            },
          })
          onRemoved()
        },
      }}
    />
  )
}
