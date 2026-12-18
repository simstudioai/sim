'use client'

import { useState } from 'react'
import {
  Chip,
  ChipModalField,
  ChipSelect,
  Code,
  chipFieldSurfaceClass,
  useCopyToClipboard,
} from '@sim/emcn'
import { Check, Duplicate } from '@sim/emcn/icons'
import { isOAuthAppOrigin, isOAuthRedirectAllowed } from '@/lib/permission-groups/oauth-apps'

interface ClientOption {
  value: string
  label: string
  callbacks: readonly string[]
  /** The name the app registers, which tells its callback on the member's device from another app's. */
  clientName?: string
  hint: string
  /** The terminal command that connects the app, given the shell-quoted endpoint. */
  command?: (endpoint: string) => string
  /** The settings file entry that connects the app. */
  config?: (endpoint: string) => object
}

const DEVICE_CALLBACK = 'http://localhost/callback'

/** A hosted app whose members add Sim Search as a custom connector. */
function webApp(value: string, label: string, ...callbacks: string[]): ClientOption {
  return {
    value,
    label,
    callbacks,
    hint: `In ${label}, add a custom MCP connector with this URL, then sign in to Sim.`,
  }
}

/** An app on the member's device that connects through a terminal command. */
function commandLineApp(
  value: string,
  label: string,
  clientName: string,
  command: (endpoint: string) => string,
  hint: string
): ClientOption {
  return { value, label, callbacks: [DEVICE_CALLBACK], clientName, command, hint }
}

/**
 * The apps this page explains how to connect. `callbacks` are the addresses an
 * app registers to receive its sign-in code. The server refuses an app unless
 * it allows every one, so this page offers the app on the same terms.
 * Databricks and "Other" have no fixed address; see {@link allowedClients}.
 */
