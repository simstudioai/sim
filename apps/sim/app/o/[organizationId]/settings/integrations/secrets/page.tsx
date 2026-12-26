import type { Metadata } from 'next'
import { OrganizationSecretsPage } from '@/components/secrets/organization-secrets-page'
import OrganizationSecretsLoading from '@/app/o/[organizationId]/settings/integrations/secrets/loading'

export const metadata: Metadata = { title: 'Generic secrets' }

interface OrganizationSecretsPageProps {
  params: Promise<{ organizationId: string }>
}

export default async function Page({ params }: OrganizationSecretsPageProps) {
  const { organizationId } = await params
  return (
    <OrganizationSecretsPage
      organizationId={organizationId}
      mode='organization'
      fallback={<OrganizationSecretsLoading />}
    />
  )
}
