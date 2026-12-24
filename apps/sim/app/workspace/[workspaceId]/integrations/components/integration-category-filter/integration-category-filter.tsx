import type { ReactNode } from 'react'
import { ChipDropdown } from '@sim/emcn'
import { formatIntegrationType } from '@/lib/integrations'
import type { FilterTag } from '@/app/workspace/[workspaceId]/components/resource/components/resource-options'
import {
  ResourceFilterPanel,
  ResourceFilterSection,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-options'
import { ALL_CATEGORY } from '@/app/workspace/[workspaceId]/integrations/search-params'

/** The categories an integrations list can filter by: `ALL_CATEGORY`, then each one on offer, A–Z. */
export function integrationCategoryOptions(
  categories: Iterable<string | null | undefined>
): string[] {
  const unique = new Set<string>()
  for (const category of categories) if (category) unique.add(category)
  return [ALL_CATEGORY, ...[...unique].sort((a, b) => a.localeCompare(b))]
}

interface IntegrationCategoryFilterOptions {
  /** From {@link integrationCategoryOptions}. */
  categories: readonly string[]
  value: string
  onChange: (category: string) => void
}

/**
 * The category filter as `Resource.Options` takes it: a Category section in the one Filter menu,
 * and its chip after the search while a category is picked. With no category beside All there is
 * nothing to filter by, so no Filter shows.
 */
export function integrationCategoryFilter({
  categories,
  value,
  onChange,
}: IntegrationCategoryFilterOptions): {
  filter: { content: ReactNode; active: boolean } | undefined
  filterTags: FilterTag[]
} {
  const label = (category: string) =>
    category === ALL_CATEGORY ? category : formatIntegrationType(category)
  const active = value !== ALL_CATEGORY
  return {
    filter:
      categories.length > 1
        ? {
            active,
            content: (
              <ResourceFilterPanel>
                <ResourceFilterSection label='Category'>
                  <ChipDropdown
                    aria-label='Category'
                    options={categories.map((category) => ({
                      value: category,
                      label: label(category),
                    }))}
                    value={value}
                    onChange={onChange}
                    align='start'
                    fullWidth
                  />
                </ResourceFilterSection>
              </ResourceFilterPanel>
            ),
          }
        : undefined,
    filterTags: active
      ? [{ label: `Category: ${label(value)}`, onRemove: () => onChange(ALL_CATEGORY) }]
      : [],
  }
}
