import type { PermissionGroupCapability } from '@/lib/permission-groups/capabilities'
import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'
import { createScopeStorage } from '@/lib/permission-groups/request-scope.server'

/** The group that would govern a person at a place if they were not exempt from it. */
interface LiftedPermissionGroup {
  id: string
  name: string
  organizationId: string
  /** `null` for an act outside any workspace, which the organization's default group governs. */
  workspaceId: string | null
  /** The exempt person. */
  userId: string
  /** What the group would allow them, their own access grants included. */
  config: PermissionGroupConfig | null
}

/** A person's config at a place, and the group their exemption lifted there, if any. */
export interface PermissionAccess {
  config: PermissionGroupConfig | null
  lifted: LiftedPermissionGroup | null
}

/**
 * What a group withholds: a capability, the Search API (which a group gives rather than takes away),
 * or one named model, model vendor, integration or tool.
 */
export type ExemptRestriction =
  | PermissionGroupCapability
  | 'search_api'
  | `${'model' | 'model_vendor' | 'integration' | 'tool'}:${string}`

/** Something an exempt person was let through to, which the group withholds from everyone else. */
export interface ExemptionUse {
  group: LiftedPermissionGroup
  restriction: ExemptRestriction
}

interface ExemptionScope {
  attempt?: string
  tell: (use: ExemptionUse) => void
}

const scopes = createScopeStorage<ExemptionScope | null>()

/**
 * Runs an attempt, telling `listener` of each restriction an exemption lets it past. A restriction
 * checked several times in one attempt, as when a write rechecks under its lock, is told once,
 * also when a part of the attempt opens its own listener under the same `attempt` name. Inside
 * {@link withoutExemptionListener} nothing is told.
 */
export function withExemptionListener<T>(
  listener: (use: ExemptionUse) => void,
  run: () => T,
  attempt?: string
): T {
  const current = scopes.getStore()
  if (current === null) return run()
  if (current && attempt !== undefined && current.attempt === attempt) return run()
  const told = new Set<string>()
  const tell = (use: ExemptionUse) => {
    const key = JSON.stringify([use.group.id, use.group.workspaceId, use.restriction])
    if (told.has(key)) return
    told.add(key)
    listener(use)
  }
  return scopes.run({ attempt, tell }, run)
}

/**
 * Runs a check that only asks whether something is allowed, or that repeats one whose uses were
 * already told, so nothing in it counts as a use.
 */
export function withoutExemptionListener<T>(run: () => T): T {
  return scopes.run(null, run)
}

/** Tells the attempt in progress of `use`. Outside one, as when a page asks what to show, does nothing. */
export function noteExemptionUse(use: ExemptionUse): void {
  scopes.getStore()?.tell(use)
}

/** Notes the use of Search API by someone whose group does not give it. */
export function noteSearchApiExemption(group: LiftedPermissionGroup | null): void {
  if (group?.config && !group.config.allowSearchApi)
    noteExemptionUse({ group, restriction: 'search_api' })
}

/**
 * Whether a gate must refuse what `denies` finds withheld. When only the person's exemption lets
 * it through, that use is noted, so a check that merely decides what to show reads `config` alone.
 */
export function isRefused(
  { config, lifted }: PermissionAccess,
  restriction: ExemptRestriction,
  denies: (config: PermissionGroupConfig) => boolean
): boolean {
  if (config && denies(config)) return true
  if (lifted?.config && denies(lifted.config)) noteExemptionUse({ group: lifted, restriction })
  return false
}
