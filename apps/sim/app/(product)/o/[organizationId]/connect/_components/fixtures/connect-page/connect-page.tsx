'use client'

import { useSearchParams } from 'next/navigation'
import { NuqsAdapter } from 'nuqs/adapters/next/app'
import { useConnectResources } from '@/app/(product)/_components/session/connect-changes'
import { useOrganizationIntegrations } from '@/app/(product)/_components/session/integration-changes'
import { SettingsLeaveGuard } from '@/app/(product)/_components/session-state/settings-leave-guard'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import type { IntegrationCatalogEntry } from '@/app/(product)/_lib/integrations/catalog-model'
import type { AppSummary, ConnectData } from '@/app/(product)/_lib/integrations/connect-model'
import {
  credentialDescription,
  credentialSharing,
} from '@/app/(product)/_lib/integrations/credential-display'
import {
  clearCredentialView,
  serializeCredential,
} from '@/app/(product)/_lib/integrations/credential-navigation'
import {
  type IntegrationsData,
  memberIntegrationHref,
} from '@/app/(product)/_lib/integrations/fixture-model'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'
import { ConnectDirectory } from '@/app/(product)/o/[organizationId]/connect/_components/connect-directory/connect-directory'
import {
  ConnectHeading,
  ConnectPage as PageFrame,
} from '@/app/(product)/o/[organizationId]/connect/_components/connect-page/connect-page'
import { IntegrationDetails } from '@/app/(product)/o/[organizationId]/connect/_components/fixtures/integration-details/integration-details'
import { MemberSecrets } from '@/app/(product)/o/[organizationId]/connect/_components/fixtures/member-secrets/member-secrets'
import { ProviderHeading } from '@/app/(product)/o/[organizationId]/connect/_components/provider-heading/provider-heading'

interface ConnectPageProps {
  data: IntegrationsData | null
  center: ConnectData | null
  section?: string
  catalog?: IntegrationCatalogEntry | null
}

export function ConnectPage({ data, center, section, catalog }: ConnectPageProps) {
  return (
    <NuqsAdapter>
      {/* The live shell mounts this dialog for every page; a fixture build's shell does not. */}
      <SettingsLeaveGuard />
      <IntegrationsContent data={data} center={center} section={section} catalog={catalog} />
    </NuqsAdapter>
  )
}

function IntegrationsContent({ data, center, section, catalog }: ConnectPageProps) {
  const search = useSearchParams()
  const scope = useSurfaceScope()
  const { integrations, save } = useOrganizationIntegrations(data)
  const library = useConnectResources(center)
  const item = integrations.find((entry) => entry.providerId === section)
  const secrets = section === 'secrets' ? data?.genericSecrets : null
  const manualCredentials = library.resources.filter((resource) => resource.kind === 'credential')
  const credentialLinks: AppSummary[] = [
    ...new Map(
      integrations.flatMap((integration) =>
        integration.credentials
          .filter(
            (credential) =>
              credential.type === 'service_account' ||
              credential.type === 'personal_token' ||
              credential.type === 'slack'
          )
          .map((credential) => [credential.id, credential] as const)
      )
    ).values(),
  ].map((credential) => ({
    id: credential.id,
    providerId: credential.appId,
    name: credential.displayName,
    description: credentialDescription(credential),
    category: 'Credentials',
    connected: true,
    scope: credentialSharing(credential),
    href: serializeCredential(
      memberIntegrationHref(
        surfaceHref(scope, `/connect/${encodeURIComponent(credential.appId)}`),
        search
      ),
      { credential: credential.id, credentialFrom: 'credentials' }
    ),
  }))
  return (
    <PageFrame
      back={
        (item && !center) || secrets
          ? {
              href: memberIntegrationHref(surfaceHref(scope, '/connect'), search),
            }
          : undefined
      }
    >
      {item || secrets ? (
        <>
          {item && center && (
            <IntegrationDetails
              key={item.providerId}
              integration={item}
              backHrefs={{
                integrations: memberIntegrationHref(surfaceHref(scope, '/connect'), search),
                credentials: serializeCredential(
                  memberIntegrationHref(surfaceHref(scope, '/connect'), search),
                  {
                    ...clearCredentialView,
                    credential: null,
                  }
                ),
                app: serializeCredential(
                  memberIntegrationHref(
                    surfaceHref(scope, `/connect/${encodeURIComponent(item.providerId)}`),
                    search
                  ),
                  { ...clearCredentialView, credential: null }
                ),
              }}
              onChange={save}
              knownCredentials={integrations.flatMap((entry) => entry.credentials)}
              organization={center.organization}
              viewer={center.viewer}
              eligiblePeople={center.people}
              workspaces={center.workspaces}
              catalog={catalog}
              library={{
                data: { ...center, resources: library.resources },
                save: library.save,
                remove: library.remove,
                leave: library.leave,
              }}
            />
          )}
          {secrets && (
            <>
              <ProviderHeading name={secrets.name} description={secrets.description} />
              <MemberSecrets source={secrets} />
            </>
          )}
        </>
      ) : (
        <ConnectDirectory
          heading={<ConnectHeading />}
          apps={integrations.map((integration) => ({
            id: integration.providerId,
            name: integration.name,
            description: integration.description,
            category: integration.category ?? 'Other',
            href: memberIntegrationHref(
              surfaceHref(scope, `/connect/${integration.providerId}`),
              search
            ),
            connected:
              integration.credentials.length > 0 ||
              manualCredentials.some((credential) => credential.appId === integration.providerId),
            credentialCount:
              integration.credentials.length +
              manualCredentials.filter((credential) => credential.appId === integration.providerId)
                .length,
            searchable: integration.credentials
              .map((credential) => `${credential.displayName} ${credential.accountLabel ?? ''}`)
              .join(' '),
            people: center?.appPeople[integration.providerId],
            peopleTotal: center?.appUsageTotal[integration.providerId],
          }))}
          library={
            center
              ? {
                  data: { ...center, resources: library.resources },
                  save: library.save,
                  remove: library.remove,
                  leave: library.leave,
                }
              : undefined
          }
          credentials={[
            ...credentialLinks,
            ...(data?.genericSecrets
              ? [
                  {
                    id: 'secrets',
                    name: data.genericSecrets.name,
                    description: data.genericSecrets.description,
                    category: 'Credentials',
                    scope:
                      data.genericSecrets.mode === 'organization'
                        ? ('shared' as const)
                        : ('personal' as const),
                    connected: true,
                    href: memberIntegrationHref(surfaceHref(scope, '/connect/secrets'), search),
                  },
                ]
              : []),
          ]}
        />
      )}
    </PageFrame>
  )
}
