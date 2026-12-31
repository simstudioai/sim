import { describe, expect, it, vi } from 'vitest'

const { mockGetBlockDisplay } = vi.hoisted(() => ({ mockGetBlockDisplay: vi.fn() }))
vi.mock('@/blocks/display', () => ({ getBlockDisplay: mockGetBlockDisplay }))

import {
  isAccessControlAllowlistRow,
  isBlockTypeAccessControlExempt,
} from '@/lib/permission-groups/block-access'

interface FakeBlock {
  type?: string
  category?: 'blocks' | 'tools' | 'triggers'
  hideFromToolbar?: boolean
  sunset?: { status: 'legacy' | 'deprecated'; replacedBy?: string }
}

/**
 * Only `type`, `category` and `hideFromToolbar` are read from here: the
 * successor half of the decision comes from the generated map, so every id used
 * below is a real one whose real successor the assertion depends on.
 */
function registry(blocks: Record<string, FakeBlock>) {
  mockGetBlockDisplay.mockImplementation((type: string) =>
    blocks[type] ? { type, ...blocks[type] } : undefined
  )
}

describe('isBlockTypeAccessControlExempt', () => {
  it('exempts the universal entry point', () => {
    registry({})

    expect(isBlockTypeAccessControlExempt('start_trigger')).toBe(true)
  })

  /**
   * The bypass this closes: a legacy block is fully functional, so an allowlist
   * naming only the current version used to be satisfied by the retired one.
   */
  it('does not exempt a superseded block, which is judged as its successor', () => {
    registry({
      slack: { hideFromToolbar: true, sunset: { status: 'legacy', replacedBy: 'slack_v2' } },
      slack_v2: {},
    })

    expect(isBlockTypeAccessControlExempt('slack')).toBe(false)
  })

  it('exempts a hidden utility block that is not an integration', () => {
    registry({ thinking: { category: 'blocks', hideFromToolbar: true } })

    expect(isBlockTypeAccessControlExempt('thinking')).toBe(true)
  })

  /**
   * The bypass this closes: a live integration hidden from the toolbar used to
   * read as retired, so no allowlist could ever restrict it.
   */
  it('does not exempt a hidden integration that is still live', () => {
    registry({ instagram: { category: 'tools', hideFromToolbar: true } })

    expect(isBlockTypeAccessControlExempt('instagram')).toBe(false)
  })

  /**
   * The editor never offers `start_trigger` as an allowlist row, so a retired
   * entry point judged as its successor would be refused by every active
   * allowlist — breaking every saved workflow that still carries one.
   */
  it('exempts a retired entry point, whose successor is the universal one', () => {
    registry({
      starter: { hideFromToolbar: true, sunset: { status: 'legacy', replacedBy: 'start_trigger' } },
      manual_trigger: {
        hideFromToolbar: true,
        sunset: { status: 'legacy', replacedBy: 'start_trigger' },
      },
      start_trigger: {},
    })

    expect(isBlockTypeAccessControlExempt('starter')).toBe(true)
    expect(isBlockTypeAccessControlExempt('manual_trigger')).toBe(true)
  })
})

describe('isAccessControlAllowlistRow', () => {
  /**
   * The bug this closes: the editor renders only visible blocks but used to
   * materialize an allowlist from every non-exempt one. Unchecking `slack_v2`
   * on a previously-unrestricted group therefore wrote `slack` into the stored
   * list, and the runtime resolves `slack` to `slack_v2` — re-allowing exactly
   * the integration the admin had just denied.
   */
  it('is not a row for a superseded block, which has no row of its own', () => {
    registry({
      slack: { hideFromToolbar: true, sunset: { status: 'legacy', replacedBy: 'slack_v2' } },
      slack_v2: {},
    })

    expect(isAccessControlAllowlistRow('slack')).toBe(false)
    expect(isBlockTypeAccessControlExempt('slack')).toBe(false)
  })

  /** Exempt block types are decided by no row at all. */
  it('is not a row for an exempt block', () => {
    registry({ thinking: { category: 'blocks', hideFromToolbar: true }, start_trigger: {} })

    expect(isAccessControlAllowlistRow('thinking')).toBe(false)
    expect(isAccessControlAllowlistRow('start_trigger')).toBe(false)
  })

  it('is a row for a hidden integration that is still live', () => {
    registry({
      instagram: { category: 'tools', hideFromToolbar: true },
      spotify: { category: 'tools', hideFromToolbar: true },
    })

    expect(isAccessControlAllowlistRow('instagram')).toBe(true)
    expect(isAccessControlAllowlistRow('spotify')).toBe(true)
  })
})
