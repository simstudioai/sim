'use client'

import type { ReactNode } from 'react'
import { ActivityRow } from '@sim/emcn'
import { SourceSetupModal } from '@/app/o/[organizationId]/settings/components/integrations/source-setup-modal'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { BrandIcon } from '@/blocks/brand-icon'
import type { ConnectorMeta } from '@/connectors/types'

interface AddOrganizationSourceModalProps {
  sources: {
    type: string
    meta: Pick<ConnectorMeta, 'name' | 'icon'>
    access: { admin: boolean; members: boolean }
    availabilityStatus?: 'loading' | 'error'
  }[]
  pending: boolean
  ready: boolean
  feedback: ReactNode
  onClose: () => void
  onSelect: (type: string, accessMode: 'admin' | 'members') => void
  descriptions: Readonly<Record<string, string>>
}

export function AddOrganizationSourceModal({
  sources,
  pending,
  ready,
  feedback,
  onClose,
  onSelect,
  descriptions,
}: AddOrganizationSourceModalProps) {
  const list = (
    <SettingsList empty='No sources available'>
      {sources.map(({ type, meta, access, availabilityStatus }) => {
        const available = access.admin || access.members
        const sourceReady = ready && !availabilityStatus
        return (
          <ActivityRow
            key={type}
            leading={<BrandIcon icon={meta.icon} />}
            title={meta.name}
            detail={
              availabilityStatus === 'error'
                ? "Couldn't check availability"
                : !sourceReady
                  ? 'Checking availability…'
                  : !available
                    ? 'Unavailable in this deployment'
                    : descriptions[type]
            }
            disabled={pending || !sourceReady || !available}
            onOpen={() => onSelect(type, access.admin ? 'admin' : 'members')}
          />
        )
      })}
    </SettingsList>
  )

  return (
    <SourceSetupModal title='Add source' srTitle='Add source' onClose={onClose} pending={pending}>
      <div className='flex flex-col gap-2 px-2'>
        {feedback}
        {list}
      </div>
    </SourceSetupModal>
  )
}
