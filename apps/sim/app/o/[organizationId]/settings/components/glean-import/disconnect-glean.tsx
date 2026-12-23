'use client'

import { useState } from 'react'
import { Chip, ChipConfirmModal } from '@sim/emcn'
import { useDisconnectPersonalOrganizationAccount } from '@/hooks/queries/organization-accounts'

interface DisconnectGleanProps {
  organizationId: string
  credentialId: string
}

/** The way out: signs Sim out of the person's Glean and leaves what they imported. */
export function DisconnectGlean({ organizationId, credentialId }: DisconnectGleanProps) {
  const disconnect = useDisconnectPersonalOrganizationAccount()
  const [isOpen, setIsOpen] = useState(false)

  return (
    <>
      <Chip onClick={() => setIsOpen(true)}>Disconnect Glean</Chip>
      <ChipConfirmModal
        open={isOpen}
        onOpenChange={setIsOpen}
        title='Disconnect Glean'
        text='Sim signs out of your Glean and stops importing from it. Everything already imported stays in Sim'
        confirm={{
          label: 'Disconnect',
          pendingLabel: 'Disconnecting…',
          onClick: () => disconnect.mutateAsync({ credentialId, organizationId }),
        }}
      />
    </>
  )
}
