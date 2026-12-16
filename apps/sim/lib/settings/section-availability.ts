import type { DeploymentShape } from '@/lib/api/contracts/workspaces'

/**
 * Every organization Settings section the server gates, in the sidebar's order. Labels and icons
 * belong to the Settings navigation; the server reads only these ids and who may open each.
 */
export const ORGANIZATION_SETTINGS_SECTIONS = [
  'billing',
  'knowledge-graphs',
  'members',
  'workspaces',
  'connected-accounts',
  'usage',
  'recently-deleted',
  'requests',
  'api-keys',
  'audit-logs',
  'access-control',
  'sso',
  'security',
  'data-retention',
  'data-drains',
  'meetings',
  'integrations',
  'search-mcp',
  'search-slack',
] as const

export type OrganizationSettingsSection = (typeof ORGANIZATION_SETTINGS_SECTIONS)[number]

export function isOrganizationSettingsSection(value: string): value is OrganizationSettingsSection {
  return ORGANIZATION_SETTINGS_SECTIONS.some((section) => section === value)
}

export type OrganizationSectionAccess = 'unavailable' | 'view' | 'manage'

export interface OrganizationSettingsFeatures {
  billingEnabled: boolean
  hasEnterprisePlan: boolean
  /**
   * Whether the organization's permission-group regime is in force, which outlives the plan gate
   * through a failing payment — see `isOrganizationGovernanceActive`. Only Access Control reads
   * it, because only that section edits something that keeps applying while the gate is closed.
   */
  governanceActive: boolean
  hosted: boolean
  selfHosted: Partial<Record<OrganizationSettingsSection, boolean>>
  /**
   * A personal organization: one member, billed to its owner, never entitled to team or
   * Enterprise configuration whatever the deployment enables.
   */
  personal: boolean
}

export function getOrganizationSettingsFeatures(
  hasEnterprisePlan: boolean,
  deployment: DeploymentShape,
  /** Defaults to the plan gate, so a caller with no reason to distinguish the two keeps its behavior. */
  governanceActive: boolean = hasEnterprisePlan,
  personal = false
): OrganizationSettingsFeatures {
  const { features } = deployment
  return {
    personal,
    billingEnabled: deployment.billingEnabled,
    hasEnterprisePlan,
    governanceActive,
    hosted: deployment.hosted,
    selfHosted: {
      'connected-accounts': true,
      'access-control': features.accessControl,
      'audit-logs': features.auditLogs,
      sso: features.sso,
      security: true,
      'data-retention': features.dataRetention,
      'data-drains': features.dataDrains,
      usage: features.usageMonitoring,
      'api-keys': !deployment.billingEnabled || hasEnterprisePlan,
    },
  }
}

/** What a member of the target organization may do with `section`, by their role alone. */
export function organizationMemberSectionAccess(
  section: OrganizationSettingsSection,
  isAdmin: boolean
): OrganizationSectionAccess {
  if (section === 'search-mcp' || section === 'recently-deleted' || section === 'knowledge-graphs')
    return 'view'
  if (section === 'members' || section === 'requests') return isAdmin ? 'manage' : 'view'
  return isAdmin ? 'manage' : 'unavailable'
}

/**
 * What a personal organization offers: its owner's own plan, credits, usage limit and invoices
 * (Billing, which also shows their credit usage) and their own content. No members to invite or
 * govern, no organization usage monitoring, and no team or Enterprise configuration — the set a
 * personal account had before personal organizations.
 */
const PERSONAL_ORGANIZATION_SECTIONS: ReadonlySet<OrganizationSettingsSection> = new Set([
  'billing',
  'recently-deleted',
  'knowledge-graphs',
  'search-mcp',
])

export function organizationPlanAllowsSettingsSection(
  section: OrganizationSettingsSection,
  features: OrganizationSettingsFeatures
): boolean {
  if (features.personal) {
    if (!PERSONAL_ORGANIZATION_SECTIONS.has(section)) return false
    if (section === 'billing') return features.billingEnabled
    return true
  }
  if (
    section === 'members' ||
    section === 'workspaces' ||
    section === 'search-mcp' ||
    section === 'knowledge-graphs' ||
    section === 'recently-deleted' ||
    section === 'requests' ||
    section === 'meetings'
  )
    return true
  if (section === 'billing') return features.billingEnabled
  /* Sim Search itself is enterprise on the hosted product; self-hosted gates it by flag, not by section. */
  if (section === 'integrations' || section === 'search-slack')
    return !features.hosted || features.hasEnterprisePlan
  /**
   * Access Control follows governance rather than the plan gate: its restrictions keep applying
   * through a failing payment, so hiding the page that edits them would leave an organization
   * governed by rules it cannot see or loosen until the invoice clears.
   */
  if (section === 'access-control' && features.hosted) return features.governanceActive
  if (features.hosted) return features.hasEnterprisePlan
  return features.selfHosted[section] ?? false
}

/** Additional feature rollouts can hide an otherwise entitled section from the organization sidebar. */
export function organizationSupportsSettingsSection(
  section: OrganizationSettingsSection,
  features: OrganizationSettingsFeatures,
  availability: {
    connectedAccounts: boolean
    search: boolean
    meetings: boolean
    knowledgeGraphs?: boolean
  },
  isAdmin: boolean
): boolean {
  return (
    organizationMemberSectionAccess(section, isAdmin) !== 'unavailable' &&
    (section !== 'knowledge-graphs' || availability.knowledgeGraphs === true) &&
    (section !== 'meetings' || availability.meetings) &&
    (section !== 'connected-accounts' || availability.connectedAccounts) &&
    ((section !== 'search-mcp' && section !== 'search-slack' && section !== 'integrations') ||
      availability.search) &&
    organizationPlanAllowsSettingsSection(section, features)
  )
}
