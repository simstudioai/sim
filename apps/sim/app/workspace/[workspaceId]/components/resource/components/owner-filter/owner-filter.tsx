'use client'

import { useMemo } from 'react'
import { Avatar, ChipDropdown, type ChipDropdownOption } from '@sim/emcn'
import { countLabel } from '@/lib/core/utils/count-label'
import { ResourceFilterSection } from '@/app/workspace/[workspaceId]/components/resource/components/resource-options'
import { useWorkspaceMembersQuery, type WorkspaceMember } from '@/hooks/queries/workspace'

interface WorkspaceOwners {
  /** Indexed once: `ownerCell` resolves a member per row. */
  membersById: Map<string, WorkspaceMember>
  options: ChipDropdownOption[]
  failed: boolean
}

/**
 * The workspace's members, for a resource list's Owner column, filter, and filter tag. Stable
 * between renders so the memoized filter panel can bail.
 */
export function useWorkspaceOwners(workspaceId: string): WorkspaceOwners {
  const { data: members, isError } = useWorkspaceMembersQuery(workspaceId)
  const membersById = useMemo(
    () => new Map((members ?? []).map((member) => [member.userId, member])),
    [members]
  )
  const options = useMemo(
    () =>
      (members ?? []).map((m) => ({
        value: m.userId,
        label: m.name,
        iconElement: <Avatar size='xs' name={m.name} src={m.image} aria-hidden />,
      })),
    [members]
  )
  return useMemo(() => ({ membersById, options, failed: isError }), [membersById, options, isError])
}

/** One picked owner reads as their name, several as a count of members. */
export function ownerFilterLabel(
  selected: string[],
  membersById: Map<string, WorkspaceMember>
): string {
  if (selected.length === 1) return membersById.get(selected[0])?.name ?? '1 member'
  return countLabel(selected.length, 'member')
}

interface OwnerFilterSectionProps {
  owners: WorkspaceOwners
  value: string[]
  onChange: (value: string[]) => void
}

/** The Owner filter, hidden while the workspace has no members to pick from. */
export function OwnerFilterSection({ owners, value, onChange }: OwnerFilterSectionProps) {
  if (owners.options.length === 0 && !owners.failed) return null
  return (
    <ResourceFilterSection
      label='Owner'
      unavailableReason={owners.failed ? "Couldn't load members" : undefined}
    >
      <ChipDropdown
        aria-label='Owner'
        disabled={owners.failed}
        options={owners.options}
        multiple
        value={value}
        onChange={onChange}
        displayLabel={value.length > 0 ? ownerFilterLabel(value, owners.membersById) : undefined}
        searchable
        searchPlaceholder='Search members…'
        align='start'
        fullWidth
      />
    </ResourceFilterSection>
  )
}
