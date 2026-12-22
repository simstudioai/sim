'use client'

import { createContext, type ReactNode, useContext } from 'react'
import { Chip } from '@sim/emcn'
import { SettingsGuardedLink } from '@/components/settings/settings-guarded-link'
import { InlineNotice } from '@/components/ui/inline-notice'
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
      <div className='flex min-w-0 flex-col gap-2'>
        {status}
        {children}
      </div>
    </OrganizationSecretInputContext.Provider>
  )

  if (!organizationContext || !matchesOrganization || !session?.user?.id)
    return renderContent(
      null,
      <InlineNotice
        announce='status'
        message='Open this chat in your organization to add Generic Secrets.'
      />
    )
  if (sourceQuery.isPending)
    return renderContent(null, <InlineNotice announce='status' message='Loading Generic Secrets' />)
  if (sourceQuery.isError)
    return renderContent(
      null,
      <InlineNotice
        announce='status'
        intent='danger'
        message='Failed to load Generic Secrets.'
        action={
          <Chip type='button' size='sm' onClick={() => void sourceQuery.refetch()}>
            Retry
          </Chip>
        }
      />
    )

  const source = sourceQuery.data?.source
  if (!source)
    return renderContent(
      null,
      <InlineNotice
        announce='status'
        message={
          organizationContext.viewer.isAdmin ? (
            <>
              Enable Generic Secrets in{' '}
              <SettingsGuardedLink
                className='underline'
                href={organizationRoutes(organizationId).settingsSection('integrations')}
              >
                organization Integrations settings
              </SettingsGuardedLink>
              , then return here to enter the keys.
            </>
          ) : (
            'Ask an organization admin to enable Generic Secrets in Integrations.'
          )
        }
      />
    )
  if (source.mode === 'organization' && !organizationContext.viewer.isAdmin)
    return renderContent(
      null,
      <InlineNotice
        announce='status'
        message='Ask an organization admin to add these shared Generic Secrets.'
      />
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
