'use client'

import { useState } from 'react'
import {
  ChipModal,
  ChipModalBody,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  toast,
} from '@sim/emcn'
import { HexIcon } from '@/components/icons'
import { QueryLoadError } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui'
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
  const fieldAvailable = savedHost !== undefined && !setupError
  const canSave =
    fieldAvailable && Boolean(host.trim()) && (!configured || host.trim() !== savedHost)
  const title = configured ? 'Configure Hex' : 'Add Hex'

  const handleSubmit = async () => {
    if (configured) await configure.mutateAsync({ organizationId, host: host.trim() })
    else await add.mutateAsync({ organizationId, connectorId: 'hex', host: host.trim() })
    toast.success(configured ? 'Hex configuration saved' : 'Hex added')
  }

  return (
    <ChipModal open={open} onOpenChange={onOpenChange} srTitle={title} size='md'>
      <ChipModalHeader icon={HexIcon} onClose={() => onOpenChange(false)}>
        {title}
      </ChipModalHeader>
      <ChipModalBody>
        {configured && setup.isPending && <LoadingStatus>Loading Hex configuration…</LoadingStatus>}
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
              configured ? 'Changing it requires people to reconnect their Hex accounts' : undefined
            }
          />
        )}
        {setupError && <QueryLoadError query={setup} fallback="Couldn't load Hex configuration" />}
      </ChipModalBody>
      <ChipModalFooter
        onCancel={() => onOpenChange(false)}
        primaryAction={{
          label: configured ? 'Save' : 'Add',
          pendingLabel: configured ? 'Saving…' : 'Adding…',
          onClick: handleSubmit,
          errorFallback: "Couldn't save Hex. Try again",
          disabled: !canSave,
        }}
      />
    </ChipModal>
  )
}
