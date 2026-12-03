/**
 * @vitest-environment node
 */
import type { BrowserImportError } from '@sim/desktop-bridge'
import { describe, expect, it } from 'vitest'
import { importErrorMessage } from '@/components/browser-import/browser-import-dialog'

describe('importErrorMessage', () => {
  it('names an error from a newer desktop shell as an unknown failure', () => {
    const fromNewerShell = 'quarantined-profile' as BrowserImportError

    expect(importErrorMessage(fromNewerShell)).toBe(importErrorMessage('unknown'))
  })

  it('never answers with an inherited object property', () => {
    expect(importErrorMessage('constructor' as BrowserImportError)).toBe(
      importErrorMessage('unknown')
    )
  })
})
