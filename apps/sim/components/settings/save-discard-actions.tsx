import { BUSY_DISABLED_REASON } from '@sim/emcn'
import type { SettingsAction } from '@/components/settings/settings-header'

export interface SaveDiscardActionsConfig {
  dirty: boolean
  saving: boolean
  onSave: () => void
  onDiscard: () => void
  saveDisabled?: boolean
  /** Labels the primary action `Create` / `Creating…` instead of `Save` / `Saving…`. */
  creating?: boolean
  /** Explains a `saveDisabled` Save on hover — Save is always visible, so a blocked one should say why. */
  saveDisabledReason?: string
}

/**
 * The canonical Save/Discard header actions for any editable surface.
 *
 * Save is always rendered — every editable surface announces its primary action
 * in the same place, and a create form is never a page with no visible way to
 * commit it — and is disabled until there is something to save. Discard only
 * appears once there is something to discard.
 */
export function saveDiscardActions({
  dirty,
  saving,
  onSave,
  onDiscard,
  saveDisabled = false,
  creating = false,
  saveDisabledReason,
}: SaveDiscardActionsConfig): SettingsAction[] {
  return [
    ...(dirty
      ? [
          {
            id: 'discard' as const,
            label: 'Discard',
            onSelect: onDiscard,
            disabled: saving,
            disabledReason: BUSY_DISABLED_REASON,
          },
        ]
      : []),
    {
      id: 'save',
      label: creating ? (saving ? 'Creating…' : 'Create') : saving ? 'Saving…' : 'Save',
      variant: 'primary',
      onSelect: onSave,
      disabled: saving || saveDisabled || !dirty,
      disabledReason: saveDisabledReason,
    },
  ]
}
