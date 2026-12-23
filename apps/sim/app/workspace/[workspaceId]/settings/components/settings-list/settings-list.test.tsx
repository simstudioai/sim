/**
 * @vitest-environment jsdom
 */
import { act } from 'react'
import { emcnMock } from '@sim/testing/mocks/emcn.mock'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@sim/emcn', () => ({
  ...emcnMock,
  EmptyLine: () => <p data-testid='empty-line' />,
  sectionItemsClass: () => '',
}))
vi.mock(
  '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section',
  () => ({
    SettingsSectionHeader: () => null,
  })
)

import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list/settings-list'

let container: HTMLDivElement
let root: Root

function render(rows: number) {
  act(() =>
    root.render(
      <SettingsList empty='No keys yet' status={<div data-testid='load-notice' />}>
        {Array.from({ length: rows }, (_, index) => (
          <li key={index} data-testid='row' />
        ))}
      </SettingsList>
    )
  )
  const count = (id: string) => container.querySelectorAll(`[data-testid="${id}"]`).length
  return { notices: count('load-notice'), rows: count('row'), empty: count('empty-line') }
}

beforeEach(() => {
  container = document.createElement('div')
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
})

describe('SettingsList with a failed read', () => {
  it('keeps the rows still on screen below the notice', () => {
    expect(render(2)).toEqual({ notices: 1, rows: 2, empty: 0 })
  })

  it('never says the list is empty beside the notice', () => {
    expect(render(0)).toEqual({ notices: 1, rows: 0, empty: 0 })
  })
})
