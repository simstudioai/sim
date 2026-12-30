'use client'

import { ChipConfirmModal } from '@sim/emcn'
import type { OrganizationAccountsSettings } from '@/lib/api/contracts/organization-accounts'
import { useUpdateOrganizationAccounts } from '@/hooks/queries/organization-accounts'

interface OrganizationSlackAccountRemovalProps {
  organizationId: string
  group: NonNullable<OrganizationAccountsSettings['credentialGroup']>
  onClose: () => void
}

export function OrganizationSlackAccountRemoval({
  organizationId,
  group,
  onClose,
}: OrganizationSlackAccountRemovalProps) {
  const update = useUpdateOrganizationAccounts()
  return (
    <ChipConfirmModal
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title='Remove Slack app setup'
      text="Your organization's Slack accounts are disconnected and their app configuration is cleared. Remove connections that use them first"
      confirm={{
        label: 'Remove',
        pendingLabel: 'Removing…',
        variant: 'destructive',
        onClick: () =>
          update.mutateAsync({
            organizationId,
            groupId: group.id,
            update: {
              options: group.options
                .filter((option) => option.provider !== 'slack')
                .map(({ id, provider, label, required }) => ({ id, provider, label, required })),
            },
          }),
      }}
    />
  )
}
