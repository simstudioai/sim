'use client'

import { type ReactNode, useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Dialog } from '@sim/emcn/dialog'
import { Icon } from '@sim/emcn/icon'
import { SearchField } from '@sim/emcn/search-field'
import { ConnectorMark } from '@/app/(product)/_components/connector-mark/connector-mark'
import { RecordRows } from '@/app/(product)/_components/workspace/record-rows/record-rows'
import { GENERIC_SECRETS_SOURCE_TYPE } from '@/app/(product)/o/[organizationId]/settings/_components/sections/integrations/generic-secrets'

interface AddSourceModalProps {
  sources: {
    type: string
    name: string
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

/** Generic Secrets has no provider, so it takes the same mark the Integrations list gives it. */
const mark = (type: string) =>
  type === GENERIC_SECRETS_SOURCE_TYPE ? <Icon name='I070' /> : <ConnectorMark type={type} />

export function AddSourceModal({
  sources,
  pending,
  ready,
  feedback,
  onClose,
  onSelect,
  descriptions,
}: AddSourceModalProps) {
  const [search, setSearch] = useState('')
  const term = search.trim().toLowerCase()
  const matching = sources.filter((source) => source.name.toLowerCase().includes(term))
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose()
      }}
      title='Add source'
      cancelLabel='Close'
      submitOnEnter={false}
    >
      <RecordRows
        label='Sources'
        empty={term ? 'No matching sources' : 'No sources available'}
        search={
          <SearchField
            variant='quiet'
            label='Search sources'
            placeholder='Search sources…'
            value={search}
            onValueChange={setSearch}
          />
        }
        bounded
      >
        {matching.map(({ type, name, access, availabilityStatus }) => {
          const available = access.admin || access.members
          const sourceReady = ready && !availabilityStatus
          const description =
            availabilityStatus === 'error'
              ? 'Failed to check availability'
              : !sourceReady
                ? undefined
                : !available
                  ? 'Unavailable in this deployment'
                  : descriptions[type]
          return pending || !sourceReady || !available ? (
            <ActivityRow
              readOnly
              density='compact'
              key={type}
              leading={mark(type)}
              title={name}
              detail={description}
            />
          ) : (
            <ActivityRow
              key={type}
              density='compact'
              leading={mark(type)}
              title={name}
              detail={description}
              onOpen={() => onSelect(type, access.admin ? 'admin' : 'members')}
            />
          )
        })}
      </RecordRows>
      {feedback}
    </Dialog>
  )
}
