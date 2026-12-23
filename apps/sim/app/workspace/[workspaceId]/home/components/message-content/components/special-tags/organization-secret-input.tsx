'use client'

import { createContext, type ReactNode, useContext } from 'react'
import { cn, focusRingOutsetClass, Spinner } from '@sim/emcn'
import { SettingsGuardedLink } from '@/components/settings/settings-guarded-link'
import { ApiClientError } from '@/lib/api/client/errors'
import { useSession } from '@/lib/auth/client'
import { organizationRoutes } from '@/lib/navigation/paths'
import { useOptionalOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import {
  useOrganizationSecretSource,
  useSaveOrganizationSecrets,
} from '@/hooks/queries/organization-secrets'

interface OrganizationSecretInputContextValue {
  sourceKey: string
  isSaving: boolean
  save(variables: Record<string, string>): Promise<void>
}

const OrganizationSecretInputContext = createContext<OrganizationSecretInputContextValue | null>(
  null
)

export function useOrganizationSecretInput() {
  return useContext(OrganizationSecretInputContext)
}

/** Only source metadata is loaded; existing secret values never enter the chat UI. */
export function OrganizationSecretInputHost({
  organizationId,
  children,
}: {
  organizationId: string
  children: ReactNode
}) {
  const organizationContext = useOptionalOrganizationContext()
  const { data: session } = useSession()
  const matchesOrganization = organizationContext?.organization.id === organizationId
  const sourceQuery = useOrganizationSecretSource(matchesOrganization ? organizationId : '')
  const mutation = useSaveOrganizationSecrets(organizationId)
  const renderContent = (value: OrganizationSecretInputContextValue | null, status?: ReactNode) => (
    <OrganizationSecretInputContext.Provider
      key={`${organizationId}:${session?.user?.id ?? ''}`}
      value={value}
    >
      <div className='space-y-3'>
        {status}
        {children}
      </div>
    </OrganizationSecretInputContext.Provider>
  )

  if (!organizationContext || !matchesOrganization || !session?.user?.id)
    return renderContent(
      null,
      <p role='status'>Open this chat in your organization to add Generic secrets</p>
    )
  if (sourceQuery.isPending)
    return renderContent(
      null,
      <p role='status'>
        <Spinner />
        <span className='sr-only'>Loading Generic secrets…</span>
      </p>
    )
  if (sourceQuery.isError)
    return renderContent(
      null,
      <p role='status'>
        Couldn't load Generic secrets.{' '}
        <button
          type='button'
          className={cn('rounded-sm underline', focusRingOutsetClass)}
          onClick={() => void sourceQuery.refetch()}
        >
          Try again
        </button>
      </p>
    )

  const source = sourceQuery.data?.source
  if (!source)
    return renderContent(
      null,
      <p role='status'>
        {organizationContext.viewer.isAdmin ? (
          <>
            Enable Generic secrets in{' '}
            <SettingsGuardedLink
              className='underline'
              href={organizationRoutes(organizationId).settingsSection('integrations')}
            >
              organization Integrations settings
            </SettingsGuardedLink>
            , then return here to enter the keys
          </>
        ) : (
          'Ask an organization admin to enable Generic secrets in Integrations'
        )}
      </p>
    )
  if (source.mode === 'organization' && !organizationContext.viewer.isAdmin)
    return renderContent(
      null,
      <p role='status'>Ask an organization admin to add these shared Generic secrets</p>
    )

  const save = async (variables: Record<string, string>) => {
    try {
      await mutation.mutateAsync({
        sourceId: source.id,
        mode: source.mode,
        upsert: variables,
        remove: [],
      })
    } catch (error) {
      /** The server compares this source under lock; a new source key invalidates its drafts. */
      if (error instanceof ApiClientError && (error.status === 409 || error.status === 404))
        await sourceQuery.refetch()
      throw error
    } finally {
      mutation.reset()
    }
  }

  return renderContent({
    sourceKey: `${organizationId}:${session.user.id}:${source.id}:${source.mode}`,
    save,
    isSaving: mutation.isPending,
  })
}