const CLIENTS: readonly ClientOption[] = [
  {
    value: 'claude',
    label: 'Claude',
    callbacks: ['https://claude.ai/api/mcp/auth_callback'],
    hint: 'In Claude web or Desktop, add a custom connector with this URL, then sign in to Sim. On Team or Enterprise, an owner adds the connector first.',
  },
  {
    value: 'chatgpt',
    label: 'ChatGPT',
    callbacks: ['https://chatgpt.com/connector_platform_oauth_redirect'],
    hint: 'In ChatGPT, add a custom app with this URL and choose OAuth, then sign in to Sim. On Business or Enterprise, a workspace admin allows custom apps first.',
  },
  webApp(
    'gemini',
    'Gemini',
    'https://oauth-redirect.googleusercontent.com/r/sim',
    'https://oauth-redirect-sandbox.googleusercontent.com/r/sim',
    'https://oauth-redirect-test.googleusercontent.com/r/sim'
  ),
  webApp(
    'perplexity',
    'Perplexity',
    ...['www', 'enterprise', 'staging', 'testing'].flatMap((host) => [
      `https://${host}.perplexity.ai/rest/connections/oauth_callback`,
      `https://${host}.perplexity.com/rest/connections/oauth_callback`,
    ])
  ),
  {
    value: 'grok',
    label: 'Grok',
    callbacks: [
      'https://grok.com/connectors-oauth-exchange-code/',
      'https://console.x.ai/connectors-oauth-exchange-code/',
      'http://localhost:8787/callback',
    ],
    /** Unverified: Grok's hosted client metadata names it, but no registration from it has been seen. */
    clientName: 'Grok',
    hint: 'In Grok, add a custom MCP connector with this URL, then sign in to Sim.',
  },
  webApp('mistral', 'Mistral', 'https://callback.mistral.ai/v1/integrations_auth/oauth2_callback'),
  commandLineApp(
    'codex',
    'Codex',
    'Codex',
    (endpoint) => `codex mcp add sim-search --url ${endpoint}`,
    'Run this command and sign in to Sim in the browser. To reconnect, run codex mcp login sim-search.'
  ),
  commandLineApp(
    'claude-code',
    'Claude Code',
    'Claude Code (sim-search)',
    (endpoint) => `claude mcp add --transport http sim-search ${endpoint}`,
    'Run this command, then open /mcp in Claude Code to connect and sign in to Sim.'
  ),
  {
    value: 'cursor',
    label: 'Cursor',
    callbacks: [
      'cursor://anysphere.cursor-mcp/oauth/callback',
      'https://www.cursor.com/agents/mcp/oauth/callback',
      'http://localhost:8787/callback',
    ],
    clientName: 'Cursor',
    hint: 'Add sim-search to mcpServers in ~/.cursor/mcp.json, then connect Sim Search in Cursor and sign in to Sim.',
    config: (endpoint) => ({ mcpServers: { 'sim-search': { url: endpoint } } }),
  },
  {
    value: 'vscode',
    label: 'VS Code',
    callbacks: [
      'https://vscode.dev/redirect',
      'https://insiders.vscode.dev/redirect',
      DEVICE_CALLBACK,
    ],
    clientName: 'Visual Studio Code',
    hint: 'Add sim-search to servers in .vscode/mcp.json, then start it in VS Code and sign in to Sim.',
    config: (endpoint) => ({ servers: { 'sim-search': { type: 'http', url: endpoint } } }),
  },
  commandLineApp(
    'gemini-cli',
    'Gemini CLI',
    'Gemini CLI MCP Client',
    (endpoint) => `gemini mcp add --transport http sim-search ${endpoint}`,
    'Run this command, then run /mcp auth sim-search in Gemini CLI to sign in to Sim.'
  ),
  commandLineApp(
    'copilot-cli',
    'GitHub Copilot CLI',
    'GitHub Copilot CLI',
    (endpoint) => `copilot mcp add --transport http sim-search ${endpoint}`,
    'Run this command, then run /mcp auth sim-search in GitHub Copilot CLI to sign in to Sim.'
  ),
  commandLineApp(
    'opencode',
    'OpenCode',
    'opencode',
    (endpoint) => `opencode mcp add sim-search --url ${endpoint}`,
    'Run this command, then run opencode mcp auth sim-search to sign in to Sim.'
  ),
  commandLineApp(
    'kiro-cli',
    'Kiro CLI',
    'Kiro',
    (endpoint) => `kiro-cli mcp add --name sim-search --url ${endpoint}`,
    'Run this command, then start Kiro CLI and sign in to Sim in the browser.'
  ),
  {
    value: 'devin',
    label: 'Devin',
    callbacks: ['https://api.devin.ai/mcp/oauth/callback'],
    hint: 'In Devin, open Customize → MCPs and add a custom MCP with this URL. Choose HTTP, OAuth, and Personal access, then select Connect and sign in to Sim.',
  },
  commandLineApp(
    'devin-cli',
    'Devin CLI',
    'Devin CLI',
    (endpoint) => `devin mcp add sim-search ${endpoint}`,
    'Run this command, then run devin mcp login sim-search to sign in to Sim.'
  ),
  {
    value: 'antigravity',
    label: 'Antigravity',
    callbacks: ['https://antigravity.google/oauth-callback'],
    hint: 'Add sim-search to mcpServers in ~/.gemini/config/mcp_config.json, then authenticate it in Antigravity.',
    config: (endpoint) => ({ mcpServers: { 'sim-search': { serverUrl: endpoint } } }),
  },
  webApp('notion', 'Notion', 'https://app.notion.com/workflows/mcp/oauth/callback'),
  webApp('replit', 'Replit', 'https://replit.com/connectors/oauth/callback'),
  webApp('lovable', 'Lovable', 'https://api.lovable.dev/workspaces/connectors/mcp/oauth/callback'),
  webApp('dust', 'Dust', 'https://dust.tt/oauth/mcp/finalize'),
  webApp('v0', 'v0', 'https://v0.app/api/chat/integrations/oauth/callback'),
  webApp('make', 'Make', 'https://www.make.com/oauth/cb/mcp'),
  {
    value: 'databricks',
    label: 'Databricks',
    callbacks: [],
    hint: 'In Databricks, create a Unity Catalog HTTP connection that uses Dynamic Client Registration with this URL, then sign in to Sim.',
  },
  {
    value: 'other',
    label: 'Other',
    callbacks: [],
    hint: 'Add this URL in an app that supports remote MCP with OAuth. Choose Streamable HTTP if asked, then sign in to Sim.',
  },
]

