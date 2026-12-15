'use client'

import { useSearchParams } from 'next/navigation'
import { NuqsAdapter } from 'nuqs/adapters/next/app'
import { useQueryStates } from 'nuqs'
import { SettingsLeaveGuard } from '@/app/(product)/_components/session-state/settings-leave-guard'
import type { FixtureConnect } from '@/app/(product)/_fixtures/integration-data'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import type { AppSummary } from '@/app/(product)/_lib/integrations/connect-model'
import { connectHref } from '@/app/(product)/_lib/integrations/connect-navigation'
import {
  credentialDescription,
  credentialSharing,
} from '@/app/(product)/_lib/integrations/credential-display'
import {
  credentialParams,
  serializeCredential,
} from '@/app/(product)/_lib/integrations/credential-navigation'
import { platformHref } from '@/app/(product)/_lib/navigation'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'
import { ConnectDirectory } from '@/app/(product)/o/[organizationId]/connect/_components/connect-directory/connect-directory'
import {
  ConnectHeading,
  ConnectPage as PageFrame,
} from '@/app/(product)/o/[organizationId]/connect/_components/connect-page/connect-page'
import { CredentialDetail } from '@/app/(product)/o/[organizationId]/connect/_components/credential-detail/credential-detail'
import { LiveIntegrationDetails } from '@/app/(product)/o/[organizationId]/connect/_components/live-integration-details/live-integration-details'

/** Credential kinds that hold a pasted secret, which the Credentials tab lists. */
const SECRET_CREDENTIAL_TYPES: ReadonlySet<string> = new Set([
  'service_account',
  'personal_token',
  'slack',
])

interface ConnectPageProps {
  data: FixtureConnect
  section?: string
}

/**
 * Example Connect data through the live components: the directory's Apps and Credentials, and an
 * app's page with its credentials, which open read-only. Nothing here writes, so no Connect,
 * rename, sharing or disconnect is offered.
 */
export function ConnectPage({ data, section }: ConnectPageProps) {
  return (
    <NuqsAdapter>
      {/* The live shell mounts this dialog for every page; a fixture build's shell does not. */}
      <SettingsLeaveGuard />
      <ConnectContent data={data} section={section} />
    </NuqsAdapter>
  )
}

function ConnectContent({ data, section }: ConnectPageProps) {
  const search = useSearchParams()
  const scope = useSurfaceScope()
  const [{ credential: accountId }] = useQueryStates(credentialParams)
  const href = (path: string) => connectHref(platformHref(surfaceHref(scope, path), search), search)
  const indexHref = href('/connect')
  const appHref = (id: string) => href(`/connect/${encodeURIComponent(id)}`)
  const app = data.apps.find((entry) => entry.providerId === section)

  if (app) {
    const integrationHref = appHref(app.providerId)
    return (
      <PageFrame back={{ href: accountId ? integrationHref : indexHref }}>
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
        />
      </PageFrame>
    )
  }

  // A credential several apps share opens under the first of them.
  const credentials = new Map<string, AppSummary>()
  for (const entry of data.apps)
    for (const credential of entry.credentials)
      if (SECRET_CREDENTIAL_TYPES.has(credential.type) && !credentials.has(credential.id))
        credentials.set(credential.id, {
          id: credential.id,
          providerId: entry.providerId,
          name: credential.displayName,
          description: credentialDescription(credential),
          category: 'Credentials',
          connected: true,
          scope: credentialSharing(credential),
          href: serializeCredential(appHref(entry.providerId), { credential: credential.id }),
        })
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
