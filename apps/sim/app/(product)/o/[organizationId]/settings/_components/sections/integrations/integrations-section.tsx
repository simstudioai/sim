import { notFound, redirect } from 'next/navigation'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import type { SettingsSectionProps } from '@/app/(product)/o/[organizationId]/settings/_components/section-registry'

/**
 * Sources, a provider's connections, one connection and the organization's Generic Secrets. Each
 * view loads on demand and reads through the API, which a fixture build answers with example data.
 */
export default async function IntegrationsSection({
  organization,
  subpath,
  query,
  fixture,
}: SettingsSectionProps) {
  if (!organization.viewer.isAdmin) notFound()
  const sourcesHref = surfaceHref(organization, '/settings/integrations')
  const [kind, id] = subpath
  if (kind === 'secrets') {
    // Live data only: this reader imports the database, which a fixture build runs without.
    if (!fixture) {
      const { readGenericSecretSourceMode } = await import(
        '@/app/(product)/_lib/data/generic-secrets-source'
      )
      if ((await readGenericSecretSourceMode(organization.organization.id)) !== 'organization')
        redirect(sourcesHref)
    }
    const { SecretsEditor } = await import(
      '@/app/(product)/_components/secrets-editor/secrets-editor'
    )
    return (
      <SecretsEditor
        scope={{ kind: 'organization', organizationId: organization.organization.id }}
      />
    )
  }
  if (kind === 'providers') {
    const { resolveProviderRoute } = await import(
      '@/app/(product)/_lib/data/search-sources/provider-route'
    )
    const route = resolveProviderRoute(id, query)
    if (route.kind === 'not-found') notFound()
    if (route.kind === 'sources') redirect(sourcesHref)
    if (route.kind === 'people')
      redirect(`${surfaceHref(organization, '/settings/connected-accounts')}?tab=people`)
    const { ProviderDetail } = await import(
      '@/app/(product)/o/[organizationId]/settings/_components/sections/integrations/provider-detail'
    )
    return <ProviderDetail connectorType={id} />
  }
  if (kind === 'sources') {
    const { SourceDetail } = await import(
      '@/app/(product)/o/[organizationId]/settings/_components/sections/integrations/source-detail'
    )
    return <SourceDetail connectorId={id} />
  }
  const { LiveSources } = await import(
    '@/app/(product)/o/[organizationId]/settings/_components/sections/integrations/live-sources'
  )
  return <LiveSources />
}
