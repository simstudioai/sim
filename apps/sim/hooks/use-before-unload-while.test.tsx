/**
 * @vitest-environment jsdom
 */
import { act } from 'react'
import {
  identityBoundaryMock,
  identityBoundaryMockFns,
} from '@sim/testing/mocks/identity-boundary.mock'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/stores/identity-boundary', () => identityBoundaryMock)

import { useBeforeUnloadWhile } from '@/hooks/use-before-unload-while'

function Guard() {
  useBeforeUnloadWhile(true)
  return null
}

function leave(): boolean {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

describe('useBeforeUnloadWhile', () => {
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    root = createRoot(document.createElement('div'))
    act(() => root.render(<Guard />))
  })

  afterEach(() => {
    act(() => root.unmount())
  })

  it('asks before leaving while its work is unsaved', () => {
    identityBoundaryMockFns.mockIsSessionEndedElsewhere.mockReturnValue(false)
    expect(leave()).toBe(true)
  })

  it('lets the tab go once another tab ended the session, since nothing can be saved', () => {
    identityBoundaryMockFns.mockIsSessionEndedElsewhere.mockReturnValue(true)
    expect(leave()).toBe(false)
  })
})
