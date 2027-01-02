import type { SortDirection } from '@/lib/url-state'

export const RESOURCE_LIST_MODULES = ['files', 'tables', 'knowledge'] as const

export type ResourceListModule = (typeof RESOURCE_LIST_MODULES)[number]

export interface ResourceListPreference {
  sort: {
    column: string
    direction: SortDirection
  }
  filters: Record<string, string[]>
}

export type ResourceListPreferencesByWorkspace = Record<
  string,
  Partial<Record<ResourceListModule, ResourceListPreference>>
>

export interface ResourceListPreferenceConfig {
  module: ResourceListModule
  sortColumns: readonly string[]
  filterKeys: readonly string[]
  /**
   * The values a filter accepts, for filters whose URL parser admits only a closed set. A
   * remembered value outside it is dropped on restore, as the URL parser would drop it — kept,
   * it could never match the URL state it was applied to.
   */
  filterValues?: Readonly<Record<string, readonly string[]>>
  /**
   * Filters whose URL param holds one value. A remembered list of several (saved from an older
   * multi-value URL) meant every bucket, so it restores as no filter rather than a value the URL
   * could never hold.
   */
  singleValueFilterKeys?: readonly string[]
  preferenceUrlKeys?: Readonly<Record<string, string>>
  defaultPreference: ResourceListPreference
}

export interface ResourceListPreferencesState {
  preferences: ResourceListPreferencesByWorkspace
  _hasHydrated: boolean
  setPreference: (
    workspaceId: string,
    module: ResourceListModule,
    preference: ResourceListPreference
  ) => void
  removePreference: (workspaceId: string, module: ResourceListModule) => void
  reset: () => void
  setHasHydrated: (hasHydrated: boolean) => void
}
