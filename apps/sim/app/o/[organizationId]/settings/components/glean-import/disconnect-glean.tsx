'use client'

import { useState } from 'react'
import { Chip, ChipConfirmModal, ChipModalError } from '@sim/emcn'
import { useRefreshGleanImport } from '@/hooks/queries/glean-import'
import { useDisconnectPersonalOrganizationAccount } from '@/hooks/queries/organization-accounts'

interface DisconnectGleanProps {
  organizationId: string
  credentialId: string
}

/** The way out: signs Sim out of the person's Glean and leaves what they imported. */
export function DisconnectGlean({ organizationId, credentialId }: DisconnectGleanProps) {
  const disconnect = useDisconnectPersonalOrganizationAccount()
  const refresh = useRefreshGleanImport(organizationId)
  const [isOpen, setIsOpen] = useState(false)

  /** Awaited rather than given as a callback, which is dropped once the account and this are gone. */
  const confirm = async () => {
    try {
      await disconnect.mutateAsync({ credentialId, organizationId })
    } catch {
      return
    }
    setIsOpen(false)
    await refresh()
  }

  return (
    <>
      <Chip
        onClick={() => {
          disconnect.reset()
          setIsOpen(true)
        }}
      >
        Disconnect Glean
      </Chip>
      <ChipConfirmModal
        open={isOpen}
        onOpenChange={(open) => {
          if (!disconnect.isPending) setIsOpen(open)
        }}
        title='Disconnect Glean'
        text='Sim signs out of your Glean and stops importing from it. Everything already imported stays in Sim.'
        confirm={{
          label: 'Disconnect',
          pendingLabel: 'Disconnecting',
          pending: disconnect.isPending,
          onClick: () => void confirm(),
        }}
      >
        <ChipModalError>{disconnect.error?.message}</ChipModalError>
      </ChipConfirmModal>
    </>
  )
}
