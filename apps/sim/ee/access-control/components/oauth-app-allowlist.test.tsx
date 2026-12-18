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

  const everyCommandLineAppBut = (app: string) =>
    [
      'claude-code',
      'codex',
      'sim-cli',
      'gemini-cli',
      'copilot-cli',
      'opencode',
      'kiro-cli',
      'devin-cli',
      'command-line-other',
    ].filter((id) => id !== app)

  it.each([
    { initial: ['claude'], app: 'cursor', after: ['claude', 'cursor'] },
    {
      initial: ['claude', 'cursor', 'command-line'],
      app: 'command-line',
      after: ['claude', 'cursor'],
    },
    { initial: ['command-line', 'cursor'], app: 'cursor', after: ['command-line'] },
    { initial: ['claude'], app: 'command-line', after: ['claude', 'command-line'] },
    {
      initial: ['claude', 'command-line'],
      app: 'kiro-cli',
      after: ['claude', ...everyCommandLineAppBut('kiro-cli')],
    },
    { initial: ['claude', 'codex'], app: 'claude-code', after: ['claude', 'claude-code', 'codex'] },
    { initial: ['claude', 'codex', 'kiro-cli'], app: 'codex', after: ['claude', 'kiro-cli'] },
    { initial: ['claude', 'codex'], app: 'command-line', after: ['claude', 'command-line'] },
    {
      initial: ['claude', ...everyCommandLineAppBut('devin-cli')],
      app: 'devin-cli',
      after: ['claude', ...everyCommandLineAppBut('')],
    },
    {
      initial: ['claude', ...everyCommandLineAppBut('')],
      app: 'command-line',
      after: ['claude', 'command-line'],
    },
    {
      initial: ['claude', 'command-line', 'codex'],
      app: 'command-line',
      after: ['claude'],
    },
  ])('toggling $app in $initial saves $after', async ({ initial, app, after }) => {
    await toggle(initial, app)
    expect(saved).toEqual(after)
  })

  it.each([
    { initial: ['claude'], app: 'claude' },
    { initial: ['command-line'], app: 'command-line' },
    { initial: ['codex'], app: 'codex' },
  ])('keeps $initial and says why instead of saving an empty list', async ({ initial, app }) => {
    await toggle(initial, app)
    expect(saved).toEqual(initial)
    expect(container.querySelector('[role="alert"]')).not.toBeNull()
  })

  it('draws every command-line app checked one by one as a partial group, and keeps their ids', async () => {
    const everyApp = ['claude', ...everyCommandLineAppBut('')]
    await act(async () => root.render(<Editor initial={everyApp} />))
    const group = container.querySelector<HTMLElement>('[id$="-command-line"]')
    expect(group?.getAttribute('aria-checked')).toBe('mixed')
    expect(saved).toEqual(everyApp)
  })

  it('shows a saved command-line list as every command-line app without rewriting it', async () => {
    await act(async () => root.render(<Editor initial={['claude', 'command-line']} />))
    const kiro = container.querySelector<HTMLElement>('[id$="-kiro-cli"]')
    expect(kiro?.getAttribute('aria-checked')).toBe('true')
    expect(saved).toEqual(['claude', 'command-line'])
  })
})
