'use client'

import { useState } from 'react'
import { Chip } from '@sim/emcn'
import { Unlink } from '@sim/emcn/icons'
import { DisconnectConfirmModal } from '@/app/workspace/[workspaceId]/integrations/components/disconnect-confirm-modal'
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
      <Chip destructiveHover leftIcon={Unlink} edge='end' onClick={() => setIsOpen(true)}>
        Disconnect Glean
      </Chip>
      <DisconnectConfirmModal
        open={isOpen}
        onOpenChange={setIsOpen}
        name='Glean'
        text='Sim signs out of your Glean and stops importing. Imported content is kept'
        onConfirm={() => disconnect.mutateAsync({ credentialId, organizationId })}
      />
    </>
  )
}
