import { describe, expect, it } from 'vitest'
import { CAPABILITY_RULES, type CapabilityRule } from '@/lib/permission-groups/capabilities'
import {
  DEFAULT_PERMISSION_GROUP_CONFIG,
  type PermissionGroupConfig,
} from '@/lib/permission-groups/fields'
import { OAUTH_APP_IDS, toOAuthAppOrigin } from '@/lib/permission-groups/oauth-apps'

function configWith(overrides: Partial<PermissionGroupConfig>): PermissionGroupConfig {
  return { ...DEFAULT_PERMISSION_GROUP_CONFIG, ...overrides }
}

describe('knowledge capability rules', () => {
  const create = CAPABILITY_RULES['knowledge.create']
  const upload = CAPABILITY_RULES['knowledge.upload']
  const connectors = CAPABILITY_RULES['knowledge.connectors']
  const exportRule = CAPABILITY_RULES['knowledge.export']

  it('withholds creation and upload from their own keys', () => {
    expect(create.deniedBy(configWith({ disableKnowledgeBaseCreation: true }))).toBe(true)
    expect(upload.deniedBy(configWith({ disableKnowledgeBaseFileUpload: true }))).toBe(true)
  })

  it('subsumes the module-wide key, since an operation declares only one capability', () => {
    const hidden = configWith({ hideKnowledgeBaseTab: true })
    expect(create.deniedBy(hidden)).toBe(true)
    expect(upload.deniedBy(hidden)).toBe(true)
  })

  it('reads the connector allow-list as a named set, with null meaning unrestricted', () => {
    expect(connectors.deniedBy(DEFAULT_PERMISSION_GROUP_CONFIG, 'confluence')).toBe(false)

    const narrowed = configWith({ allowedKnowledgeConnectors: ['google_drive'] })
    expect(connectors.deniedBy(narrowed, 'google_drive')).toBe(false)
    expect(connectors.deniedBy(narrowed, 'confluence')).toBe(true)
  })

  it('withholds every connector when the allow-list is emptied rather than cleared', () => {
    const emptied = configWith({ allowedKnowledgeConnectors: [] })
    expect(connectors.deniedBy(emptied, 'google_drive')).toBe(true)
  })

  it('withholds export when the module is hidden', () => {
    expect(exportRule.deniedBy(configWith({ hideKnowledgeBaseTab: true }))).toBe(true)
  })
})

describe('computer use capability rule', () => {
  const computerUse = CAPABILITY_RULES['computer_use.use']

  it('withholds computer use from its own key and from hiding Chat, which issues the actions', () => {
    expect(computerUse.deniedBy(DEFAULT_PERMISSION_GROUP_CONFIG)).toBe(false)
    expect(computerUse.deniedBy(configWith({ disableComputerUse: true }))).toBe(true)
    expect(computerUse.deniedBy(configWith({ hideCopilot: true }))).toBe(true)
  })
})

describe('workspace invitation capability rule', () => {
  const workspace = CAPABILITY_RULES['invitations.workspace']
  const send = CAPABILITY_RULES['invitations.send']

  it('lets a group that withholds invitations still invite when each one needs approval', () => {
    const approval = configWith({ disableInvitations: true, invitationApproval: 'required' })
    expect(workspace.deniedBy(approval)).toBe(false)
    expect(send.deniedBy(approval)).toBe(true)
  })

  it('withholds workspace invitations when they are withheld and need no approval', () => {
    expect(workspace.deniedBy(configWith({ disableInvitations: true }))).toBe(true)
    expect(workspace.deniedBy(configWith({ invitationApproval: 'required' }))).toBe(false)
  })
})

