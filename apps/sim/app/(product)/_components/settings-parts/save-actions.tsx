'use client'

import { Button } from '@sim/emcn/button'
import { Tooltip } from '@sim/emcn/tooltip'

interface SaveActionsProps {
  dirty: boolean
  saving?: boolean
  /** Nothing to do with the edit itself: a choice still owed, or a value that cannot be sent. */
  blocked?: boolean
  /** Why Save is blocked, for a reason the page does not already show. */
  blockedReason?: string
  onSave: () => void
  onDiscard: () => void
}

/**
 * The one way an explicit edit is committed, top right in the page's or sub-view's header: Discard
 * while something is unsaved, then Save, quiet like the header's other buttons and in their row
 * (decision of 2026-12-17). Save stays visible but disabled while nothing has changed.
 */
export function SaveActions({
  dirty,
  saving = false,
  blocked = false,
  blockedReason,
  onSave,
  onDiscard,
}: SaveActionsProps) {
  return (
    <>
      {dirty && (
        <Button iconLeft='I105' disabled={saving} onClick={onDiscard}>
          Discard
        </Button>
      )}
      <Tooltip label={blockedReason ?? ''} enabled={Boolean(blockedReason)}>
        <span>
          <Button
            iconLeft='I072'
            disabled={!dirty || saving || blocked || Boolean(blockedReason)}
            onClick={onSave}
          >
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </span>
      </Tooltip>
    </>
  )
}
