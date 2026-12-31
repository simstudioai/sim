'use client'

import { useState } from 'react'
import {
  Chip,
  ChipLink,
  cn,
  scrollFadeAttributes,
  scrollFadeClass,
  useScrollEdges,
} from '@sim/emcn'
import { isApiClientError } from '@/lib/api/client/errors'
import ExtensionLoading from '@/app/extension/loading'
import { ExtensionSessionExpired } from '@/app/extension/providers'
import { useWorkspacesQuery } from '@/hooks/queries/workspace'

interface ExtensionWorkspacesProps {
  openInApp?: boolean
}

export function ExtensionWorkspaces({ openInApp }: ExtensionWorkspacesProps) {
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null)
  const scrollEdges = useScrollEdges(scrollElement)
  const { data: workspaces, isPending, error, refetch } = useWorkspacesQuery()
  if (isApiClientError(error) && error.status === 401) return <ExtensionSessionExpired />
  if (isPending) return <ExtensionLoading />
  const transientError =
    !isApiClientError(error) || error.status === 408 || error.status === 429 || error.status >= 500
  return (
    <main
      ref={setScrollElement}
      {...scrollFadeAttributes(scrollEdges)}
      className={cn(
        'h-dvh overflow-y-auto bg-[var(--bg)] p-4 text-small text-[var(--text-body)]',
        scrollFadeClass
      )}
    >
      <div className='flex flex-col gap-4'>
        <h1 className='text-lg'>Choose a workspace</h1>
        {error && (!workspaces || !transientError) ? (
          <Chip onClick={() => void refetch()}>Retry loading workspaces</Chip>
        ) : workspaces?.length ? (
          <nav className='flex flex-col gap-2' aria-label='Workspaces'>
            {workspaces.map((workspace) => (
              <ChipLink
                key={workspace.id}
                href={
                  openInApp
                    ? `/workspace/${encodeURIComponent(workspace.id)}/home`
                    : `/extension/${encodeURIComponent(workspace.id)}`
                }
                target={openInApp ? '_blank' : undefined}
                rel={openInApp ? 'noopener noreferrer' : undefined}
                variant='border'
              >
                {workspace.name}
              </ChipLink>
            ))}
          </nav>
        ) : (
          <ChipLink href='/home' target='_blank' rel='noopener noreferrer'>
            Open Sim to create a workspace
          </ChipLink>
        )}
      </div>
    </main>
  )
}
