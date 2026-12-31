'use client'

import { useMemo, useState } from 'react'
import {
  Chip,
  ChipConfirmModal,
  ChipDropdown,
  ChipInput,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  ChipSwitch,
  ChipTextarea,
  toast,
} from '@sim/emcn'
import { ArrowLeft, Plus, Search } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { EndDateField } from '@/components/access-grants/end-date-field'
import { saveDiscardActions } from '@/components/settings/save-discard-actions'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import {
  ACCESS_GRANT_NAME_MAX_LENGTH,
  MAX_ACCESS_GRANT_ITEMS,
  MAX_ACCESS_GRANT_MEMBERS_PER_CALL,
} from '@/lib/access-grants/constants'
import { describeEnd, hasEnded } from '@/lib/access-grants/end-date'
import type { PermissionGroupAccessState } from '@/lib/access-requests/targets'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { MemberRow } from '@/app/workspace/[workspaceId]/settings/components/member-list'
import { RowActionsMenu } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import {
  RESOURCE_LIST_STACK,
  SettingsResourceRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { WorkspaceSelect } from '@/ee/access-control/components/workspace-select'
import { useAccessItemCatalog } from '@/ee/access-control/hooks/access-catalog'
import {
  type PermissionGroupWorkspaceRef,
  usePermissionGroups,
} from '@/ee/access-control/hooks/permission-groups'
import {
  AddMembersModal,
  type OrganizationMemberOption,
} from '@/ee/access-grants/components/add-members-modal'
import { GrantItemPicker } from '@/ee/access-grants/components/grant-item-picker'
import { formatPeople, plural } from '@/ee/access-grants/lib/counts'
import {
  describeGrantItem,
  governingConfigs,
  itemStateAcross,
  NO_AUTOMATED_RUNS_NOTE,
  planGrantItems,
} from '@/ee/access-grants/lib/items'
import { SettingRow } from '@/ee/components/setting-row'
import { useScimGroupMappings } from '@/ee/scim/hooks/scim'
import {
  type AccessGrantDetail,
  useAccessGrant,
  useAccessGrantMembers,
  useAddAccessGrantMembers,
  useCreateAccessGrant,
  useDeleteAccessGrant,
  useRemoveAccessGrantMember,
  useUpdateAccessGrant,
  useUpdateAccessGrantMember,
} from '@/hooks/queries/access-grants'
import { useOrganizationWorkspacesByIds } from '@/hooks/queries/permission-groups'
import { useScimConnection } from '@/hooks/queries/scim'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

const logger = createLogger('AccessGrantEditor')

const AUDIENCE_OPTIONS = [
  { value: 'people', label: 'People' },
  { value: 'workspaces', label: 'Workspaces' },
] as const

/** What a workspace grant's item would do there, when that is not simply giving it. */
const STATE_NOTES = {
  allowed: 'Already allowed',
  unavailable: 'Unavailable in these workspaces',
  requestable: null,
} as const

const WHERE_OPTIONS = [
  { value: 'everywhere', label: 'Everywhere' },
  { value: 'workspaces', label: 'Chosen workspaces' },
] as const

interface GrantDraft {
  /** Whom the grant is for; fixed once it is created. */
  audience: AccessGrantDetail['audience']
  name: string
  reason: string
  endsAt: string | null
  /** The items chosen; prerequisites are added on save. */
  items: string[]
  everywhere: boolean
  workspaces: PermissionGroupWorkspaceRef[]
  directoryGroupId: string | null
}

/** A person named on a grant that is not saved yet. */
interface StagedPerson {
  userId: string
  name: string | null
  email: string
  image?: string | null
  endsAt: string | null
}

const NO_FEATURES: readonly string[] = []

const NEW_GRANT_DRAFT: GrantDraft = {
  audience: 'people',
  name: '',
  reason: '',
  endsAt: null,
  items: [],
  everywhere: true,
  workspaces: [],
  directoryGroupId: null,
}

function draftOf(grant: AccessGrantDetail, workspaces: PermissionGroupWorkspaceRef[]): GrantDraft {
  return {
    audience: grant.audience,
    name: grant.name,
    reason: grant.reason,
    endsAt: grant.endsAt,
    items: grant.items.filter((item) => item.includedForKey === null).map((item) => item.key),
    everywhere: grant.appliesEverywhere,
    workspaces,
    directoryGroupId: grant.directoryGroup?.scimGroupId ?? null,
  }
}

function sameMembers(left: readonly string[], right: readonly string[]): boolean {
  const set = new Set(left)
  return set.size === new Set(right).size && right.every((value) => set.has(value))
}

interface GrantEditorProps {
  organizationId: string
  /** The grant to edit; null creates one. */
  grantId: string | null
  onBack: () => void
  onCreated: (grantId: string) => void
  onViewMember: (userId: string) => void
  /** Opens who has an item, in a workspace the grant is for, or outside workspaces when null. */
  onViewItem: (itemKey: string, workspaceId: string | null) => void
}

/** Loads a grant and the names of its workspaces, then opens it for editing. */
export function GrantEditor({ organizationId, grantId, ...props }: GrantEditorProps) {
  const grant = useAccessGrant(organizationId, grantId)
  const workspaceIds = grant.data?.grant.workspaceIds ?? []
  const workspaces = useOrganizationWorkspacesByIds(organizationId, workspaceIds)
  const back = { text: 'Grants', icon: ArrowLeft, onSelect: props.onBack }

  if (!grantId) return <GrantForm organizationId={organizationId} grant={null} {...props} />
  if (grant.isError || workspaces.isError) {
    const error = grant.error ?? workspaces.error
    return (
      <SettingsPanel back={back} title='Grant'>
        <SettingsQueryErrorState
          error={error}
          fallback='Failed to load grant'
          isRetrying={grant.isFetching || workspaces.isFetching}
          onRetry={() => void (grant.isError ? grant.refetch() : workspaces.refetch())}
        />
      </SettingsPanel>
    )
  }
  if (!grant.data || (workspaceIds.length > 0 && !workspaces.data)) {
    return (
      <SettingsPanel back={back} title='Grant'>
        <SettingsEmptyState variant='inline'>Loading grant...</SettingsEmptyState>
      </SettingsPanel>
    )
  }
  return (
    <GrantForm
      organizationId={organizationId}
      grant={grant.data.grant}
      initialWorkspaces={workspaces.data ?? []}
      {...props}
    />
  )
}

interface GrantFormProps extends Omit<GrantEditorProps, 'grantId'> {
  /** The saved grant, kept current by its query; null while creating. */
  grant: AccessGrantDetail | null
  initialWorkspaces?: PermissionGroupWorkspaceRef[]
}

function GrantForm({
  organizationId,
  grant,
  initialWorkspaces = [],
  onBack,
  onCreated,
  onViewMember,
  onViewItem,
}: GrantFormProps) {
  const creating = grant === null
  const access = useAccessItemCatalog()
  const groups = usePermissionGroups(organizationId)
  const scim = useScimConnection(organizationId)
  const directory = useScimGroupMappings(organizationId, Boolean(scim.data?.connection))
  const createGrant = useCreateAccessGrant()
  const updateGrant = useUpdateAccessGrant()
  const deleteGrant = useDeleteAccessGrant()
  const addMembers = useAddAccessGrantMembers()
  const updateMember = useUpdateAccessGrantMember()
  const removeMember = useRemoveAccessGrantMember()
  const [peopleSearch, setPeopleSearch] = useSettingsSearch()
  const peopleTerm = useSearchFilterValue(peopleSearch, SEARCH_DEBOUNCE_MS).trim()
  const grantMembers = useAccessGrantMembers(
    organizationId,
    grant?.audience === 'people' ? grant.id : '',
    peopleTerm
  )

  const [baseline, setBaseline] = useState<GrantDraft>(() =>
    grant ? draftOf(grant, initialWorkspaces) : NEW_GRANT_DRAFT
  )
  const [draft, setDraft] = useState<GrantDraft>(baseline)
  const [staged, setStaged] = useState<StagedPerson[]>([])
  const [pickerOpen, setPickerOpen] = useState(false)
  const [addingPeople, setAddingPeople] = useState(false)
  const [addPeopleEndsAt, setAddPeopleEndsAt] = useState<string | null>(null)
  const [addPeopleError, setAddPeopleError] = useState<string | null>(null)
  const [endDateFor, setEndDateFor] = useState<{ userId: string; endsAt: string | null } | null>(
    null
  )
  const [confirmDelete, setConfirmDelete] = useState(false)

  const update = (changes: Partial<GrantDraft>) =>
    setDraft((previous) => ({ ...previous, ...changes }))

  const planned = useMemo(
    () => planGrantItems(draft.items, access.catalog),
    [draft.items, access.catalog]
  )
  const descriptions = useMemo(
    () => new Map(planned.map(({ key }) => [key, describeGrantItem(key, access.catalog)])),
    [planned, access.catalog]
  )
  const describe = (key: string) => descriptions.get(key) ?? describeGrantItem(key, access.catalog)
  const forWorkspaces = draft.audience === 'workspaces'
  const everywhere = !forWorkspaces && draft.everywhere

  const name = draft.name.trim()
  const reason = draft.reason.trim()
  const workspaceIds = draft.workspaces.map((workspace) => workspace.id)
  /**
   * What the groups governing these workspaces make of an item; requestable until workspaces and
   * groups are known. Each answer is kept: the picker asks about thousands of items per render.
   */
  const stateOf = useMemo(() => {
    const governing =
      forWorkspaces && groups.data
        ? governingConfigs(
            groups.data.groups,
            draft.workspaces.map((workspace) => workspace.id)
          )
        : []
    const states = new Map<string, PermissionGroupAccessState>()
    return (key: string) => {
      if (governing.length === 0) return 'requestable'
      const known = states.get(key)
      if (known) return known
      const state = itemStateAcross(key, governing, access.catalog)
      states.set(key, state)
      return state
    }
  }, [forWorkspaces, groups.data, draft.workspaces, access.catalog])
  /**
   * Why this grant cannot hold an item, as the server refuses it; null when it can. A people grant
   * saved before workspace grants existed may keep an item meant for automated runs.
   */
  const misplacedReason = (key: string) => {
    const description = describe(key)
    if (description.organizationOnly && forWorkspaces) return 'Needs a people grant'
    if (description.organizationOnly && !everywhere) return 'Needs Everywhere'
    if (description.automatedRunsOnly && !forWorkspaces && !baseline.items.includes(key))
      return 'Needs a workspace grant'
    return null
  }
  /**
   * Why Save refuses an item. An item the grant already holds stays when its workspaces come to
   * withhold it, so the grant can still be renamed or ended.
   */
  const refusedReason = (key: string) =>
    misplacedReason(key) ??
    (stateOf(key) === 'unavailable' && !baseline.items.includes(key)
      ? STATE_NOTES.unavailable
      : null)
  const refusedReasons = [
    ...new Set(draft.items.map(refusedReason).filter((reason) => reason !== null)),
  ]
  /** Why choosing an item for this grant would give nothing; null when it gives it. */
  const blockedReason = (key: string) => misplacedReason(key) ?? STATE_NOTES[stateOf(key)]
  const itemNote = (key: string) =>
    blockedReason(key) ??
    (!forWorkspaces && describe(key).automatedRunsOnly ? NO_AUTOMATED_RUNS_NOTE : null)
  const changed = {
    audience: draft.audience !== baseline.audience,
    name: name !== baseline.name.trim(),
    reason: reason !== baseline.reason.trim(),
    endsAt: draft.endsAt !== baseline.endsAt,
    items: !sameMembers(draft.items, baseline.items),
    where:
      draft.everywhere !== baseline.everywhere ||
      (!draft.everywhere &&
        !sameMembers(
          workspaceIds,
          baseline.workspaces.map((workspace) => workspace.id)
        )),
    directoryGroupId: draft.directoryGroupId !== baseline.directoryGroupId,
  }
  const dirty = Object.values(changed).some(Boolean) || staged.length > 0
  const endsAtPast = changed.endsAt && draft.endsAt !== null && hasEnded(draft.endsAt)
  const blockers: [boolean, string][] = [
    [!name, 'Add a name.'],
    [!reason, 'Add a reason.'],
    [draft.items.length === 0, 'Choose at least one item.'],
    [
      planned.length > MAX_ACCESS_GRANT_ITEMS,
      `A grant holds at most ${MAX_ACCESS_GRANT_ITEMS} items, prerequisites included.`,
    ],
    [!everywhere && draft.workspaces.length === 0, 'Choose at least one workspace.'],
    [
      forWorkspaces && !groups.data && draft.items.some((key) => !baseline.items.includes(key)),
      "Permission groups haven't loaded yet.",
    ],
    [refusedReasons.length > 0, `Some items can't be on this grant: ${refusedReasons.join(', ')}.`],
    [endsAtPast, 'Pick today or a later date.'],
  ]
  const blocker = blockers.find(([blocked]) => blocked)?.[1] ?? null
  const saving = createGrant.isPending || updateGrant.isPending

  const discard = () => {
    setDraft(baseline)
    setStaged([])
  }
  const guard = useSettingsUnsavedGuard({
    isDirty: dirty,
    navigationBlocked: saving || deleteGrant.isPending,
    onDiscard: discard,
  })

  const savedDirectoryGroup = grant?.directoryGroup
    ? {
        id: grant.directoryGroup.scimGroupId,
        displayName: grant.directoryGroup.displayName,
        memberCount: grant.directoryGroup.memberCount,
      }
    : null
  const loadedDirectoryGroups = directory.data ?? []
  // A saved group the directory no longer lists stays selectable, so it can still be cleared.
  const directoryGroups =
    savedDirectoryGroup &&
    !loadedDirectoryGroups.some((group) => group.id === savedDirectoryGroup.id)
      ? [...loadedDirectoryGroups, savedDirectoryGroup]
      : loadedDirectoryGroups
  const directoryGroup =
    directoryGroups.find((group) => group.id === draft.directoryGroupId) ?? null
  const namedCount = grant ? grant.memberCount : staged.length
  const reachedPeople = directoryGroup
    ? `${formatPeople(namedCount)} + ${directoryGroup.displayName}`
    : formatPeople(namedCount)
  const reachedPlaces = everywhere ? 'everywhere' : plural(draft.workspaces.length, 'workspace')
  const reachedItems = plural(planned.length, 'item')
  const reach = (
    forWorkspaces ? [reachedPlaces, reachedItems] : [reachedPeople, reachedItems, reachedPlaces]
  ).join(' × ')

  const workspaceSelect = (
    <WorkspaceSelect
      aria-label='Workspaces'
      organizationId={organizationId}
      selected={draft.workspaces}
      onChange={(workspaces) => update({ workspaces })}
      allowAllWorkspaces={false}
    />
  )

  const handleSave = async () => {
    if (blocker) return
    try {
      if (!grant) {
        const result = await createGrant.mutateAsync({
          organizationId,
          body: {
            name,
            reason,
            ...(forWorkspaces ? { audience: draft.audience } : {}),
            items: draft.items,
            ...(everywhere ? { appliesEverywhere: true } : { workspaceIds }),
            ...(draft.endsAt ? { endsAt: draft.endsAt } : {}),
            ...(!forWorkspaces && staged.length
              ? { members: staged.map(({ userId, endsAt }) => ({ userId, endsAt })) }
              : {}),
            ...(!forWorkspaces && draft.directoryGroupId
              ? { directoryGroupId: draft.directoryGroupId }
              : {}),
          },
        })
        onCreated(result.grant.id)
        return
      }
      const result = await updateGrant.mutateAsync({
        organizationId,
        grantId: grant.id,
        body: {
          ...(changed.name ? { name } : {}),
          ...(changed.reason ? { reason } : {}),
          ...(changed.endsAt ? { endsAt: draft.endsAt } : {}),
          ...(changed.items ? { items: draft.items } : {}),
          ...(changed.where
            ? draft.everywhere
              ? { appliesEverywhere: true }
              : { workspaceIds }
            : {}),
          ...(changed.directoryGroupId ? { directoryGroupId: draft.directoryGroupId } : {}),
        },
      })
      const saved = draftOf(
        result.grant,
        draft.workspaces.filter((workspace) => result.grant.workspaceIds.includes(workspace.id))
      )
      setBaseline(saved)
      setDraft(saved)
    } catch (error) {
      logger.error('Failed to save access grant', error)
      toast.error("Couldn't save grant", {
        description: getErrorMessage(error, 'Please try again in a moment.'),
      })
    }
  }

  const handleAddPeople = async (members: OrganizationMemberOption[]) => {
    if (addPeopleEndsAt && hasEnded(addPeopleEndsAt)) {
      setAddPeopleError('Pick today or a later date.')
      return
    }
    const total = grant
      ? members.length
      : new Set([...staged.map((person) => person.userId), ...members.map((m) => m.userId)]).size
    if (total > MAX_ACCESS_GRANT_MEMBERS_PER_CALL) {
      setAddPeopleError(
        `Add at most ${MAX_ACCESS_GRANT_MEMBERS_PER_CALL.toLocaleString()} people at a time.`
      )
      return
    }
    setAddPeopleError(null)
    if (!grant) {
      setStaged((previous) => [
        ...previous.filter((person) => !members.some((member) => member.userId === person.userId)),
        ...members.map(({ userId, user }) => ({ userId, ...user, endsAt: addPeopleEndsAt })),
      ])
      setAddingPeople(false)
      return
    }
    try {
      const { addedUserIds } = await addMembers.mutateAsync({
        organizationId,
        grantId: grant.id,
        members: members.map(({ userId }) => ({ userId, endsAt: addPeopleEndsAt })),
      })
      setAddingPeople(false)
      const kept = members.length - addedUserIds.length
      if (kept > 0)
        toast.info(
          kept === 1
            ? '1 person was already on this grant and kept their end date.'
            : `${kept} people were already on this grant and kept their end dates.`
        )
    } catch (error) {
      logger.error('Failed to add people to access grant', error)
      setAddPeopleError(getErrorMessage(error, 'Failed to add people'))
    }
  }

  const handleChangeEndDate = async () => {
    if (!endDateFor) return
    if (!grant) {
      setStaged((previous) =>
        previous.map((person) =>
          person.userId === endDateFor.userId ? { ...person, endsAt: endDateFor.endsAt } : person
        )
      )
      setEndDateFor(null)
      return
    }
    try {
      await updateMember.mutateAsync({ organizationId, grantId: grant.id, ...endDateFor })
      setEndDateFor(null)
    } catch (error) {
      logger.error('Failed to change access grant end date', error)
    }
  }

  const handleRemovePerson = async (userId: string) => {
    if (!grant) {
      setStaged((previous) => previous.filter((person) => person.userId !== userId))
      return
    }
    try {
      await removeMember.mutateAsync({ organizationId, grantId: grant.id, userId })
    } catch (error) {
      logger.error('Failed to remove person from access grant', error)
      toast.error("Couldn't remove person", {
        description: getErrorMessage(error, 'Please try again in a moment.'),
      })
    }
  }

  const handleDelete = async () => {
    if (!grant) return
    try {
      await deleteGrant.mutateAsync({ organizationId, grantId: grant.id })
      setConfirmDelete(false)
      onBack()
    } catch (error) {
      logger.error('Failed to delete access grant', error)
      toast.error("Couldn't delete grant", {
        description: getErrorMessage(error, 'Please try again in a moment.'),
      })
    }
  }

  const people: StagedPerson[] = grant ? (grantMembers.data?.members ?? []) : staged
  const endDateInvalid = endDateFor?.endsAt ? hasEnded(endDateFor.endsAt) : false

  return (
    <>
      <SettingsPanel
        back={{ text: 'Grants', icon: ArrowLeft, onSelect: () => guard.guardBack(onBack) }}
        title={grant?.name ?? 'New grant'}
        description={reach}
        actions={[
          ...saveDiscardActions({
            dirty,
            saving,
            creating,
            onSave: () => void handleSave(),
            onDiscard: discard,
            saveDisabled: blocker !== null,
            saveTooltip: blocker ?? undefined,
          }),
          ...(grant
            ? [
                {
                  id: 'delete',
                  text: deleteGrant.isPending ? 'Deleting...' : 'Delete',
                  onSelect: () => setConfirmDelete(true),
                  disabled: deleteGrant.isPending,
                },
              ]
            : []),
        ]}
      >
        {(creating || forWorkspaces) && (
          <SettingsSection
            label={creating ? 'For' : 'Workspaces'}
            action={
              creating ? (
                <ChipSwitch
                  aria-label='Whom the grant is for'
                  size='compact'
                  options={AUDIENCE_OPTIONS}
                  value={draft.audience}
                  onChange={(audience) => update({ audience })}
                />
              ) : undefined
            }
          >
            <div className='flex flex-col gap-2'>
              <p className='text-small text-[var(--text-muted)]'>
                {forWorkspaces
                  ? 'Everyone working in the workspaces you choose, and their automated runs.'
                  : 'The people you add, when they act themselves. Automated runs never use it.'}
                {creating && " You can't change this after creating the grant."}
              </p>
              {forWorkspaces && workspaceSelect}
            </div>
          </SettingsSection>
        )}

        <SettingsSection label='Details'>
          <div className='flex flex-col gap-4'>
            <SettingRow
              label='Name'
              error={draft.name !== '' && !name ? 'Name is required.' : undefined}
            >
              <ChipInput
                value={draft.name}
                onChange={(event) => update({ name: event.target.value })}
                placeholder='e.g., Finance analysts'
                maxLength={ACCESS_GRANT_NAME_MAX_LENGTH}
              />
            </SettingRow>
            <SettingRow label='Reason'>
              <ChipTextarea
                value={draft.reason}
                onChange={(event) => update({ reason: event.target.value })}
                placeholder='e.g., Quarter-end reporting needs the Snowflake block'
                maxLength={1000}
                rows={2}
              />
            </SettingRow>
            <SettingRow label='Ends' optional>
              <EndDateField value={draft.endsAt} onChange={(endsAt) => update({ endsAt })} />
            </SettingRow>
            {grant && grant.requestedBy.length > 0 && (
              <SettingRow label='Requested by'>
                <p className='text-sm text-[var(--text-body)]'>
                  {grant.requestedBy
                    .map(({ name, email, left }) => `${name || email}${left ? ' (left)' : ''}`)
                    .join(', ')}
                </p>
              </SettingRow>
            )}
          </div>
        </SettingsSection>

        <SettingsSection
          label={`Items (${planned.length})`}
          action={
            <Chip
              disabled={forWorkspaces && !groups.data}
              variant='primary'
              leftIcon={Plus}
              onClick={() => setPickerOpen(true)}
            >
              Add
            </Chip>
          }
        >
          <div className='flex flex-col gap-3'>
            <p className='text-small text-[var(--text-muted)]'>
              Grants unlock only items a permission group marks Can request.
            </p>
            {forWorkspaces && groups.isError && !groups.data && (
              <SettingsQueryErrorState
                error={groups.error}
                fallback='Could not load what these workspaces already allow'
                isRetrying={groups.isFetching}
                onRetry={() => void groups.refetch()}
                variant='inline'
              />
            )}
            {access.blacklistedProviders.isPending && planned.length > 0 ? (
              <SettingsEmptyState variant='inline'>Loading items...</SettingsEmptyState>
            ) : planned.length === 0 ? (
              <SettingsEmptyState variant='inline'>No items yet</SettingsEmptyState>
            ) : (
              <div className={RESOURCE_LIST_STACK}>
                {planned.map((item) => {
                  const description = describe(item.key)
                  const parent = item.includedForKey && describe(item.includedForKey).label
                  const note = parent ? null : itemNote(item.key)
                  const actions = [
                    ...(grant && (grant.appliesEverywhere || grant.workspaceIds.length > 0)
                      ? [
                          {
                            label: 'Who has this',
                            onSelect: () =>
                              guard.guardBack(() =>
                                onViewItem(
                                  item.key,
                                  grant.appliesEverywhere ? null : grant.workspaceIds[0]
                                )
                              ),
                          },
                        ]
                      : []),
                    ...(parent
                      ? []
                      : [
                          {
                            label: 'Remove',
                            destructive: true,
                            onSelect: () =>
                              update({ items: draft.items.filter((key) => key !== item.key) }),
                          },
                        ]),
                  ]
                  return (
                    <SettingsResourceRow
                      key={item.key}
                      density='compact'
                      title={description.label}
                      description={
                        parent
                          ? `${description.kind} · Included for ${parent}`
                          : note
                            ? `${description.kind} · ${note}`
                            : description.kind
                      }
                      trailing={
                        actions.length > 0 ? (
                          <RowActionsMenu
                            label={`${description.label} actions`}
                            actions={actions}
                          />
                        ) : undefined
                      }
                    />
                  )
                })}
              </div>
            )}
          </div>
        </SettingsSection>

        {!forWorkspaces && (
          <>
            <SettingsSection
              label='Where'
              action={
                <ChipSwitch
                  aria-label='Where the grant applies'
                  size='compact'
                  options={WHERE_OPTIONS}
                  value={draft.everywhere ? 'everywhere' : 'workspaces'}
                  onChange={(value) => update({ everywhere: value === 'everywhere' })}
                />
              }
            >
              {draft.everywhere ? (
                <p className='text-small text-[var(--text-muted)]'>
                  Every workspace, and outside workspaces.
                </p>
              ) : (
                workspaceSelect
              )}
            </SettingsSection>

            <SettingsSection
              label={`People (${namedCount})`}
              action={
                grant?.personalUserId ? undefined : (
                  <Chip
                    variant='primary'
                    leftIcon={Plus}
                    onClick={() => {
                      setAddPeopleEndsAt(null)
                      setAddPeopleError(null)
                      setAddingPeople(true)
                    }}
                  >
                    Add
                  </Chip>
                )
              }
            >
              <div className='flex flex-col gap-3'>
                {!grant?.personalUserId &&
                  (directory.isSuccess || savedDirectoryGroup) &&
                  directoryGroups.length > 0 && (
                    <div className='flex items-center justify-between gap-3'>
                      <span className='text-sm text-[var(--text-body)]'>Directory group</span>
                      <ChipDropdown
                        aria-label='Directory group'
                        value={draft.directoryGroupId ?? ''}
                        onChange={(value) => update({ directoryGroupId: value || null })}
                        options={[
                          { value: '', label: 'None' },
                          ...directoryGroups.map((group) => ({
                            value: group.id,
                            label: `${group.displayName} (${group.memberCount})`,
                          })),
                        ]}
                        matchTriggerWidth={false}
                      />
                    </div>
                  )}
                {grant && (grant.memberCount > 0 || peopleSearch) && (
                  <ChipInput
                    icon={Search}
                    aria-label='Search people'
                    placeholder='Search people...'
                    value={peopleSearch}
                    onChange={(event) => setPeopleSearch(event.target.value)}
                  />
                )}
                {grantMembers.isError && !grantMembers.isFetchNextPageError ? (
                  <SettingsQueryErrorState
                    error={grantMembers.error}
                    fallback='Could not load people'
                    isRetrying={grantMembers.isFetching}
                    onRetry={() => void grantMembers.refetch()}
                    variant='inline'
                  />
                ) : grant && grantMembers.isPending ? (
                  <SettingsEmptyState variant='inline'>Loading people...</SettingsEmptyState>
                ) : people.length === 0 ? (
                  <SettingsEmptyState variant='inline'>
                    {peopleSearch ? `No people matching "${peopleSearch}"` : 'No people yet'}
                  </SettingsEmptyState>
                ) : (
                  <div className='-mx-2 flex flex-col gap-y-0.5'>
                    {people.map((person) => (
                      <MemberRow
                        key={person.userId}
                        name={person.name || person.email}
                        email={person.email}
                        image={person.image ?? null}
                        status={describeEnd(person.endsAt)}
                        menu={
                          <RowActionsMenu
                            label='Person actions'
                            actions={[
                              ...(grant
                                ? [
                                    {
                                      label: 'View access',
                                      onSelect: () =>
                                        guard.guardBack(() => onViewMember(person.userId)),
                                    },
                                  ]
                                : []),
                              {
                                label: 'Change end date',
                                onSelect: () => {
                                  updateMember.reset()
                                  setEndDateFor({ userId: person.userId, endsAt: person.endsAt })
                                },
                              },
                              {
                                label: 'Remove',
                                destructive: true,
                                onSelect: () => void handleRemovePerson(person.userId),
                              },
                            ]}
                          />
                        }
                      />
                    ))}
                  </div>
                )}
                {grant && (
                  <SettingsListPagination {...grantMembers} fallback='Could not load more people' />
                )}
              </div>
            </SettingsSection>
          </>
        )}
      </SettingsPanel>

      {pickerOpen && (
        <GrantItemPicker
          open
          onOpenChange={setPickerOpen}
          access={access}
          unavailableFeatures={groups.data?.unavailableFeatures ?? NO_FEATURES}
          selected={new Set(draft.items)}
          onChange={(selected) => update({ items: [...selected] })}
          blockedReason={blockedReason}
          isAlreadyAllowed={(key) => misplacedReason(key) === null && stateOf(key) === 'allowed'}
        />
      )}

      <AddMembersModal
        open={addingPeople}
        onOpenChange={setAddingPeople}
        organizationId={organizationId}
        existingMemberUserIds={new Set(people.map((person) => person.userId))}
        everyoneAddedLabel='Everyone in the organization is already on this grant.'
        onAdd={(members) => void handleAddPeople(members)}
        isAdding={addMembers.isPending}
        errorMessage={addPeopleError}
      >
        <ChipModalField type='custom' title='Access ends'>
          <EndDateField value={addPeopleEndsAt} onChange={setAddPeopleEndsAt} />
        </ChipModalField>
      </AddMembersModal>

      <ChipModal
        open={endDateFor !== null}
        onOpenChange={(open) => !open && setEndDateFor(null)}
        size='sm'
        srTitle='Change end date'
      >
        <ChipModalHeader onClose={() => setEndDateFor(null)}>Change end date</ChipModalHeader>
        <ChipModalBody>
          <ChipModalField type='custom' title='Access ends'>
            <EndDateField
              value={endDateFor?.endsAt ?? null}
              onChange={(endsAt) => setEndDateFor((current) => current && { ...current, endsAt })}
            />
          </ChipModalField>
          <ChipModalError>
            {endDateInvalid ? 'Pick today or a later date.' : updateMember.error?.message}
          </ChipModalError>
        </ChipModalBody>
        <ChipModalFooter
          onCancel={() => setEndDateFor(null)}
          primaryAction={{
            label: updateMember.isPending ? 'Saving...' : 'Save',
            onClick: () => void handleChangeEndDate(),
            disabled: updateMember.isPending || endDateInvalid,
          }}
        />
      </ChipModal>

      <ChipConfirmModal
        open={confirmDelete}
        onOpenChange={() => setConfirmDelete(false)}
        srTitle='Delete grant'
        title='Delete grant'
        text={[
          'Delete ',
          { text: grant?.name ?? '', bold: true },
          '? ',
          {
            text: forWorkspaces
              ? 'Its workspaces, and automated runs there, lose what it gives.'
              : 'Everyone on it loses what it gives.',
            error: true,
          },
          ' This cannot be undone.',
        ]}
        confirm={{
          label: 'Delete',
          onClick: () => void handleDelete(),
          pending: deleteGrant.isPending,
          pendingLabel: 'Deleting...',
        }}
      />
    </>
  )
}
