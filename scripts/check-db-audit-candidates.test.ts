import { describe, expect, it } from 'vitest'
import { mayReferencePendingTable } from './check-pending-drop-tables'

describe('database audit candidate scans', () => {
  it('finds renamed pending-table imports', () => {
    expect(
      mayReferencePendingTable(
        "import { organization as org } from '@sim/db/schema'",
        new Set(['organization'])
      )
    ).toBe(true)
  })

  it('decodes escaped schema module literals', () => {
    expect(
      mayReferencePendingTable(
        String.raw`const organization = require('@sim/db/sch\u0065ma')`,
        new Set(['organization'])
      )
    ).toBe(true)
  })
})
