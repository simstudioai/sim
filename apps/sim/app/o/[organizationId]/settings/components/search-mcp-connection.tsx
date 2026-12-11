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
import { isOAuthAppId, isOAuthRedirectAllowed } from '@/lib/permission-groups/oauth-apps'

/**
 * The apps this page explains how to connect. `callback` is where the app
 * receives its sign-in code, judged by the same matcher the server enforces;
 * Databricks calls back to each customer's own workspace address, so it is
 * offered when the policy lists any custom address, and "Other" only when
 * nothing is restricted.
 */
const CLIENTS = [
  { value: 'claude', label: 'Claude', callback: 'https://claude.ai/api/mcp/auth_callback' },
  {
    value: 'chatgpt',
    label: 'ChatGPT',
    callback: 'https://chatgpt.com/connector_platform_oauth_redirect',
  },
  { value: 'codex', label: 'Codex', callback: 'http://127.0.0.1/callback' },
  { value: 'claude-code', label: 'Claude Code', callback: 'http://localhost/callback' },
  { value: 'cursor', label: 'Cursor', callback: 'cursor://anysphere.cursor-mcp/oauth/callback' },
  { value: 'devin', label: 'Devin', callback: 'https://api.devin.ai/mcp/oauth/callback' },
  { value: 'databricks', label: 'Databricks', callback: 'custom' },
  { value: 'other', label: 'Other', callback: 'any' },
] as const

type SearchMcpClient = (typeof CLIENTS)[number]['value']

const HINTS: Record<Exclude<SearchMcpClient, 'cursor'>, string> = {
  claude:
    'In Claude web or Desktop, add a custom connector with this URL, then sign in to Sim. On Team or Enterprise, an owner adds the connector first.',
  chatgpt:
    'In ChatGPT, add a custom app with this URL and choose OAuth, then sign in to Sim. On Business or Enterprise, a workspace admin allows custom apps first.',
  codex:
    'Run this command and sign in to Sim in the browser. To reconnect, run codex mcp login sim-search.',
  'claude-code': 'Run this command, then open /mcp in Claude Code to connect and sign in to Sim.',
  devin:
    'In Devin, open Customize → MCPs and add a custom MCP with this URL. Choose HTTP, OAuth, and Personal access, then select Connect and sign in to Sim.',
  databricks:
    'In Databricks, add this URL as an external MCP server through a Unity Catalog HTTP connection that uses OAuth, then sign in to Sim.',
  other:
    'Add this URL in an app that supports remote MCP with OAuth. Choose Streamable HTTP if asked, then sign in to Sim.',
}

/** The clients the organization's `allowedOAuthApps` policy lets a member connect. */
function allowedClients(allowedApps: readonly string[] | null) {
  if (allowedApps === null) return CLIENTS
  return CLIENTS.filter(({ callback }) =>
    callback === 'custom'
      ? allowedApps.some((entry) => !isOAuthAppId(entry))
      : callback !== 'any' && isOAuthRedirectAllowed(allowedApps, callback)
  )
}

interface SearchMcpConnectionProps {
  endpoint: string
  allowedApps: readonly string[] | null
}

export function SearchMcpConnection({ endpoint, allowedApps }: SearchMcpConnectionProps) {
  const clients = allowedClients(allowedApps)
  const [selected, setSelected] = useState<SearchMcpClient>('claude')
  const option = clients.find(({ value }) => value === selected) ?? clients[0]
  if (!option) {
    return (
      <p className='text-[var(--text-muted)] text-sm'>
        Your organization’s policy allows no apps to connect to Sim Search. Contact an organization
        admin to allow one.
      </p>
    )
  }
  const client = option.value
  const quotedEndpoint = `'${endpoint.replace(/'/g, "'\\''")}'`
  const isCommand = client === 'codex' || client === 'claude-code'
  const configuration =
    client === 'codex'
      ? `codex mcp add sim-search --url ${quotedEndpoint}`
      : client === 'claude-code'
        ? `claude mcp add --transport http sim-search ${quotedEndpoint}`
        : JSON.stringify({ mcpServers: { 'sim-search': { url: endpoint } } }, null, 2)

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
      {client !== 'cursor' ? (
        <ChipModalField
          key={`${client}:${endpoint}`}
          type='copy'
          title={isCommand ? 'Terminal command' : 'Server URL'}
          value={isCommand ? configuration : endpoint}
          copyLabel={isCommand ? 'Copy command' : 'Copy MCP server URL'}
          flush
          hint={HINTS[client]}
        />
      ) : (
        <ChipModalField
          type='custom'
          title='Configuration'
          flush
          hint='Add sim-search to mcpServers in ~/.cursor/mcp.json, then connect Sim Search in Cursor and sign in to Sim.'
        >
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
