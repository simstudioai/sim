/** @vitest-environment jsdom */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OAUTH_APP_IDS, OAUTH_APPS } from '@/lib/permission-groups/oauth-apps'
import { SearchMcpConnection } from '@/app/o/[organizationId]/settings/components/search-mcp-connection'

const ENDPOINT = 'https://sim.fixture.test/api/mcp/search/organizations/org-1'

describe('Search MCP client connection', () => {
  let root: Root
  let container: HTMLDivElement
  const writeText = vi.fn().mockResolvedValue(undefined)

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    writeText.mockReset().mockResolvedValue(undefined)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  async function render(endpoint = ENDPOINT, allowedApps: string[] | null = null) {
    await act(async () =>
      root.render(<SearchMcpConnection endpoint={endpoint} allowedApps={allowedApps} />)
    )
  }

  async function offeredClients() {
    const trigger = container.querySelector<HTMLButtonElement>('[aria-label^="MCP app: "]')
    if (!trigger) throw new Error('The app picker did not render')
    await act(async () => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    return Array.from(document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')).map(
      (element) => element.textContent?.trim()
    )
  }

  async function selectClient(label: string) {
    const trigger = container.querySelector<HTMLButtonElement>('[aria-label^="MCP app: "]')!
    await act(async () => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    const item = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')).find(
      (element) => element.textContent?.trim() === label
    )
    expect(item, `Expected the ${label} client`).toBeDefined()
    await act(async () => item!.click())
    expect(trigger.getAttribute('aria-label')).toBe(`MCP app: ${label}`)
  }

  async function copyConfiguration() {
    const button = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (element) =>
        /^Copy (configuration|command|MCP server URL)$/.test(
          element.getAttribute('aria-label') ?? element.textContent?.trim() ?? ''
        )
    )
    expect(button).toBeDefined()
    await act(async () => button!.click())
    return writeText.mock.lastCall?.[0] as string
  }

  it('quotes a shell metacharacter in the copied endpoint as a literal', async () => {
    await render("https://sim.fixture.test/api/mcp/search/organizations/org'$(example)")
    await selectClient('Claude Code')
    expect(await copyConfiguration()).toBe(
      "claude mcp add --transport http sim-search 'https://sim.fixture.test/api/mcp/search/organizations/org'\\''$(example)'"
    )
  })

  it.each([
    { allowed: ['devin', 'https://adb-1.7.databricks.azure.us'], offered: ['Devin', 'Databricks'] },
    { allowed: ['devin', 'https://notdatabricks.com'], offered: ['Devin', 'Other'] },
    { allowed: ['devin', 'https://claude.ai'], offered: ['Claude', 'Devin'] },
    {
      allowed: ['command-line', 'https://www.cursor.com'],
      offered: [
        'Codex',
        'Claude Code',
        'Gemini CLI',
        'GitHub Copilot CLI',
        'OpenCode',
        'Kiro CLI',
        'Devin CLI',
        'Other',
      ],
    },
    {
      allowed: ['cursor', 'command-line'],
      offered: [
        'Codex',
        'Claude Code',
        'Cursor',
        'Gemini CLI',
        'GitHub Copilot CLI',
        'OpenCode',
        'Kiro CLI',
        'Devin CLI',
      ],
    },
    {
      allowed: ['claude', 'chatgpt', 'devin', 'command-line', 'https://acme.cloud.databricks.com'],
      offered: [
        'Claude',
        'ChatGPT',
        'Codex',
        'Claude Code',
        'Gemini CLI',
        'GitHub Copilot CLI',
        'OpenCode',
        'Kiro CLI',
        'Devin',
        'Devin CLI',
        'Databricks',
      ],
    },
  ])('offers $offered when the organization allows $allowed', async ({ allowed, offered }) => {
    await render(ENDPOINT, allowed)
    expect(await offeredClients()).toEqual(offered)
  })

  it.each(
    OAUTH_APP_IDS.filter(
      (id) => !['command-line', 'command-line-other', 'sim-cli', 'kiro'].includes(id)
    )
  )('offers %s to an organization that allows it by name', async (id) => {
    await render(ENDPOINT, [id])
    expect(await offeredClients()).toContain(OAUTH_APPS[id].label)
  })

  it('offers only the command-line apps the organization allows by name', async () => {
    await render(ENDPOINT, ['claude-code', 'kiro'])
    expect(await offeredClients()).toEqual(['Claude Code', 'Kiro CLI'])
  })

  it('starts on an allowed app when Claude is not one', async () => {
    await render(ENDPOINT, ['devin'])
    expect(container.querySelector('[aria-label="MCP app: Devin"]')).not.toBeNull()
  })

  it('renders without a picker when the organization allows none of these apps', async () => {
    const picker = () => container.querySelector('[aria-label^="MCP app: "]')
    await render(ENDPOINT, ['claude'])
    expect(picker()).not.toBeNull()
    await render(ENDPOINT, ['command-line-other'])
    expect(picker()).toBeNull()
  })
})
