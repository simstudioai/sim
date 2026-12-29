import { Suspense } from 'react'
import { getSession } from '@/lib/auth'
import { getNewTabOrigins } from '@/lib/core/security/extension'
import { resolveRolledOutOrganizationId } from '@/lib/navigation/resolve-app-entry'
import { getOrganizationSurfaceContext } from '@/lib/organizations/surface'
import ExtensionLoading from '@/app/extension/loading'
import { ExtensionOrganization } from '@/app/extension/o/[organizationId]/organization'
import { ExtensionShell } from '@/app/extension/shell'
import { ExtensionWorkspaces } from '@/app/extension/workspaces'
import { canUseOrganizationChats } from '@/app/o/[organizationId]/home/home-redirect'

export const metadata = { title: 'Sim Home', robots: { index: false, follow: false } }

export default function NewTabPage() {
  return (
    <ExtensionShell origins={getNewTabOrigins()}>
      <Suspense fallback={<ExtensionLoading />}>
        <Home />
      </Suspense>
    </ExtensionShell>
  )
}

async function Home() {
  const session = await getSession()
  if (!session?.user) return null
  const organizationId = await resolveRolledOutOrganizationId(session)
  const context = organizationId
    ? await getOrganizationSurfaceContext(organizationId, session.user.id)
    : null
  if (context && canUseOrganizationChats(context)) {
    return (
      <ExtensionOrganization
        key={organizationId}
        context={context}
        newTab={{ userName: session.user.name }}
      />
    )
  }
  return <ExtensionWorkspaces openInApp />
}
