'use client'

import type { ReactNode } from 'react'
import { Button } from '@sim/emcn/button'
import { CopyButton } from '@sim/emcn/button/copy-button'
import { Icon } from '@sim/emcn/icon'
import { Tooltip } from '@sim/emcn/tooltip'
import type { SubBlockConfig } from '@/app/(product)/_lib/data/workflow-editor'
import { FieldLabelRow } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/editor/field-label-row/field-label-row'
import type { CanonicalToggle } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/editor/sub-block/sub-block'
import styles from '@/app/(product)/workspace/[workspaceId]/workflows/_components/editor/sub-block/sub-block.module.css'

interface SubBlockLabelProps {
  config: SubBlockConfig
  isValidJson: boolean
  required: boolean
  isPreview: boolean
  canonicalToggle?: CanonicalToggle
  canonicalToggleDisabled: boolean
  /** A webhook URL the row offers to copy. */
  copyValue?: string
  labelSuffix?: ReactNode
  /** The selected table or knowledge base, opened in a new tab. */
  linkedResource?: { label: string; onOpen: () => void }
}

/**
 * A sub-block's label row: title, required mark and JSON validity on the start; copy, linked
 * resource and the basic/advanced swap at the end.
 */
export function SubBlockLabel({
  config,
  isValidJson,
  required,
  isPreview,
  canonicalToggle,
  canonicalToggleDisabled,
  copyValue,
  labelSuffix,
  linkedResource,
}: SubBlockLabelProps) {
  if (config.type === 'switch' || !config.title) return null
  return (
    <FieldLabelRow
      label={
        <>
          {config.title}
          {required && <span aria-label='required'> *</span>}
          {labelSuffix}
          {config.type === 'code' && config.language === 'json' && !isValidJson && (
            <Tooltip label='Invalid JSON'>
              <span className={styles.invalid} role='img' aria-label='Invalid JSON'>
                <Icon name='warning-circle' />
              </span>
            </Tooltip>
          )}
        </>
      }
      actions={
        <>
          {copyValue && !isPreview && <CopyButton label='Copy value' text={copyValue} />}
          {linkedResource && !isPreview && (
            <Button
              label={linkedResource.label}
              iconLeft='I030'
              size='sm'
              onClick={linkedResource.onOpen}
            />
          )}
          {canonicalToggle && !isPreview && (
            <Button
              label={
                canonicalToggle.mode === 'advanced' ? 'Switch to selector' : 'Switch to manual ID'
              }
              iconLeft='switch'
              size='sm'
              disabled={canonicalToggleDisabled}
              onClick={canonicalToggle.onToggle}
            />
          )}
        </>
      }
    />
  )
}
