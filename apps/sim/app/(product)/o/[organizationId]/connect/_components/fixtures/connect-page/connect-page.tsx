'use client'

import { useSearchParams } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { NuqsAdapter } from 'nuqs/adapters/next/app'
import { SettingsLeaveGuard } from '@/app/(product)/_components/session-state/settings-leave-guard'
import type { FixtureConnect } from '@/app/(product)/_fixtures/types'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import type { IntegrationCatalogEntry } from '@/app/(product)/_lib/integrations/catalog-model'
import type { AppSummary } from '@/app/(product)/_lib/integrations/connect-model'
import { connectHref } from '@/app/(product)/_lib/integrations/connect-navigation'
import {
  credentialParams,
  serializeCredential,
} from '@/app/(product)/_lib/integrations/credential-navigation'
import { pastedSecretSummary } from '@/app/(product)/_lib/integrations/workspace-catalog'
import { platformHref } from '@/app/(product)/_lib/navigation'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'
import { ConnectDirectory } from '@/app/(product)/o/[organizationId]/connect/_components/connect-directory/connect-directory'
import {
  ConnectHeading,
  ConnectPage as PageFrame,
} from '@/app/(product)/o/[organizationId]/connect/_components/connect-page/connect-page'
import { CredentialDetail } from '@/app/(product)/o/[organizationId]/connect/_components/credential-detail/credential-detail'
import { IntegrationTemplates } from '@/app/(product)/o/[organizationId]/connect/_components/integration-templates/integration-templates'
import { LiveIntegrationDetails } from '@/app/(product)/o/[organizationId]/connect/_components/live-integration-details/live-integration-details'

interface ConnectPageProps {
  data: FixtureConnect
  section?: string
  /** The app's agent templates, which only draft on Home, so they are offered here too. */
  templates?: IntegrationCatalogEntry['templates']
}

/**
 * Example Connect data through the live components: the directory's Apps and Credentials, and an
 * app's page with its credentials, which open read-only, and its agent templates. Nothing here
 * writes, so no Connect, rename, sharing or disconnect is offered.
 */
export function ConnectPage({ data, section, templates }: ConnectPageProps) {
  return (
    <NuqsAdapter>
      {/* The live shell mounts this dialog for every page; a fixture build's shell does not. */}
      <SettingsLeaveGuard />
      <ConnectContent data={data} section={section} templates={templates} />
    </NuqsAdapter>
  )
}

function ConnectContent({ data, section, templates }: ConnectPageProps) {
  const search = useSearchParams()
  const scope = useSurfaceScope()
  const [{ credential: accountId, credentialFrom }] = useQueryStates(credentialParams)
  const href = (path: string) => connectHref(platformHref(surfaceHref(scope, path), search), search)
  const indexHref = href('/connect')
  const appHref = (id: string) => href(`/connect/${encodeURIComponent(id)}`)
  const app = data.apps.find((entry) => entry.providerId === section)

  if (app) {
    const integrationHref = appHref(app.providerId)
    return (
      <PageFrame
        back={{ href: accountId && credentialFrom !== 'credentials' ? integrationHref : indexHref }}
      >
        <LiveIntegrationDetails
          app={app}
          credentials={app.credentials}
          accountId={accountId || null}
          integrationHref={integrationHref}
          credentialHref={(credential) =>
            serializeCredential(integrationHref, { credential: credential.id })
          }
          methods={[]}
          pending={false}
          renderCredential={(credential) => (
            <CredentialDetail
              credential={credential}
              integrationName={app.name}
              providerId={credential.providerId}
              viewer={data.viewer}
            />
          )}
          capabilities={
            templates && <IntegrationTemplates providerId={app.providerId} templates={templates} />
          }
        />
      </PageFrame>
    )
  }

  // The live directory's listing rule; a credential several apps share opens under the first.
  const credentials = new Map<string, AppSummary>()
  for (const entry of data.apps)
    for (const credential of entry.credentials) {
      if (credentials.has(credential.id)) continue
      const summary = pastedSecretSummary(
        credential,
        { id: entry.providerId, name: entry.name, category: entry.category },
        serializeCredential(appHref(entry.providerId), {
          credential: credential.id,
          credentialFrom: 'credentials',
        })
      )
      if (summary) credentials.set(credential.id, summary)
    }
  return (
    <PageFrame>
      <ConnectDirectory
        heading={<ConnectHeading />}
        apps={data.apps.map((entry) => ({
          id: entry.providerId,
          name: entry.name,
          description: entry.description,
          category: entry.category,
          href: appHref(entry.providerId),
          connected: entry.credentials.length > 0,
          credentialCount: entry.credentials.length,
          searchable: entry.credentials
            .map((credential) => `${credential.displayName} ${credential.accountLabel ?? ''}`)
            .join(' '),
        }))}
        credentials={[...credentials.values()]}
      />
    </PageFrame>
  )
}
