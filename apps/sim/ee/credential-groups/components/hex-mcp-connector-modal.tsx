'use client'

import { useState } from 'react'
import {
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  toast,
} from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import { HexIcon } from '@/components/icons'
import {
  useAddOrganizationAccountMcpProvider,
  useConfigureOrganizationHex,
  useOrganizationHexSetup,
} from '@/hooks/queries/organization-accounts'
import { DEFAULT_HEX_HOST } from '@/tools/hex/utils'

interface HexMcpConnectorModalProps {
  organizationId: string
  /** True when Hex is already added, so saving moves it to another host. */
  configured: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** Adds Hex, or moves it to another workspace host, such as eu.hex.tech. */
export function HexMcpConnectorModal({
  organizationId,
  configured,
  open,
  onOpenChange,
}: HexMcpConnectorModalProps) {
  const setup = useOrganizationHexSetup(organizationId, open && configured)
  const add = useAddOrganizationAccountMcpProvider()
  const configure = useConfigureOrganizationHex()
  const [hostInput, setHostInput] = useState<string | null>(null)
  const savedHost = configured ? setup.data?.host : DEFAULT_HEX_HOST
  const host = hostInput ?? savedHost ?? ''
  const pending = add.isPending || configure.isPending
  const setupError = configured ? setup.error : null
  const error = add.error ?? configure.error ?? setupError
  const fieldAvailable = savedHost !== undefined && !setupError
  const canSave =
    fieldAvailable && Boolean(host.trim()) && (!configured || host.trim() !== savedHost)
  const title = configured ? 'Configure Hex' : 'Add Hex'

  const handleOpenChange = (nextOpen: boolean) => {
    if (pending && !nextOpen) return
    onOpenChange(nextOpen)
  }

  const handleSubmit = async () => {
    if (!canSave || pending) return
    try {
      if (configured) await configure.mutateAsync({ organizationId, host: host.trim() })
      else await add.mutateAsync({ organizationId, connectorId: 'hex', host: host.trim() })
      toast.success(configured ? 'Hex configuration saved' : 'Hex added')
      onOpenChange(false)
    } catch (submitError) {
      toast.error(getErrorMessage(submitError, 'Failed to save Hex'))
    }
  }

  return (
    <ChipModal
      open={open}
      onOpenChange={handleOpenChange}
      dismissDisabled={pending}
      srTitle={title}
      size='md'
    >
      <ChipModalHeader
        icon={HexIcon}
        onClose={() => handleOpenChange(false)}
        closeDisabled={pending}
      >
        {title}
      </ChipModalHeader>
      <ChipModalBody>
        {configured && setup.isPending && (
          <p role='status' className='px-2 text-[var(--text-muted)] text-caption'>
            Loading Hex configuration...
          </p>
        )}
        {fieldAvailable && (
          <ChipModalField
            type='input'
            title='Workspace host'
            value={host}
            onChange={setHostInput}
            placeholder={DEFAULT_HEX_HOST}
            disabled={pending}
            maxLength={2048}
            required
            hint={
              configured
                ? 'The hex.tech host you sign in on, such as eu.hex.tech. Changing it requires people to reconnect their Hex accounts.'
                : 'The hex.tech host you sign in on, such as eu.hex.tech.'
            }
          />
        )}
        <ChipModalError>{error ? getErrorMessage(error) : null}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={() => handleOpenChange(false)}
        cancelDisabled={pending}
        primaryAction={{
          label: pending ? (configured ? 'Saving...' : 'Adding...') : configured ? 'Save' : 'Add',
          onClick: () => void handleSubmit(),
          disabled: pending || !canSave,
        }}
      />
    </ChipModal>
  )
}
