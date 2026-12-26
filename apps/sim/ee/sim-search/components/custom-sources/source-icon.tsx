'use client'

import { useRef } from 'react'
import { Chip, toast, UploadPreviewButton } from '@sim/emcn'
import type { CustomSourceDetail } from '@/lib/api/contracts/custom-search-sources'
import { LOGO_ACCEPT_ATTRIBUTE } from '@/lib/uploads/client/logo-file'
import { DropZone } from '@/app/workspace/[workspaceId]/components/drop-zone'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import {
  useRemoveCustomSourceIcon,
  useUploadCustomSourceIcon,
} from '@/ee/sim-search/hooks/custom-sources'

interface CustomSourceIconSectionProps {
  organizationId: string
  source: Pick<CustomSourceDetail, 'sourceId' | 'iconUrl'>
}

/** The image people see for this source; saved as soon as it is chosen. */
export function CustomSourceIconSection({ organizationId, source }: CustomSourceIconSectionProps) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const upload = useUploadCustomSourceIcon(organizationId, source.sourceId)
  const remove = useRemoveCustomSourceIcon(organizationId, source.sourceId)
  const pending = upload.isPending || remove.isPending
  const onError = (error: Error) => toast.error(error.message)
  const choose = () => fileInputRef.current?.click()
  const save = (file: File | undefined) => {
    if (file && !pending) upload.mutate(file, { onError })
  }

  return (
    <SettingsSection label='Icon'>
      <div className='flex items-center gap-4'>
        <DropZone
          onDrop={(event) => {
            event.preventDefault()
            save(event.dataTransfer.files[0])
          }}
        >
          <UploadPreviewButton
            aria-label={source.iconUrl ? 'Change icon' : 'Upload icon'}
            onClick={choose}
            loading={upload.isPending}
            disabled={pending}
          >
            {source.iconUrl ? (
              <img src={source.iconUrl} alt='' className='size-full object-contain p-1.5' />
            ) : null}
          </UploadPreviewButton>
        </DropZone>
        <div className='flex gap-2'>
          <Chip onClick={choose} disabled={pending}>
            {source.iconUrl ? 'Change' : 'Upload'}
          </Chip>
          {source.iconUrl && (
            <Chip onClick={() => remove.mutate(undefined, { onError })} disabled={pending}>
              Remove
            </Chip>
          )}
        </div>
        <input
          ref={fileInputRef}
          type='file'
          accept={LOGO_ACCEPT_ATTRIBUTE}
          aria-label='Icon file'
          className='hidden'
          onChange={(event) => {
            save(event.target.files?.[0])
            event.target.value = ''
          }}
        />
      </div>
    </SettingsSection>
  )
}
