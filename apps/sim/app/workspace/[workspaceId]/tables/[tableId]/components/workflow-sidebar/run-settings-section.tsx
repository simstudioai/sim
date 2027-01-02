'use client'

import { ChipCombobox, cn, Label } from '@sim/emcn'
import type { ColumnDefinition } from '@/lib/table'
import { getColumnId } from '@/lib/table/column-keys'
import { SidebarFieldError } from '@/app/workspace/[workspaceId]/tables/[tableId]/components/sidebar-fields'

interface RunSettingsSectionProps {
  /** All columns the group can depend on (left-of-current scalar + workflow
   *  output columns alike). */
  depOptions: ColumnDefinition[]
  /** Column names this group waits on. */
  deps: string[]
  onChangeDeps: (next: string[]) => void
  /** Inline validation error rendered under the picker. */
  error?: string | null
}

/**
 * "Run after" picker: which upstream columns must be filled before this group
 * fires. Workflow output columns count the same as plain columns — once a
 * column is non-empty, the dep is satisfied. At least one dep is required
 * when auto-run is on.
 */
export function RunSettingsSection({
  depOptions,
  deps,
  onChangeDeps,
  error,
}: RunSettingsSectionProps) {
  const options = depOptions.map((c) => ({ label: c.name, value: getColumnId(c) }))

  return (
    <div className='flex flex-col gap-2'>
      <Label className='flex items-baseline gap-1.5 whitespace-nowrap'>Run after</Label>
      <ChipCombobox
        multiSelect
        searchable
        searchPlaceholder='Search columns…'
        className='w-full'
        dropdownWidth='trigger'
        maxHeight={240}
        disabled={depOptions.length === 0}
        emptyMessage='No columns to run after'
        options={options}
        multiSelectValues={deps}
        onMultiSelectChange={onChangeDeps}
        overlayContent={
          <span
            className={cn(
              'truncate',
              deps.length === 0 ? 'text-[var(--text-muted)]' : 'text-[var(--text-primary)]'
            )}
          >
            {deps.length === 0 ? 'Select at least one column' : `${deps.length} selected`}
          </span>
        }
      />
      <SidebarFieldError>{error}</SidebarFieldError>
    </div>
  )
}
