import { notFound, redirect } from 'next/navigation'
import { canReadMemberIntegrations } from '@/lib/credential-groups/member-integrations-access'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { readOrganizationSurface } from '@/app/(product)/_lib/data/surface'
import { ConnectPage } from '@/app/(product)/o/[organizationId]/connect/_components/connect-page/connect-page'
import { ToolPermissionsPanel } from '@/app/(product)/o/[organizationId]/connect/_components/tool-permissions/tool-permissions-panel'

interface LiveAccountToolsRouteProps {
  credentialId: string
  /** The workspace a legacy connected-credential link named, for an organization without member accounts. */
  workspace?: string
}

/** One connected account's tool permissions, as its own page under Integrations. */
export async function LiveAccountToolsRoute({
  credentialId,
  workspace,
}: LiveAccountToolsRouteProps) {
  const surface = await readOrganizationSurface()
  // The layout already rendered this outcome's login, denial or error state.
  if (surface.status !== 'ok') return null
  const { organization } = surface
  // Member-scoped accounts are Enterprise's. Elsewhere a legacy connected-credential link lands on
  // the credential in its app's page, and anything else has no page.
  if (!canReadMemberIntegrations(organization)) {
    if (!workspace) notFound()
    redirect(
      `${surfaceHref(organization, '/connect')}?${new URLSearchParams({ workspace, account: credentialId })}`
    )
  }
  return (
    <ConnectPage back={{ href: surfaceHref(organization, '/connect') }}>
      <ToolPermissionsPanel
        organizationId={organization.organization.id}
        credentialId={credentialId}
        showHeading
      />
    </ConnectPage>
  )
}