describe('OAuth app capability rule', () => {
  const client = CAPABILITY_RULES['oauth_apps.client']
  const claude = 'https://claude.ai/api/mcp/auth_callback'
  const commandLine = 'http://127.0.0.1:33418/callback'
  const cursorScheme = 'cursor://anysphere.cursor-mcp/oauth/callback'
  const cursorLoopback = 'http://localhost:8787/callback'
  const allowing = (allowedOAuthApps: string[]) => configWith({ allowedOAuthApps })

  it('allows every callback while nothing is restricted', () => {
    for (const uri of [claude, commandLine, cursorScheme, 'vscode://app/callback', 'not a url'])
      expect(client.deniedBy(DEFAULT_PERMISSION_GROUP_CONFIG, uri), uri).toBe(false)
  })

  it('allows a named app by its callback origin, never a look-alike, and none when empty', () => {
    expect(client.deniedBy(allowing(['claude']), claude)).toBe(false)
    expect(client.deniedBy(allowing(['claude']), 'https://claude.ai.evil.example/cb')).toBe(true)
    expect(client.deniedBy(allowing(['chatgpt']), claude)).toBe(true)
    expect(
      client.deniedBy(
        allowing(['chatgpt']),
        'https://chatgpt.com/connector_platform_oauth_redirect'
      )
    ).toBe(false)
    expect(client.deniedBy(allowing(['devin']), 'https://api.devin.ai/mcp/oauth/callback')).toBe(
      false
    )
    expect(client.deniedBy(allowing([]), claude)).toBe(true)
  })

  it('separates Cursor by its app link and cloud agents, never by a loopback port', () => {
    const commandLineOnly = allowing(['command-line'])
    expect(client.deniedBy(commandLineOnly, commandLine)).toBe(false)
    expect(client.deniedBy(commandLineOnly, cursorLoopback)).toBe(false)
    expect(client.deniedBy(commandLineOnly, cursorScheme)).toBe(true)
    expect(client.deniedBy(commandLineOnly, 'https://www.cursor.com/agents/mcp/oauth/cb')).toBe(
      true
    )
    const cursorOnly = allowing(['cursor'])
    expect(client.deniedBy(cursorOnly, cursorScheme)).toBe(false)
    expect(client.deniedBy(cursorOnly, 'https://www.cursor.com/agents/mcp/oauth/cb')).toBe(false)
    expect(client.deniedBy(cursorOnly, cursorLoopback)).toBe(true)
    expect(client.deniedBy(cursorOnly, commandLine)).toBe(true)
  })

  it('treats every address that reaches the member device as a command-line app', () => {
    for (const uri of [
      'https://127.0.0.2/callback',
      'https://127.1/callback',
      'https://0x7f.1/callback',
      'https://[0:0:0:0:0:ffff:127.0.0.3]/callback',
      'https://[::ffff:127.0.0.1]/callback',
      'https://localhost./callback',
      'http://app.localhost:3000/callback',
      'http://0.0.0.0:3000/callback',
      'http://[::1]/callback',
    ]) {
      expect(client.deniedBy(allowing(['claude']), uri), uri).toBe(true)
      expect(client.deniedBy(allowing(['command-line']), uri), uri).toBe(false)
    }
  })

  it('allows a custom app only from its exact HTTPS origin', () => {
    const custom = allowing(['https://partner.example'])
    expect(client.deniedBy(custom, 'https://partner.example/oauth/callback')).toBe(false)
    expect(client.deniedBy(custom, 'https://other.partner.example/callback')).toBe(true)
    expect(client.deniedBy(custom, 'http://partner.example/callback')).toBe(true)
    expect(client.deniedBy(custom, 'https://partner.example:8443/callback')).toBe(true)
  })

  it.each(['foo', '*.databricks.com'])('takes %s for no web address', (input) => {
    expect(toOAuthAppOrigin(input)).toBeNull()
  })

  it('refuses an unknown app link or an unreadable callback while restricted', () => {
    const everyNamedApp = allowing([...OAUTH_APP_IDS])
    expect(client.deniedBy(everyNamedApp, 'vscode://app/callback')).toBe(true)
    expect(client.deniedBy(everyNamedApp, 'not a url')).toBe(true)
  })
})

/**
 * The config keys a rule's decision actually reads. Evaluated against the unrestricted
 * config, where every key is off, `null`, or empty, so no `||` short-circuits past a key
 * and an allowlist is still read before it permits.
 */
function keysReadBy(rule: CapabilityRule): Set<string> {
  const reads = new Set<string>()
  const recording = new Proxy(DEFAULT_PERMISSION_GROUP_CONFIG, {
    get(target, key, receiver) {
      if (typeof key === 'string') reads.add(key)
      return Reflect.get(target, key, receiver)
    },
  })
  if (rule.kind === 'static') rule.deniedBy(recording)
  else rule.deniedBy(recording, 'parameter')
  return reads
}

describe('capability rule config keys', () => {
  it.each(Object.entries(CAPABILITY_RULES))(
    '%s declares exactly the keys its decision reads',
    (_capability, rule: CapabilityRule) => {
      expect(keysReadBy(rule)).toEqual(new Set(rule.configKeys))
    }
  )
})
