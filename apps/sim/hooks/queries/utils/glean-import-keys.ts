import type {
  GleanImportAdoptionMember,
  GleanImportItemsQuery,
} from '@/lib/api/contracts/glean-import'
import type { GleanImportSection } from '@/lib/glean/import/ledger'

type ItemFilter = NonNullable<GleanImportItemsQuery['filter']>

export const gleanImportKeys = {
  all: ['glean-import'] as const,
  organization: (organizationId: string) => [...gleanImportKeys.all, organizationId] as const,
  detail: (organizationId: string) =>
    [...gleanImportKeys.organization(organizationId), 'detail'] as const,
  reports: (organizationId: string) =>
    [...gleanImportKeys.organization(organizationId), 'report'] as const,
  report: (organizationId: string, asOf: string) =>
    [...gleanImportKeys.reports(organizationId), asOf] as const,
  itemLists: (organizationId: string) =>
    [...gleanImportKeys.organization(organizationId), 'items'] as const,
  /** Every type's list of one of the report's views. */
  itemView: (organizationId: string, filter: ItemFilter) =>
    [...gleanImportKeys.itemLists(organizationId), 'view', filter] as const,
  items: (
    organizationId: string,
    section: GleanImportSection,
    filter: ItemFilter | undefined,
    search: string | undefined,
    asOf: string
  ) =>
    [
      ...(filter
        ? gleanImportKeys.itemView(organizationId, filter)
        : [...gleanImportKeys.itemLists(organizationId), 'section']),
      section,
      search ?? '',
      asOf,
    ] as const,
  settings: (organizationId: string) =>
    [...gleanImportKeys.organization(organizationId), 'settings'] as const,
  adoption: (organizationId: string) =>
    [...gleanImportKeys.organization(organizationId), 'adoption'] as const,
  adoptionMembers: (
    organizationId: string,
    state: GleanImportAdoptionMember['state'] | undefined
  ) => [...gleanImportKeys.adoption(organizationId), 'members', state ?? ''] as const,
  organizationImport: (organizationId: string) =>
    [...gleanImportKeys.organization(organizationId), 'organization-import'] as const,
  organizationItems: (organizationId: string, listingRunId: string) =>
    [...gleanImportKeys.organization(organizationId), 'organization-items', listingRunId] as const,
  organizationResults: (organizationId: string, runId: string) =>
    [...gleanImportKeys.organization(organizationId), 'organization-results', runId] as const,
  selection: (organizationId: string) =>
    [...gleanImportKeys.organization(organizationId), 'selection'] as const,
  itemUpdate: (organizationId: string) =>
    [...gleanImportKeys.organization(organizationId), 'item-update'] as const,
}
