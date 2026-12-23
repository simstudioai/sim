import { ChipDropdown } from '@sim/emcn'
import { formatIntegrationType } from '@/lib/integrations'
import { ALL_CATEGORY } from '@/app/workspace/[workspaceId]/integrations/search-params'

interface IntegrationCategoryFilterProps {
  /** `ALL_CATEGORY`, then the `IntegrationType` values on offer. */
  categories: readonly string[]
  value: string
  onChange: (category: string) => void
}

/** The one filter on an integrations list: its category, at the control bar's end. */
export function IntegrationCategoryFilter({
  categories,
  value,
  onChange,
}: IntegrationCategoryFilterProps) {
  return (
    <ChipDropdown
      variant='ghost'
      align='end'
      options={categories.map((category) => ({
        value: category,
        label: category === ALL_CATEGORY ? category : formatIntegrationType(category),
      }))}
      value={value}
      onChange={onChange}
    />
  )
}
