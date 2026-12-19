'use client'

import { type ReactNode, useMemo, useState } from 'react'
import {
  Avatar,
  Checkbox,
  Chip,
  ChipInput,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  cn,
  OverflowText,
  scrollFadeAttributes,
  scrollFadeClass,
  useScrollEdges,
} from '@sim/emcn'
import { Search } from '@sim/emcn/icons'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { useOrganizationRoster } from '@/hooks/queries/organization'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

export interface OrganizationMemberOption {
  userId: string
  user: {
    name: string | null
    email: string
    image?: string | null
  }
}

interface AddMembersModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  organizationId: string
  /** People already added, among those loaded; the add skips any others on the server. */
  existingMemberUserIds: ReadonlySet<string>
  /** Shown in place of the list once every member is already added. */
  everyoneAddedLabel: string
  onAdd: (members: OrganizationMemberOption[]) => void
  isAdding: boolean
  errorMessage: string | null
  /** Fields that apply to everyone being added, below the list. */
  children?: ReactNode
}

/**
 * Picks organization members to add, searched on the server a page at a time. The selection
 * starts empty each time the modal opens.
 */
export function AddMembersModal({
  open,
  onOpenChange,
  organizationId,
  existingMemberUserIds,
  everyoneAddedLabel,
  onAdd,
  isAdding,
  errorMessage,
  children,
}: AddMembersModalProps) {
  const [searchTerm, setSearchTerm] = useState('')
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const scrollEdges = useScrollEdges(scrollElement)
  const [selected, setSelected] = useState<ReadonlyMap<string, OrganizationMemberOption>>(
    () => new Map()
  )
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setSelected(new Map())
      setSearchTerm('')
    }
  }
  const term = useSearchFilterValue(searchTerm, SEARCH_DEBOUNCE_MS).trim()
  const roster = useOrganizationRoster(organizationId, term, { enabled: open })
  /** While a new search settles, the rows on screen belong to the old one, so none are offered. */
  const waiting = searchTerm.trim() !== term || roster.isPlaceholderData

  const filteredMembers = useMemo<OrganizationMemberOption[]>(
    () =>
      waiting
        ? []
        : (roster.data?.members ?? [])
            .filter((m) => m.role !== 'external' && !existingMemberUserIds.has(m.userId))
            .map((m) => ({
              userId: m.userId,
              user: { name: m.name, email: m.email, image: m.image },
            })),
    [waiting, roster.data, existingMemberUserIds]
  )
  const rosterFailed = roster.isError && !roster.isFetchNextPageError
  const everyoneAdded =
    !rosterFailed &&
    !term &&
    !waiting &&
    !roster.isPending &&
    !roster.hasNextPage &&
    filteredMembers.length === 0

  const allFilteredSelected =
    filteredMembers.length > 0 && filteredMembers.every((m) => selected.has(m.userId))

  const handleToggleAll = () => {
    setSelected((previous) => {
      const next = new Map(previous)
      for (const member of filteredMembers) {
        if (allFilteredSelected) next.delete(member.userId)
        else next.set(member.userId, member)
      }
      return next
    })
  }

  const handleToggleMember = (member: OrganizationMemberOption) => {
    setSelected((previous) => {
      const next = new Map(previous)
      if (next.has(member.userId)) next.delete(member.userId)
      else next.set(member.userId, member)
      return next
    })
  }

  return (
    <ChipModal
      open={open}
      onOpenChange={onOpenChange}
      dismissDisabled={isAdding}
      size='sm'
      srTitle='Add Members'
    >
      <ChipModalHeader onClose={() => onOpenChange(false)}>Add Members</ChipModalHeader>
      <ChipModalBody>
        {everyoneAdded ? (
          <p className='px-2 text-[var(--text-muted)] text-sm'>{everyoneAddedLabel}</p>
        ) : (
          <ChipModalField type='custom' title='Members' submitOnEnter={false}>
            <div className='flex flex-col gap-3'>
              <div className='flex flex-wrap items-center gap-2'>
                <ChipInput
                  icon={Search}
                  placeholder='Search members...'
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className='min-w-0 flex-1'
                />
                <Chip onClick={handleToggleAll}>
                  {/* With more pages unloaded, the toggle can only cover the rows on screen. */}
                  {`${allFilteredSelected ? 'Deselect' : 'Select'} ${roster.hasNextPage ? 'shown' : 'all'}`}
                </Chip>
              </div>

              <div
                ref={setScrollElement}
                role='region'
                aria-label='Members'
                className={cn('scrollbar-none max-h-[280px] overflow-y-auto', scrollFadeClass)}
                {...scrollFadeAttributes(scrollEdges)}
              >
                {rosterFailed ? (
                  <SettingsQueryErrorState
                    error={roster.error}
                    fallback='Could not load members'
                    isRetrying={roster.isFetching}
                    onRetry={() => void roster.refetch()}
                    variant='inline'
                  />
                ) : roster.isPending || waiting ? (
                  <SettingsEmptyState variant='inline'>Loading members…</SettingsEmptyState>
                ) : filteredMembers.length === 0 && !roster.hasNextPage ? (
                  <SettingsEmptyState variant='inline'>
                    No members found matching "{searchTerm}"
                  </SettingsEmptyState>
                ) : (
                  <div className='flex flex-col'>
                    {filteredMembers.map((member) => {
                      const name = member.user.name || 'Unknown'
                      return (
                        <div
                          key={member.userId}
                          className='flex items-center gap-2.5 rounded-lg p-2 transition-colors hover-hover:bg-[var(--surface-active)]'
                        >
                          <Checkbox
                            id={`add-member-${member.userId}`}
                            checked={selected.has(member.userId)}
                            onCheckedChange={() => handleToggleMember(member)}
                          />
                          <label
                            htmlFor={`add-member-${member.userId}`}
                            className='flex min-w-0 flex-1 cursor-pointer items-center gap-2.5'
                          >
                            <Avatar size='xs' name={name} src={member.user.image} aria-hidden />
                            <div className='min-w-0 flex-1'>
                              <OverflowText
                                label={name}
                                className='block text-[var(--text-body)] text-sm'
                              />
                              <OverflowText
                                label={member.user.email}
                                className='block text-[var(--text-muted)] text-caption'
                              />
                            </div>
                          </label>
                        </div>
                      )
                    })}
                  </div>
                )}
                {!waiting && (
                  <SettingsListPagination {...roster} fallback='Could not load more members' />
                )}
              </div>
            </div>
          </ChipModalField>
        )}
        {!everyoneAdded && children}
        <ChipModalError>{errorMessage}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={() => onOpenChange(false)}
        primaryAction={{
          label: isAdding ? 'Adding...' : 'Add Members',
          onClick: () => onAdd([...selected.values()]),
          disabled: selected.size === 0 || isAdding,
        }}
      />
    </ChipModal>
  )
}
