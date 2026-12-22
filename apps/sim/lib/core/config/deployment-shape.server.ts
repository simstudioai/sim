import type { DeploymentShape } from '@/lib/api/contracts/workspaces'
import { resolveDeploymentShape } from '@/lib/core/config/deployment-shape'
import { isInstanceOrganizationMode } from '@/lib/organizations/instance-org'
import { resolveModelDefaults } from '@/providers/deployment-default-model'

/**
 * The deployment shape the server hands the browser: {@link resolveDeploymentShape} plus the
 * fields resolved against the model catalog and the instance organization. Those cannot live in
 * `resolveDeploymentShape` itself, which browser modules import, without pulling the whole catalog
 * and the database into every page's bundle. Every surface that projects or seeds a shape for the browser builds it here.
 */
export function resolveServerDeploymentShape(): DeploymentShape {
  return {
    ...resolveDeploymentShape(),
    modelDefaults: resolveModelDefaults(),
    /** The configured mode, not whether the organization exists yet: signing up creates it. */
    instanceOrganization: isInstanceOrganizationMode(),
  }
}
