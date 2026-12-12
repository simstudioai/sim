/** @vitest-environment jsdom */
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OAuthAppAllowlist } from '@/ee/access-control/components/oauth-app-allowlist'

describe('OAuth app allowlist editor', () => {
  let root: Root
  let container: HTMLDivElement
  let saved: string[] | null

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

  function Editor({ initial }: { initial: string[] }) {
    const [value, setValue] = useState<string[] | null>(initial)
    saved = value
    return (
      <OAuthAppAllowlist
        value={value}
        savedValue={initial}
        personalApiKeysAllowed
        onChange={setValue}
        disabled={false}
      />
    )
  }

  async function toggle(initial: string[], app: string) {
    await act(async () => root.render(<Editor initial={initial} />))
    const checkbox = container.querySelector<HTMLElement>(`[id$="-${app}"]`)
    if (!checkbox) throw new Error(`The ${app} checkbox did not render`)
    await act(async () => checkbox.click())
  }

  it.each([
    { initial: ['claude'], app: 'cursor', after: ['claude', 'cursor', 'command-line'] },
    { initial: ['claude', 'cursor', 'command-line'], app: 'command-line', after: ['claude'] },
    { initial: ['command-line', 'cursor'], app: 'cursor', after: ['command-line'] },
    { initial: ['claude'], app: 'command-line', after: ['claude', 'command-line'] },
  ])('toggling $app in $initial saves $after', async ({ initial, app, after }) => {
    await toggle(initial, app)
    expect(saved).toEqual(after)
  })

  it.each([
    { initial: ['claude'], app: 'claude' },
    { initial: ['cursor', 'command-line'], app: 'command-line' },
  ])('keeps $initial and says why instead of saving an empty list', async ({ initial, app }) => {
    await toggle(initial, app)
    expect(saved).toEqual(initial)
    expect(container.querySelector('[role="alert"]')).not.toBeNull()
  })
})
