/**
 * @vitest-environment jsdom
 */

import { act, useEffect } from 'react'
import type { PostHog } from 'posthog-js'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setPostHogClient } from '@/lib/posthog/client'
import { useReportBoundaryError } from '@/hooks/use-report-boundary-error'

const captureException = vi.fn()
const posthog = { captureException } as unknown as PostHog

function Boundary({ error }: { error: Error }) {
  useReportBoundaryError({ error, boundary: 'SettingsError' })
  return null
}

/** Publishes the client while mounted, as the root layout's `PostHogProvider` does. */
function RootLayout() {
  useEffect(() => {
    setPostHogClient(posthog)
    return () => setPostHogClient(null)
  }, [])
  return null
}

let root: Root

function render(node: React.ReactNode) {
  act(() => root.render(node))
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  root = createRoot(document.createElement('div'))
})

afterEach(() => {
  act(() => root.unmount())
  setPostHogClient(null)
  captureException.mockReset()
})

describe('useReportBoundaryError', () => {
  it('reports each new error with its digest and boundary', () => {
    setPostHogClient(posthog)
    const first = Object.assign(new Error('boom'), { digest: 'd1' })
    render(<Boundary error={first} />)
    const second = new Error('boom')
    render(<Boundary error={second} />)

    expect(captureException.mock.calls).toEqual([
      [first, { digest: 'd1', error_boundary: 'SettingsError' }],
      [second, { digest: undefined, error_boundary: 'SettingsError' }],
    ])
  })

  it('sends nothing without a consented client, and reports once analytics starts', () => {
    const error = new Error('boom')
    render(<Boundary error={error} />)
    expect(captureException).not.toHaveBeenCalled()

    act(() => setPostHogClient(posthog))
    expect(captureException).toHaveBeenCalledTimes(1)
  })

  it('does not report the same error again when the client is republished', () => {
    setPostHogClient(posthog)
    render(<Boundary error={new Error('boom')} />)
    act(() => setPostHogClient(null))
    act(() => setPostHogClient(posthog))

    expect(captureException).toHaveBeenCalledTimes(1)
  })

  it('reports a root-level crash whose fallback replaces the layout that published the client', () => {
    render(<RootLayout />)
    const error = new Error('root crash')
    render(<Boundary error={error} />)

    expect(captureException).toHaveBeenCalledTimes(1)
    expect(captureException).toHaveBeenCalledWith(error, {
      digest: undefined,
      error_boundary: 'SettingsError',
    })
  })
})
