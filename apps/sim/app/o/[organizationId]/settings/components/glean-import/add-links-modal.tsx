'use client'

import { useState } from 'react'
import {
  Badge,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalFooter,
  ChipModalHeader,
  OverflowText,
} from '@sim/emcn'
import { Loader } from '@sim/emcn/icons'
import { isApiClientError } from '@/lib/api/client/errors'
import {
  GLEAN_ORGANIZATION_MAX_CHANGED_ITEMS,
  type GleanOrganizationImport,
  type GleanOrganizationItem,
} from '@/lib/api/contracts/glean-import'
import { LinkTable } from '@/app/o/[organizationId]/settings/components/glean-import/link-table'
import {
  BLOCKED_TEXT,
  byProblem,
  countLinks,
  describeLinkReason,
  LISTING_ERROR_TEXT,
  OUTCOMES,
} from '@/app/o/[organizationId]/settings/components/glean-import/organization-copy'
import {
  useGleanOrganizationItems,
  useStartGleanOrganizationImport,
  type useStartGleanOrganizationListing,
} from '@/hooks/queries/glean-import'

interface AddLinksModalProps {
  organizationId: string
  state: GleanOrganizationImport
  /** Started by whoever opens this, and again by "Look again". */
  look: ReturnType<typeof useStartGleanOrganizationListing>
  onClose: () => void
}

/** The company's links that are not in Sim yet, to choose from before any is added. */
export function AddLinksModal({ organizationId, state, look, onClose }: AddLinksModalProps) {
  const { blocked, run, listing, listingError } = state
  const isLooking = look.isPending || (run?.action === 'listing' && run.status !== 'paused')
  const items = useGleanOrganizationItems(organizationId, isLooking ? null : listing)
  /** Here and not beside the list, which goes away as soon as the import it starts is there. */
  const start = useStartGleanOrganizationImport(organizationId)
  const lookAgain = {
    label: 'Look again',
    onClick: () => {
      start.reset()
      look.mutate()
    },
  }

  const body = () => {
    const isStarted = run !== null && start.isPending
    if (isLooking || isStarted || (listing !== null && items.isPending)) {
      return (
        <ChipModalBody>
          <p
            className='flex items-center gap-2 px-2 py-6 text-[var(--text-muted)] text-sm'
            role='status'
          >
            <Loader animate className='size-[14px]' />
            {isStarted ? 'Starting' : "Looking through your company's Glean links"}
          </p>
        </ChipModalBody>
      )
    }
    /** Someone else's, or one turned off while it looked. */
    if (blocked || run) {
      return (
        <ChipModalBody>
          <p className='text-pretty px-2 py-6 text-[var(--text-body)] text-sm'>
            {blocked
              ? BLOCKED_TEXT[blocked]
              : `${run?.startedBy?.name ?? 'Another admin'} is adding links now. Look again when that finishes.`}
          </p>
        </ChipModalBody>
      )
    }
    if (listing === null || !items.data) {
      return (
        <>
          <ChipModalBody>
            <ChipModalError>
              {look.error?.message ??
                (items.isError
                  ? "Couldn't load the links."
                  : LISTING_ERROR_TEXT[listingError ?? 'stalled'])}
            </ChipModalError>
          </ChipModalBody>
          <ChipModalFooter onCancel={onClose} primaryAction={lookAgain} />
        </>
      )
    }
    if (items.data.length === 0) {
      return (
        <ChipModalBody>
          <p className='px-2 py-6 text-[var(--text-body)] text-sm'>
            Nothing to add. Every link is already in Sim.
          </p>
        </ChipModalBody>
      )
    }
    return (
      <LinksToAdd
        key={listing}
        items={items.data}
        start={start}
        lookAgain={lookAgain}
        onConfirm={(changed) => start.mutate({ listing, items: changed }, { onSuccess: onClose })}
        onClose={onClose}
      />
    )
  }

  return (
    <ChipModal
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      dismissDisabled={start.isPending}
      srTitle='Add go links'
      size='lg'
    >
      <ChipModalHeader onClose={onClose} closeDisabled={start.isPending}>
        Add go links
      </ChipModalHeader>
      {body()}
    </ChipModal>
  )
}

interface LinksToAddProps {
  items: GleanOrganizationItem[]
  start: ReturnType<typeof useStartGleanOrganizationImport>
  lookAgain: { label: string; onClick: () => void }
  onConfirm: (changed: { id: string; selected: boolean }[]) => void
  onClose: () => void
}

function LinksToAdd({ items, start, lookAgain, onConfirm, onClose }: LinksToAddProps) {
  /** Only the ticks that differ from what an admin chose before. */
  const [changed, setChanged] = useState<ReadonlyMap<string, boolean>>(new Map())
  const isTicked = ({ id, selected }: GleanOrganizationItem) => changed.get(id) ?? selected
  const picked = items.filter((item) => item.problem === null && isTicked(item))
  const updates = picked.filter(({ isInSim }) => isInSim).length
  /** The links are not those the server has now: someone looked, or added some, since. */
  const isOutdated = isApiClientError(start.error) && start.error.status === 409

  const tick = (ids: string[], ticked: boolean) => {
    const before = new Map(items.map(({ id, selected }) => [id, selected]))
    const next = new Map(changed)
    for (const id of ids) {
      if (before.get(id) === ticked) next.delete(id)
      else next.set(id, ticked)
    }
    setChanged(next)
  }

  const isTooMany = changed.size > GLEAN_ORGANIZATION_MAX_CHANGED_ITEMS
  const verb = updates === 0 ? 'Add' : updates === picked.length ? 'Update' : 'Add or update'

  return (
    <>
      <ChipModalBody>
        <div className='flex flex-col gap-3 px-2'>
          <p className='text-pretty text-[var(--text-body)] text-sm'>
            Everyone in your organization can see and use these. Each link belongs to the person who
            made it, or to you if they aren't in Sim.
          </p>
          <LinkTable
            endLabel='Will belong to'
            onTick={tick}
            isReadOnly={start.isPending}
            rows={[...items].sort(byProblem).map((item) => {
              const { id, name, url, isInSim, owner, problem } = item
              /** With none, it is the admin's to be, or its owner's account is gone. */
              const ownerName = owner?.name ?? (isInSim ? 'No owner' : 'You')
              return {
                id,
                name,
                url,
                note: problem
                  ? describeLinkReason(problem.reason, problem.detail)
                  : isInSim
                    ? 'In Sim already. Glean has a newer version.'
                    : null,
                ownerName,
                end: problem ? (
                  <Badge variant={OUTCOMES[problem.reason].variant} size='sm'>
                    {OUTCOMES[problem.reason].label}
                  </Badge>
                ) : (
                  <OverflowText label={ownerName} />
                ),
                isTicked: problem ? null : isTicked(item),
              }
            })}
          />
        </div>
        <ChipModalError>
          {isOutdated
            ? 'The links have changed since you looked, so nothing was added. Look again to see them as they are now.'
            : isTooMany
              ? `Sim can save up to ${GLEAN_ORGANIZATION_MAX_CHANGED_ITEMS.toLocaleString()} changed ticks at once. Change fewer, add those links, then look again for the rest.`
              : start.error?.message}
        </ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onClose}
        cancelDisabled={start.isPending}
        primaryAction={
          isOutdated
            ? lookAgain
            : {
                label: start.isPending ? 'Starting...' : `${verb} ${countLinks(picked.length)}`,
                onClick: () => onConfirm([...changed].map(([id, selected]) => ({ id, selected }))),
                disabled: start.isPending || picked.length === 0 || isTooMany,
              }
        }
      />
    </>
  )
}
