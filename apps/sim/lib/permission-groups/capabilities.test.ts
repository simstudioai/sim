import { describe, expect, it } from 'vitest'
import { CAPABILITY_RULES, type CapabilityRule } from '@/lib/permission-groups/capabilities'
import {
  DEFAULT_PERMISSION_GROUP_CONFIG,
  type PermissionGroupConfig,
} from '@/lib/permission-groups/fields'
import {
  COMMAND_LINE_APP_IDS,
  OAUTH_APP_IDS,
  OAUTH_APPS,
  oauthAppOf,
  toOAuthAppOrigin,
} from '@/lib/permission-groups/oauth-apps'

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

describe('Search source capability rule', () => {
  const sources = CAPABILITY_RULES['search.sources']

  it('never withholds an indexed-only connector, which no list or grant can name', () => {
    const none = configWith({ allowedSearchSources: [] })
    expect(sources.deniedBy(none, 'google_drive')).toBe(true)
    expect(sources.deniedBy(none, 'hubspot_indexed')).toBe(false)
  })
})

describe('OAuth app capability rule', () => {
  const client = CAPABILITY_RULES['oauth_apps.client']
  const claude = 'https://claude.ai/api/mcp/auth_callback'
  const commandLine = 'http://127.0.0.1:33418/callback'
  const cursorScheme = 'cursor://anysphere.cursor-mcp/oauth/callback'
  const cursorLoopback = 'http://localhost:8787/callback'
  const allowing = (allowedOAuthApps: string[]) => configWith({ allowedOAuthApps })
  const denied = (
    config: PermissionGroupConfig,
    redirectUri: string,
    clientName: string | null = null,
    clientId: string | null = 'dynamically-registered'
  ) => client.deniedBy(config, { redirectUri, clientId, clientName })

  it('allows every callback while nothing is restricted', () => {
    for (const uri of [claude, commandLine, cursorScheme, 'vscode://app/callback', 'not a url'])
      expect(denied(DEFAULT_PERMISSION_GROUP_CONFIG, uri), uri).toBe(false)
  })

  it('allows a named app by its callback origin, never a look-alike, and none when empty', () => {
    expect(denied(allowing(['claude']), claude)).toBe(false)
    expect(denied(allowing(['claude']), 'https://claude.ai.evil.example/cb')).toBe(true)
    expect(denied(allowing(['chatgpt']), claude)).toBe(true)
    expect(
      denied(allowing(['chatgpt']), 'https://chatgpt.com/connector_platform_oauth_redirect')
    ).toBe(false)
    expect(denied(allowing(['devin']), 'https://api.devin.ai/mcp/oauth/callback')).toBe(false)
    expect(denied(allowing([]), claude)).toBe(true)
  })

  it('ignores the registered name for a web callback', () => {
    expect(denied(allowing(['claude-code']), claude, 'Claude Code (sim)')).toBe(true)
    expect(denied(allowing(['claude']), claude, 'kiro')).toBe(false)
  })

  it('separates Cursor by its app link and cloud agents, and its loopback by its name', () => {
    const commandLineOnly = allowing(['command-line'])
    expect(denied(commandLineOnly, commandLine)).toBe(false)
    expect(denied(commandLineOnly, cursorLoopback, 'Cursor')).toBe(false)
    expect(denied(commandLineOnly, cursorScheme)).toBe(true)
    expect(denied(commandLineOnly, 'https://www.cursor.com/agents/mcp/oauth/cb')).toBe(true)
    const cursorOnly = allowing(['cursor'])
    expect(denied(cursorOnly, cursorScheme, 'Cursor')).toBe(false)
    expect(denied(cursorOnly, 'https://www.cursor.com/agents/mcp/oauth/cb', 'Cursor')).toBe(false)
    expect(denied(cursorOnly, cursorLoopback, 'Cursor')).toBe(false)
    expect(denied(cursorOnly, cursorLoopback, 'kiro')).toBe(true)
    expect(denied(cursorOnly, commandLine)).toBe(true)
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
      expect(denied(allowing(['claude']), uri, 'codex'), uri).toBe(true)
      expect(denied(allowing(['command-line']), uri, 'codex'), uri).toBe(false)
      expect(denied(allowing(['codex']), uri, 'codex'), uri).toBe(false)
    }
  })

  it.each([
    [
      'claude-code',
      ['Claude Code (sim)', 'claude code (plugin:sim:sim)', 'Claude Code (claude-code)'],
    ],
    ['codex', ['Codex', 'codex']],
    ['gemini-cli', ['Gemini CLI MCP Client']],
    ['copilot-cli', ['GitHub Copilot CLI']],
    ['opencode', ['opencode', 'OpenCode']],
    ['kiro-cli', ['Kiro', '  kiro  ']],
    ['devin-cli', ['Devin CLI']],
  ])('allows %s on the member device only by the names it registers', (id, names) => {
    for (const name of names) {
      expect(denied(allowing([id]), commandLine, name), name).toBe(false)
      expect(denied(allowing(['command-line-other']), commandLine, name), name).toBe(true)
      for (const other of ['claude-code', 'codex', 'kiro-cli'].filter((app) => app !== id))
        expect(denied(allowing([other]), commandLine, name), `${name} as ${other}`).toBe(true)
    }
  })

  it.each([
    ['an unnamed app', null],
    ['an empty name', '   '],
    ['an app not named here', 'cline'],
    ['a name containing another app’s', 'not codex'],
    ['a name extending another app’s', 'codex helper'],
    ['a Claude Code name with no server', 'Claude Code'],
    ['a look-alike of another app', 'сodex'],
  ])('takes %s for another command-line app', (_case, name) => {
    expect(denied(allowing(['command-line-other']), commandLine, name)).toBe(false)
    expect(denied(allowing(['codex', 'claude-code']), commandLine, name)).toBe(true)
  })

  it('allows the Sim CLI only as the client Sim seeds, never by its name', () => {
    expect(denied(allowing(['sim-cli']), commandLine, 'Sim CLI', 'sim-cli')).toBe(false)
    expect(denied(allowing(['sim-cli']), commandLine, null, 'sim-cli')).toBe(false)
    expect(denied(allowing(['command-line-other']), commandLine, 'Sim CLI', 'sim-cli')).toBe(true)
    expect(denied(allowing(['sim-cli']), commandLine, 'Sim CLI')).toBe(true)
    expect(denied(allowing(['command-line-other']), commandLine, 'Sim CLI')).toBe(false)
  })

  it('pins which clients each app claims on the member device', () => {
    // A change here re-scopes every saved 'command-line-other'; see COMMAND_LINE_APP_IDS.
    expect(
      OAUTH_APP_IDS.filter((id) => OAUTH_APPS[id].clientNames || OAUTH_APPS[id].clientId).map(
        (id) => [id, OAUTH_APPS[id].clientNames, OAUTH_APPS[id].clientId]
      )
    ).toEqual([
      ['cursor', { exact: ['cursor'] }, undefined],
      [
        'vscode',
        { exact: ['visual studio code', 'visual studio code - insiders', 'code - oss'] },
        undefined,
      ],
      ['grok', { exact: ['grok'] }, undefined],
      ['claude-code', { prefix: ['claude code ('] }, undefined],
      ['codex', { exact: ['codex'] }, undefined],
      ['sim-cli', undefined, 'sim-cli'],
      ['gemini-cli', { exact: ['gemini cli mcp client'] }, undefined],
      ['copilot-cli', { exact: ['github copilot cli'] }, undefined],
      ['opencode', { exact: ['opencode'] }, undefined],
      ['kiro-cli', { exact: ['kiro'] }, undefined],
      ['devin-cli', { exact: ['devin cli'] }, undefined],
    ])
  })

  it('leaves a device client named after Cursor, VS Code or Grok to that app, never to "other"', () => {
    const everyCommandLineApp = allowing([...COMMAND_LINE_APP_IDS])
    for (const [name, app] of [
      ['Cursor', 'cursor'],
      ['Visual Studio Code', 'vscode'],
      ['Grok', 'grok'],
    ]) {
      expect(denied(allowing(['command-line-other']), commandLine, name), name).toBe(true)
      expect(denied(everyCommandLineApp, commandLine, name), name).toBe(true)
      expect(denied(allowing([app]), commandLine, name), name).toBe(false)
      expect(denied(allowing(['command-line']), commandLine, name), name).toBe(false)
    }
    expect(denied(everyCommandLineApp, commandLine, 'cline')).toBe(false)
  })

  it('allows every command-line app with the whole group, as before', () => {
    for (const name of [null, 'kiro', 'Claude Code (sim)', 'Cursor', 'anything'])
      expect(denied(allowing(['command-line']), commandLine, name), String(name)).toBe(false)
  })

  it('allows a custom app only from its exact HTTPS origin', () => {
    const custom = allowing(['https://partner.example'])
    expect(denied(custom, 'https://partner.example/oauth/callback')).toBe(false)
    expect(denied(custom, 'https://other.partner.example/callback')).toBe(true)
    expect(denied(custom, 'http://partner.example/callback')).toBe(true)
    expect(denied(custom, 'https://partner.example:8443/callback')).toBe(true)
  })

  it.each(['foo', '*.databricks.com'])('takes %s for no web address', (input) => {
    expect(toOAuthAppOrigin(input)).toBeNull()
  })

  it('refuses an unknown app link or an unreadable callback while restricted', () => {
    const everyNamedApp = allowing([...OAUTH_APP_IDS])
    expect(denied(everyNamedApp, 'vscode://app/callback')).toBe(true)
    expect(denied(everyNamedApp, 'not a url')).toBe(true)
  })
})

