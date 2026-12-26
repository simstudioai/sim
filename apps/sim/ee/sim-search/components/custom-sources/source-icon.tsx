'use client'

import { type ComponentPropsWithRef, useRef } from 'react'
import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  toast,
} from '@sim/emcn'
import { Loader, Pencil } from '@sim/emcn/icons'
import type { CustomSourceDetail } from '@/lib/api/contracts/custom-search-sources'
import { getCustomSourceIcon } from '@/lib/credential-groups/custom-source-icon'
import { CUSTOM_MCP_CONNECTOR_ID } from '@/lib/credential-groups/managed-mcp-connectors'
import { LOGO_ACCEPT_ATTRIBUTE } from '@/lib/uploads/client/logo-file'
import { IntegrationTile } from '@/app/workspace/[workspaceId]/integrations/components/integrations-showcase'
import {
  useRemoveCustomSourceIcon,
  useUploadCustomSourceIcon,
} from '@/ee/sim-search/hooks/custom-sources'

interface EditableTileProps extends ComponentPropsWithRef<'button'> {
  iconUrl: string | null
  pending: boolean
}

/** The source's tile with a pencil on its corner, so it reads as something to change. */
function EditableTile({ iconUrl, pending, className, ...props }: EditableTileProps) {
  return (
    <button
      {...props}
      type='button'
      aria-label={iconUrl ? 'Change icon' : 'Upload icon'}
      aria-busy={pending || undefined}
      disabled={pending}
      className={cn('group relative shrink-0 rounded-xl', className)}
    >
      <IntegrationTile blockType={CUSTOM_MCP_CONNECTOR_ID} icon={getCustomSourceIcon(iconUrl)} />
      <span className='absolute -right-1.5 -bottom-1.5 flex size-[18px] items-center justify-center rounded-full border border-[var(--border-1)] bg-[var(--bg)] text-[var(--text-body)] transition-colors group-hover:bg-[var(--surface-5)] group-hover:text-[var(--text-primary)]'>
        {pending ? <Loader className='size-[10px]' animate /> : <Pencil className='size-[10px]' />}
      </span>
    </button>
  )
}

interface CustomSourceIconProps {
  organizationId: string
  source: Pick<CustomSourceDetail, 'sourceId' | 'iconUrl'>
}

/** The image people see for this source, changed in place and saved as soon as it is chosen. */
export function CustomSourceIcon({ organizationId, source }: CustomSourceIconProps) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const upload = useUploadCustomSourceIcon(organizationId, source.sourceId)
  const remove = useRemoveCustomSourceIcon(organizationId, source.sourceId)
  const tile = { iconUrl: source.iconUrl, pending: upload.isPending || remove.isPending }
  const onError = (error: Error) => toast.error(error.message)
  const choose = () => fileInputRef.current?.click()

  return (
    <>
      {source.iconUrl ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <EditableTile {...tile} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align='start'>
            <DropdownMenuItem onSelect={choose}>Change icon</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => remove.mutate(undefined, { onError })}>
              Remove icon
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <EditableTile {...tile} onClick={choose} />
      )}
      <input
        ref={fileInputRef}
        type='file'
        accept={LOGO_ACCEPT_ATTRIBUTE}
        aria-label='Icon file'
        className='hidden'
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) upload.mutate(file, { onError })
          event.target.value = ''
        }}
      />
    </>
  )
}
