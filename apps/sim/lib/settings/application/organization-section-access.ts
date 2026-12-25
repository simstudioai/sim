import {
  getOrganizationSettingsFeatures,
  isOrganizationSettingsSectionAvailable,
  type OrganizationSettingsSection,
} from '@/components/settings/navigation'
import {
  isOrganizationFeatureEntitled,
  isOrganizationOnEnterprisePlan,
} from '@/lib/billing/core/subscription'
import { getDeploymentShape } from '@/lib/core/config/deployment-shape'
import { isScopedCredentialGroupsAvailable } from '@/lib/credential-groups/scoped-availability'
import { isKnowledgeMemberAccessAvailable } from '@/lib/knowledge/access/availability'
import { isMeetingsEnabled } from '@/lib/meetings/feature-flag'
import { isMemorySpacesEnabled } from '@/lib/mothership/feature-flags'
import { canOpenOrganizationSettingsSection } from '@/lib/organizations/settings-access'
import { isOrganizationPermissionRegimeActive } from '@/lib/permission-groups/resolve.server'

interface AuthorizeOrganizationSettingsSectionInput {
  organizationId: string
  userId: string
  section: OrganizationSettingsSection
}

/** Reuses the target-organization gate before reading its plan entitlement. */
export async function authorizeOrganizationSettingsSection({
  organizationId,
  userId,
  section,
}: AuthorizeOrganizationSettingsSectionInput): Promise<boolean> {
  if (!(await canOpenOrganizationSettingsSection(organizationId, userId, section))) return false

  if (section === 'knowledge-graphs') return isMemorySpacesEnabled(userId)

  if (section === 'meetings') return isMeetingsEnabled(organizationId)

  if (section === 'connected-accounts') {
    return isScopedCredentialGroupsAvailable({ kind: 'organization', organizationId })
  }
  if (
    section === 'search-mcp' ||
    section === 'search-slack' ||
    section === 'integrations' ||
    section === 'glean-import'
  )
    return isKnowledgeMemberAccessAvailable({ organizationId })

  /** The same entitlement creating a key and every request with one check. */
  if (section === 'api-keys') return isOrganizationFeatureEntitled(organizationId, true)

  const deployment = getDeploymentShape()
  const needsEnterprisePlan =
    deployment.hosted &&
    section !== 'identity' &&
    section !== 'members' &&
    section !== 'workspaces' &&
    section !== 'billing' &&
    section !== 'requests'
  /** Access Control and its grants follow the permission regime rather than the plan gate. */
  const readsRegime = needsEnterprisePlan && (section === 'access-control' || section === 'grants')
  const [hasEnterprisePlan, governanceActive] = await Promise.all([
    needsEnterprisePlan && !readsRegime
      ? isOrganizationOnEnterprisePlan(organizationId)
      : Promise.resolve(false),
    readsRegime ? isOrganizationPermissionRegimeActive(organizationId) : Promise.resolve(false),
  ])

  return isOrganizationSettingsSectionAvailable(
    section,
    getOrganizationSettingsFeatures(hasEnterprisePlan, deployment, governanceActive)
  )
}
