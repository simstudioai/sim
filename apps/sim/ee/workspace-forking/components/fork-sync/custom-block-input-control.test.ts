import { describe, expect, it } from 'vitest'
import {
  customBlockInputControl,
  isForkSyncConfigurableField,
} from '@/ee/workspace-forking/components/fork-sync/custom-block-input-control'

describe('customBlockInputControl', () => {
  it('refuses to offer a file input rather than rendering a text box for it', () => {
    // `file[]` is an upload on the canvas. A text box would write a plain string into a field
    // that expects file references — worse than not offering it, because it looks configured.
    expect(customBlockInputControl('file[]')).toBe('unsupported')
  })
})

describe('isForkSyncConfigurableField', () => {
  it('excludes a custom block’s file input from the Sync gate', () => {
    // The modal renders it disabled, so a REQUIRED one could never be satisfied: Sync would
    // stay off forever while the hint told the user to set it in a workflow they can only
    // reach by syncing. The sync no longer clears the field, so skipping the gate is safe.
    expect(isForkSyncConfigurableField({ parentKind: 'custom-block', fieldType: 'file[]' })).toBe(
      false
    )
  })
})
