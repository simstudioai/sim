'use client'

import { useState } from 'react'
import { ChipLink, cn, scrollFadeAttributes, scrollFadeClass, useScrollEdges } from '@sim/emcn'
import { ResourceLoadError } from '@/components/resource-states'
import { isApiClientError, isBlockingQueryError } from '@/lib/api/client/errors'
import ExtensionLoading from '@/app/extension/loading'
import { ExtensionSessionExpired } from '@/app/extension/providers'
import { useWorkspacesQuery } from '@/hooks/queries/workspace'

interface ExtensionWorkspacesProps {
  openInApp?: boolean
}

export function ExtensionWorkspaces({ openInApp }: ExtensionWorkspacesProps) {
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null)
  const scrollEdges = useScrollEdges(scrollElement)
  const workspacesQuery = useWorkspacesQuery()
  const { isPending, isFetching, error, refetch } = workspacesQuery
  if (isApiClientError(error) && error.status === 401) return <ExtensionSessionExpired />
  if (isPending) return <ExtensionLoading />
  const workspaces = isBlockingQueryError(workspacesQuery) ? undefined : workspacesQuery.data
  return (
    <main
      ref={setScrollElement}
      {...scrollFadeAttributes(scrollEdges)}
      className={cn(
        'h-dvh overflow-y-auto bg-[var(--bg)] p-4 text-sm text-[var(--text-primary)]',
        scrollFadeClass
      )}
    >
      <div className='flex flex-col gap-4'>
        <h1 className='text-lg font-medium'>Choose a workspace</h1>
        {!workspaces ? null : workspaces.length ? (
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
                variant='border-shadow'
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
        {error && (
          <ResourceLoadError
            message="Couldn't load your workspaces"
            onRetry={() => void refetch()}
            isRetrying={isFetching}
          />
        )}
      </div>
    </main>
  )
}
