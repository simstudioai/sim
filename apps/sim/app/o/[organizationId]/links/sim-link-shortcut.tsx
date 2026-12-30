'use client'

import { type ReactNode, useState } from 'react'
import { Chip, type MenuAction, toast, useCopyToClipboard } from '@sim/emcn'
import { Check, Link, Plus } from '@sim/emcn/icons'
import { simLinkUrl } from '@/lib/navigation/paths'
import { suggestSimLinkName } from '@/lib/sim-links/validation'
import { SimLinkModal } from '@/app/o/[organizationId]/links/sim-link-modal'
import {
  useOpenSimLinkForm,
  useSimLinkOrganizationId,
} from '@/app/o/[organizationId]/links/sim-link-organization-provider'
import { copyWithToast } from '@/app/workspace/[workspaceId]/components/row-actions'
import { useSimLinksForUrl } from '@/hooks/queries/sim-links'

/** Create sim link waits for the lookup that would find this address's existing link. */
const LOOKUP_PENDING_REASON = 'Checking for existing link'

interface SimLinkCreator {
  /** Null where Sim links are off; render no shortcut then. */
  organizationId: string | null
  openCreate: () => void
  /** The new-link form while it is open, rendered inside the dialog that opened it. */
  modal: ReactNode
}

/**
 * A new-link form nested in the dialog that opens it, so it stacks above that dialog and keeps its
 * focus trap. Menus and popovers use the layout-hosted form (`useOpenSimLinkForm`) instead.
 */
function useNestedSimLinkCreator(url: string, title: string): SimLinkCreator {
  const organizationId = useSimLinkOrganizationId()
  const [open, setOpen] = useState(false)
  return {
    organizationId,
    openCreate: () => setOpen(true),
    modal:
      open && organizationId ? (
        <SimLinkModal
          organizationId={organizationId}
          initialUrl={url}
          initialName={suggestSimLinkName(title)}
          onClose={() => setOpen(false)}
        />
      ) : null,
  }
}

/** The first link that already opens `url`, and a copy of its address. */
function useExistingSimLink(organizationId: string, url: string, enabled = true) {
  const { data, isPending, isError } = useSimLinksForUrl(organizationId, url, enabled)
  const { copied, copy } = useCopyToClipboard()
  const existing = data?.at(0)
  const copyExisting = async () => {
    if (!existing) return
    if (!(await copy(simLinkUrl(window.location.origin, existing.name))))
      toast.error("Couldn't copy link")
  }
  return { existing, isPending, isError, copied, copyExisting }
}

interface SimLinkShortcutProps {
  organizationId: string
  url: string
  onCreate: () => void
}

/**
 * The Sim link row of an actions menu: copies the link that already opens this address, so a
 * menu never offers a duplicate, or offers to create one. It looks up when the menu opens, and
 * offers nothing when the lookup fails rather than risk a duplicate.
 */
export function useSimLinkMenuAction(
  url: string,
  title: string,
  enabled: boolean
): MenuAction | null {
  const organizationId = useSimLinkOrganizationId()
  const openSimLinkForm = useOpenSimLinkForm()
  const { existing, isPending, isError } = useExistingSimLink(organizationId ?? '', url, enabled)
  if (!organizationId || isError) return null
  if (existing) {
    return {
      id: 'sim-link',
      label: `Copy sim/${existing.name}`,
      icon: Link,
      onSelect: () => void copyWithToast(simLinkUrl(window.location.origin, existing.name), 'link'),
    }
  }
  return {
    id: 'sim-link',
    label: 'Create sim link',
    icon: Plus,
    disabled: isPending,
    disabledReason: LOOKUP_PENDING_REASON,
    onSelect: () => openSimLinkForm(url, title),
  }
}

function ShortcutChip({ organizationId, url, onCreate }: SimLinkShortcutProps) {
  const { existing, isPending, isError, copied, copyExisting } = useExistingSimLink(
    organizationId,
    url
  )
  if (isError) return null
  if (existing) {
    return (
      <Chip leftIcon={copied ? Check : Link} onClick={() => void copyExisting()}>
        {copied ? 'Copied' : `Copy sim/${existing.name}`}
      </Chip>
    )
  }
  return (
    <Chip
      leftIcon={Plus}
      disabled={isPending}
      disabledReason={LOOKUP_PENDING_REASON}
      onClick={onCreate}
    >
      Create sim link
    </Chip>
  )
}

interface SimLinkChipProps {
  url: string
  /** The title a new link's name is suggested from. */
  title: string
}

/** The same choice as a footer chip, for a dialog that already shows the address it shortens. */
export function SimLinkChip({ url, title }: SimLinkChipProps) {
  const { organizationId, openCreate, modal } = useNestedSimLinkCreator(url, title)
  if (!organizationId) return null
  return (
    <>
      <ShortcutChip organizationId={organizationId} url={url} onCreate={openCreate} />
      {modal}
    </>
  )
}
