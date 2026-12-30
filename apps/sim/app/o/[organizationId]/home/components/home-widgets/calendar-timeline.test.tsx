/** @vitest-environment jsdom */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CalendarTimeline } from '@/app/o/[organizationId]/home/components/home-widgets/calendar-timeline'

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

it('places the last hour of a 25-hour fall-back day on its own rows', async () => {
  await act(async () =>
    root.render(
      <CalendarTimeline
        timeZone='America/New_York'
        now={Date.parse('2026-10-01T00:00:00.000Z')}
        calendar={{
          window: { startAt: '2026-11-01T04:00:00.000Z', endAt: '2026-11-02T05:00:00.000Z' },
          events: [
            {
              id: 'late',
              credentialId: 'cred-1',
              title: 'Late call',
              startAt: '2026-11-02T04:00:00.000Z',
              endAt: '2026-11-02T04:30:00.000Z',
              allDay: false,
            },
          ],
          accounts: [],
        }}
      />
    )
  )
  expect(container.querySelector<HTMLElement>('article')?.style.gridRow).toBe('1441 / span 30')
  const rail = container.querySelector<HTMLElement>('[data-rail]')
  expect(rail?.style.gridTemplateRows).toBe('repeat(1500, 1px)')
})
