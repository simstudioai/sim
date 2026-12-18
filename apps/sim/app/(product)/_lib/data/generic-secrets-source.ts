import 'server-only'
import { createLoader, parseAsString } from 'nuqs/server'
import { getSecretSourceContract } from '@/lib/api/contracts/organization-secrets'
import { readOrganizationSecretSource } from '@/lib/organization-secrets/application/use-cases'
import { type SurfaceScope, surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { asRouteResponse, requireSessionViewer } from '@/app/(product)/_lib/data/server-read'
import {
  connectParams,
  serializeConnect,
  withConnectWorkspace,
} from '@/app/(product)/_lib/integrations/connect-navigation'
import { GENERIC_SECRETS_SEGMENT } from '@/app/(product)/_lib/shared/integrations'

const loadConnectView = createLoader({ ...connectParams, workspace: parseAsString })

/** How the organization keeps its Generic Secrets, or `null` when it has no such source. */
export async function readGenericSecretSourceMode(organizationId: string) {
  const { principal } = await requireSessionViewer()
  const { source } = await asRouteResponse(
    getSecretSourceContract,
    await readOrganizationSecretSource.execute({ principal, input: { organizationId } })
  )
  return source?.mode ?? null
}

/**
 * The Generic Secrets page a member's own secrets editor opens from and leads back to, keeping the
 * Connect view and workspace that page kept.
 */
export function genericSecretsHref(
  scope: SurfaceScope,
  searchParams: Record<string, string | string[] | undefined>
) {
  const { workspace, ...view } = loadConnectView(searchParams)
  const page = surfaceHref(scope, `/connect/${GENERIC_SECRETS_SEGMENT}`)
  return withConnectWorkspace(serializeConnect(page, { ...view, resource: null }), workspace)
}
