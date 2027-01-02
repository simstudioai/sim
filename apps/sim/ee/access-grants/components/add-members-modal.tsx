'use client'

import { type ReactNode, useId, useState } from 'react'
import {
  Avatar,
  CheckboxRow,
  Chip,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  cn,
  EmptyLine,
  OverflowText,
  scrollFadeAttributes,
  scrollFadeClass,
  SearchField,
  useScrollEdges,
} from '@sim/emcn'
import { QueryLoadError } from '@/components/resource-states'
import { SettingsListPagination } from '@/components/settings/settings-list-pagination'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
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
  const requiredHintId = useId()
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
  const rosterFailed = isBlockingQueryError(roster)

  const filteredMembers: OrganizationMemberOption[] =
    waiting || rosterFailed
      ? []
      : (roster.data?.members ?? [])
          .filter((m) => m.role !== 'external' && !existingMemberUserIds.has(m.userId))
          .map((m) => ({
            userId: m.userId,
            user: { name: m.name, email: m.email, image: m.image },
          }))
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
      srTitle='Add members'
    >
      <ChipModalHeader onClose={() => onOpenChange(false)}>Add members</ChipModalHeader>
      <ChipModalBody>
        {everyoneAdded ? (
          <EmptyLine inset='row'>{everyoneAddedLabel}</EmptyLine>
        ) : (
          <ChipModalField type='custom' title='Members' required submitOnEnter={false}>
            {({ 'aria-labelledby': labelledBy }) => (
              <div className='flex flex-col gap-3'>
                <div className='flex flex-wrap items-center gap-2'>
                  <SearchField
                    placeholder='Search members…'
                    value={searchTerm}
                    onChange={setSearchTerm}
                    className='min-w-0 flex-1'
                  />
                  <Chip edge='end' onClick={handleToggleAll}>
                    {/* With more pages unloaded, the toggle can only cover the rows on screen. */}
                    {`${allFilteredSelected ? 'Deselect' : 'Select'} ${roster.hasNextPage ? 'shown' : 'all'}`}
                  </Chip>
                </div>

                <div
                  ref={setScrollElement}
                  role='region'
                  aria-label='Members'
                  className={cn(
                    '-mx-2 max-h-70 scrollbar-none overflow-y-auto px-2',
                    scrollFadeClass
                  )}
                  {...scrollFadeAttributes(scrollEdges)}
                >
                  {roster.isError && (rosterFailed || !roster.isFetchNextPageError) && (
                    <QueryLoadError query={roster} fallback="Couldn't load members" />
                  )}
                  {rosterFailed || roster.isPending || waiting ? null : filteredMembers.length ===
                      0 && !roster.hasNextPage ? (
                    <EmptyLine>No matching members</EmptyLine>
                  ) : (
                    // A checkbox group takes no `aria-required`, so a hidden hint describes it instead.
                    <div
                      role='group'
                      aria-labelledby={labelledBy}
                      aria-describedby={requiredHintId}
                      className='flex flex-col'
                    >
                      {filteredMembers.map((member) => {
                        const name = member.user.name || 'Unknown'
                        return (
                          <CheckboxRow
                            key={member.userId}
                            id={`add-member-${member.userId}`}
                            checked={selected.has(member.userId)}
                            onCheckedChange={() => handleToggleMember(member)}
                            bleed
                          >
                            <span className='flex h-5 shrink-0 items-center self-start'>
                              <Avatar size='xs' name={name} src={member.user.image} aria-hidden />
                            </span>
                            <div className='min-w-0 flex-1'>
                              <OverflowText
                                label={name}
                                className='block text-sm text-[var(--text-primary)]'
                              />
                              <OverflowText
                                label={member.user.email}
                                className='block text-caption text-[var(--text-muted)]'
                              />
                            </div>
                          </CheckboxRow>
                        )
                      })}
                    </div>
                  )}
                  {!waiting && !rosterFailed && (
                    <SettingsListPagination {...roster} fallback="Couldn't load more members" />
                  )}
                </div>
                <span id={requiredHintId} className='sr-only'>
                  Select at least one member
                </span>
              </div>
            )}
          </ChipModalField>
        )}
        {!everyoneAdded && children}
        <ChipModalError>{errorMessage}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={() => onOpenChange(false)}
        primaryAction={{
          label: isAdding ? 'Adding…' : 'Add members',
          onClick: () => onAdd([...selected.values()]),
          disabled: selected.size === 0 || isAdding,
        }}
      />
    </ChipModal>
  )
}