/**
 * Databricks workspaces, each of which calls back to its own address. Mirrors
 * `DATABRICKS_ALLOWED_HOST_SUFFIXES` in `@/lib/core/security/input-validation`.
 */
const DATABRICKS_HOST =
  /\.(?:databricks\.com|azuredatabricks\.net|cloud\.databricks\.(?:us|mil)|databricks\.azure\.(?:us|cn))$/

/**
 * The clients the organization's `allowedOAuthApps` policy lets a member
 * connect. "Other" stands for a listed address no offered app uses.
 */
function allowedClients(allowedApps: readonly string[] | null) {
  if (allowedApps === null) return CLIENTS
  const isNamed = ({ callbacks, clientName }: ClientOption) =>
    callbacks.length > 0 &&
    callbacks.every((redirectUri) =>
      isOAuthRedirectAllowed(allowedApps, {
        redirectUri,
        clientId: null,
        clientName: clientName ?? null,
      })
    )
  const namedOrigins = CLIENTS.filter(isNamed).flatMap(({ callbacks }) =>
    callbacks.map((uri) => new URL(uri).origin)
  )
  const custom = allowedApps.filter(
    (entry) => isOAuthAppOrigin(entry) && !namedOrigins.includes(entry)
  )
  const isDatabricks = (origin: string) => DATABRICKS_HOST.test(new URL(origin).hostname)
  return CLIENTS.filter((client) => {
    if (client.value === 'databricks') return custom.some(isDatabricks)
    if (client.value === 'other') return custom.some((origin) => !isDatabricks(origin))
    return isNamed(client)
  })
}

interface SearchMcpConnectionProps {
  endpoint: string
  allowedApps: readonly string[] | null
}

export function SearchMcpConnection({ endpoint, allowedApps }: SearchMcpConnectionProps) {
  const clients = allowedClients(allowedApps)
  const [selected, setSelected] = useState('claude')
  const option = clients.find(({ value }) => value === selected) ?? clients[0]
  if (!option) {
    return (
      <p className='text-[var(--text-muted)] text-sm'>
        Your organization doesn’t allow any of these apps. Contact an organization admin to add one.
      </p>
    )
  }
  const client = option.value
  const quotedEndpoint = `'${endpoint.replace(/'/g, "'\\''")}'`
  const command = option.command?.(quotedEndpoint)
  const configuration = option.config && JSON.stringify(option.config(endpoint), null, 2)

  return (
    <>
      <ChipModalField type='custom' title='App' flush>
        <div className='w-[240px] shrink-0'>
          <ChipSelect
            value={client}
            onChange={(value) => {
              const next = clients.find((item) => item.value === value)
              if (next) setSelected(next.value)
            }}
            options={clients.map(({ value, label }) => ({ value, label }))}
            aria-label={`MCP app: ${option.label}`}
            align='start'
            fullWidth
            dropdownWidth='trigger'
          />
        </div>
      </ChipModalField>
      {!configuration ? (
        <ChipModalField
          key={`${client}:${endpoint}`}
          type='copy'
          title={command ? 'Terminal command' : 'Server URL'}
          value={command ?? endpoint}
          copyLabel={command ? 'Copy command' : 'Copy MCP server URL'}
          flush
          hint={option.hint}
        />
      ) : (
        <ChipModalField type='custom' title='Configuration' flush hint={option.hint}>
          {(aria) => (
            <>
              <Code.Viewer
                code={configuration}
                language='json'
                density='compact'
                wrapText
                className={chipFieldSurfaceClass}
              />
              <CopyConfiguration
                key={`${client}:${endpoint}`}
                code={configuration}
                label='Copy configuration'
                descriptionId={aria['aria-describedby']}
              />
            </>
          )}
        </ChipModalField>
      )}
    </>
  )
}

interface CopyConfigurationProps {
  code: string
  label: string
  descriptionId?: string
}

function CopyConfiguration({ code, label, descriptionId }: CopyConfigurationProps) {
  const { copied, copy } = useCopyToClipboard()

  return (
    <Chip
      className='self-start'
      leftIcon={copied ? Check : Duplicate}
      onClick={() => void copy(code)}
      aria-describedby={descriptionId}
    >
      {label}
    </Chip>
  )
}