describe('OAuth app a client belongs to', () => {
  const device = ['http://127.0.0.1:51881/oauth/callback']
  const appOf = (name: string | null, redirectUris: string[], clientId = 'registered') =>
    oauthAppOf({ clientId, name, redirectUris }).key

  it.each([
    ['two Kiro installs', 'kiro', device, 'kiro-cli'],
    ['a Claude Code install per server', 'Claude Code (sim-search)', device, 'claude-code'],
    ['an unknown device app', 'cline', device, 'command-line-other'],
    ['a device app named after Cursor', 'Cursor', device, 'cursor'],
    [
      'a web app by its callback',
      'Anything',
      ['https://claude.ai/api/mcp/auth_callback'],
      'claude',
    ],
    [
      'Cursor by its app link beside its device callback',
      'cursor',
      ['cursor://anysphere.cursor-mcp/oauth/callback', 'http://localhost:8787/callback'],
      'cursor',
    ],
    [
      'an unknown web app by its origin',
      'Partner',
      ['https://partner.example/cb'],
      'https://partner.example',
    ],
    ['an unknown app link by its scheme', '  Odd App ', ['odd://callback'], 'scheme:odd:'],
    ['another name on the same app link with it', 'Renamed', ['odd://other'], 'scheme:odd:'],
    ['a client with no readable callback by itself', 'Odd App', ['not a url'], 'client:registered'],
  ])('groups %s', (_case, name, redirectUris, key) => {
    expect(appOf(name, redirectUris)).toBe(key)
  })

  it('groups the Sim CLI by its seeded client, and a look-alike with other device apps', () => {
    expect(appOf('Sim CLI', device, 'sim-cli')).toBe('sim-cli')
    expect(appOf('Sim CLI', device)).toBe('command-line-other')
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
