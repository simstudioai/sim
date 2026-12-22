'use client'

import { type ReactNode, useState } from 'react'
import {
  ActivityRow,
  ChipInput,
  ChipModal,
  ChipModalBody,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
} from '@sim/emcn'
import { Search } from '@sim/emcn/icons'
import {
  GENERIC_SECRETS_SOURCE_TYPE,
  GenericSecretSourceIcon,
} from '@/app/o/[organizationId]/settings/components/integrations/generic-secret-source'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import type { ConnectorMeta } from '@/connectors/types'

interface AddOrganizationSourceModalProps {
  sources: {
    type: string
    meta: Pick<ConnectorMeta, 'name' | 'icon'> & { auth?: ConnectorMeta['auth'] }
    access: { admin: boolean; members: boolean }
    availabilityStatus?: 'loading' | 'error'
  }[]
  pending: boolean
  ready: boolean
  feedback: ReactNode
  onClose: () => void
  onSelect: (type: string, accessMode: 'admin' | 'members') => void
  descriptions?: Readonly<Record<string, string>>
  compact?: boolean
}

export function AddOrganizationSourceModal({
  sources,
  pending,
  ready,
  feedback,
  onClose,
  onSelect,
  descriptions,
  compact = false,
}: AddOrganizationSourceModalProps) {
  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
  const visible = sources.filter(({ meta }) => meta.name.toLowerCase().includes(query))
  const list = (
    <SettingsList title='Sources' empty={query ? 'No matching sources' : 'No sources available'}>
      {visible.map(({ type, meta, access, availabilityStatus }) => {
        const available = access.admin || access.members
        const sourceReady = ready && !availabilityStatus
        return (
          <ActivityRow
            key={type}
            density='comfortable'
            leading={
              type === GENERIC_SECRETS_SOURCE_TYPE ? (
                <GenericSecretSourceIcon size='sm' />
              ) : (
                <meta.icon />
              )
            }
            title={meta.name}
            detail={
              availabilityStatus === 'error'
                ? 'Could not check availability'
                : !sourceReady
                  ? 'Checking availability'
                  : !available
                    ? 'Unavailable in this deployment'
                    : (descriptions?.[type] ??
                      (access.admin
                        ? meta.auth?.mode === 'apiKey'
                          ? 'Connect an API token'
                          : meta.auth?.mode === 'oauth' &&
                              meta.auth.adminCredentialType === 'service_account'
                            ? 'Connect a service account'
                            : 'Connect an admin account'
                        : type === 'slack'
                          ? 'Set up your Slack app'
                          : 'Connect member accounts'))
            }
            disabled={pending || !sourceReady || !available}
            onOpen={() => onSelect(type, access.admin ? 'admin' : 'members')}
          />
        )
      })}
    </SettingsList>
  )

  return (
    <ChipModal
      open
      dismissDisabled={pending}
      onOpenChange={(open) => !open && onClose()}
      srTitle='Add source'
    >
      <ChipModalHeader onClose={onClose}>Add source</ChipModalHeader>
      <ChipModalBody>
        {!compact && (
          <ChipModalField type='custom' title='Find a source' submitOnEnter={false}>
            <ChipInput
              icon={Search}
              placeholder='Search sources'
              aria-label='Find a source'
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              disabled={pending}
            />
          </ChipModalField>
        )}
        <div className='flex flex-col gap-2 px-2'>
          {feedback}
          {list}
        </div>
      </ChipModalBody>
      <ChipModalFooter onCancel={onClose} defaultAction='dismiss' />
    </ChipModal>
  )
}
