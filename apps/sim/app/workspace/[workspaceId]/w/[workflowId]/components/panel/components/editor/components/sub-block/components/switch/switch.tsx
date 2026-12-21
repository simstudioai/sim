import { Button, Label, Switch as UISwitch } from '@sim/emcn'
import { X } from '@sim/emcn/icons'
import { useShallow } from 'zustand/react/shallow'
import { resolveDeclaredDefault } from '@/lib/workflows/subblocks/defaults'
import { isSubBlockRequired } from '@/lib/workflows/tool-input/param-visibility'
import { useSubBlockValue } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/hooks/use-sub-block-value'
import type { SubBlockConfig } from '@/blocks/types'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'
import { useSubBlockStore } from '@/stores/workflows/subblock/store'
import { isNonEmpty } from '@/tools/merge-params'

const EMPTY_VALUES: Record<string, unknown> = {}

interface SwitchProps {
  blockId: string
  subBlockId: string
  title: string
  /** The field's declared default and requirement, read against the block's values. */
  config: Pick<SubBlockConfig, 'type' | 'value' | 'defaultValue' | 'hidden' | 'required'>
  /** The values a tool row's field reads; a canvas field reads its block's own values */
  contextValues?: Record<string, unknown>
  isPreview?: boolean
  previewValue?: boolean | string | null
  disabled?: boolean
}

/**
 * A boolean field. One with a declared default shows that default until it is set. One without
 * stays unset (`null`) until someone toggles it, so an update leaves the provider's value alone;
 * it reads "Not set" while unset and offers a reset once set.
 */
export function Switch({
  blockId,
  subBlockId,
  title,
  config,
  contextValues,
  isPreview = false,
  previewValue,
  disabled = false,
}: SwitchProps) {
  const [storeValue, setStoreValue] = useSubBlockValue<boolean | string | null>(blockId, subBlockId)
  const activeWorkflowId = useWorkflowRegistry((state) => state.activeWorkflowId)
  // Reduced to two primitives in the selector, so typing in another field does not re-render this.
  const [declaredDefault, required] = useSubBlockStore(
    useShallow((state) => {
      const values =
        contextValues ??
        (activeWorkflowId ? state.workflowValues[activeWorkflowId]?.[blockId] : undefined) ??
        EMPTY_VALUES
      return [
        resolveDeclaredDefault(config, values),
        isSubBlockRequired(config.required, values),
      ] as const
    })
  )

  const current = isPreview ? previewValue : storeValue
  // A missing value shows the declared default, which creation stores and the serializer fills
  // from a `value()`. On the canvas `''` runs as nothing, but a tool row loads a missing param as `''`.
  const inToolRow = contextValues !== undefined && !isPreview
  const missing = current === null || current === undefined || (inToolRow && current === '')
  const value = missing ? declaredDefault : current
  const resettable = declaredDefault === undefined && !required
  const isUnset = resettable && !isNonEmpty(current)

  const handleChange = (checked: boolean) => {
    if (!isPreview && !disabled) {
      setStoreValue(checked)
    }
  }

  return (
    <div className='flex items-center gap-x-3'>
      <UISwitch
        id={`${blockId}-${subBlockId}`}
        checked={value === true || value === 'true'}
        onCheckedChange={handleChange}
        disabled={isPreview || disabled}
      />
      <Label
        htmlFor={`${blockId}-${subBlockId}`}
        className='cursor-pointer font-sans text-sm leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-50'
      >
        {title}
      </Label>
      {isUnset && <span className='text-caption text-[var(--text-muted)]'>Not set</span>}
      {resettable && !isUnset && !isPreview && !disabled && (
        <Button
          type='button'
          variant='quiet'
          size='icon'
          mobileCompact
          className='ml-auto'
          aria-label={`Reset ${title} to not set`}
          onClick={() => setStoreValue(null)}
        >
          <X className='size-[14px]' />
        </Button>
      )}
    </div>
  )
}
