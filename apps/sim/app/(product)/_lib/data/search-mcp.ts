import { isOAuthAppOrigin, isOAuthRedirectAllowed } from '@/lib/permission-groups/oauth-apps'

export { getSearchMcpUrl } from '@/lib/knowledge/mcp/urls'

/** How a member connects one app to Sim Search: a URL, a terminal command, or a settings file. */
export interface SearchMcpClient {
  value: string
  label: string
  /** Where the app receives its sign-in code. Sign-in refuses the app unless the policy allows every one. */
  callbacks: readonly string[]
  hint: string
  /** The terminal command that connects the app, given the shell-quoted endpoint. */
  command?: (endpoint: string) => string
  /** The settings file entry that connects the app. */
  config?: (endpoint: string) => object
}

const DEVICE_CALLBACK = 'http://localhost/callback'

/** A hosted app whose members add Sim Search as a custom connector. */
function webApp(value: string, label: string, ...callbacks: string[]): SearchMcpClient {
  return {
    value,
    label,
    callbacks,
    hint: `In ${label}, add a custom MCP connector with this URL, then sign in to Sim`,
  }
}

/** An app on the member's device that connects through a terminal command. */
function commandLineApp(
  value: string,
  label: string,
  command: (endpoint: string) => string,
  hint: string
): SearchMcpClient {
  return { value, label, callbacks: [DEVICE_CALLBACK], command, hint }
}

/**
 * The apps Search MCP explains how to connect, in the order the picker lists them. Databricks and
 * Other have no fixed callback; see {@link allowedSearchMcpClients}.
 */
export const SEARCH_MCP_CLIENTS: readonly SearchMcpClient[] = [
  {
    value: 'claude',
    label: 'Claude',
    callbacks: ['https://claude.ai/api/mcp/auth_callback'],
    hint: 'In Claude web or Desktop, add a custom connector with this URL, then sign in to Sim. On Team or Enterprise, an owner adds the connector first',
  },
  {
    value: 'chatgpt',
    label: 'ChatGPT',
    callbacks: ['https://chatgpt.com/connector_platform_oauth_redirect'],
    hint: 'In ChatGPT, add a custom app with this URL and choose OAuth, then sign in to Sim. On Business or Enterprise, a workspace admin allows custom apps first',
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
  webApp(
    'grok',
    'Grok',
    'https://grok.com/connectors-oauth-exchange-code/',
    'https://console.x.ai/connectors-oauth-exchange-code/',
    'http://localhost:8787/callback'
  ),
  webApp('mistral', 'Mistral', 'https://callback.mistral.ai/v1/integrations_auth/oauth2_callback'),
  commandLineApp(
    'codex',
    'Codex',
    (endpoint) => `codex mcp add sim-search --url ${endpoint}`,
    'Run this command and sign in to Sim in the browser. To reconnect, run codex mcp login sim-search'
  ),
  commandLineApp(
    'claude-code',
    'Claude Code',
    (endpoint) => `claude mcp add --transport http sim-search ${endpoint}`,
    'Run this command, then open /mcp in Claude Code to connect and sign in to Sim'
  ),
  {
    value: 'cursor',
    label: 'Cursor',
    callbacks: [
      'cursor://anysphere.cursor-mcp/oauth/callback',
      'https://www.cursor.com/agents/mcp/oauth/callback',
      'http://localhost:8787/callback',
    ],
    hint: 'Add sim-search to mcpServers in ~/.cursor/mcp.json, then connect Sim Search in Cursor and sign in to Sim',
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
    hint: 'Add sim-search to servers in .vscode/mcp.json, then start it in VS Code and sign in to Sim',
    config: (endpoint) => ({ servers: { 'sim-search': { type: 'http', url: endpoint } } }),
  },
  commandLineApp(
    'gemini-cli',
    'Gemini CLI',
    (endpoint) => `gemini mcp add --transport http sim-search ${endpoint}`,
    'Run this command, then run /mcp auth sim-search in Gemini CLI to sign in to Sim'
  ),
  commandLineApp(
    'copilot-cli',
    'GitHub Copilot CLI',
    (endpoint) => `copilot mcp add --transport http sim-search ${endpoint}`,
    'Run this command, then run /mcp auth sim-search in GitHub Copilot CLI to sign in to Sim'
  ),
  commandLineApp(
    'opencode',
    'OpenCode',
    (endpoint) => `opencode mcp add sim-search --url ${endpoint}`,
    'Run this command, then run opencode mcp auth sim-search to sign in to Sim'
  ),
  commandLineApp(
    'kiro-cli',
    'Kiro CLI',
    (endpoint) => `kiro-cli mcp add --name sim-search --url ${endpoint}`,
    'Run this command, then start Kiro CLI and sign in to Sim in the browser'
  ),
  {
    value: 'devin',
    label: 'Devin',
    callbacks: ['https://api.devin.ai/mcp/oauth/callback'],
    hint: 'In Devin, open Customize → MCPs and add a custom MCP with this URL. Choose HTTP, OAuth, and Personal access, then select Connect and sign in to Sim',
  },
  commandLineApp(
    'devin-cli',
    'Devin CLI',
    (endpoint) => `devin mcp add sim-search ${endpoint}`,
    'Run this command, then run devin mcp login sim-search to sign in to Sim'
  ),
  {
    value: 'antigravity',
    label: 'Antigravity',
    callbacks: ['https://antigravity.google/oauth-callback'],
    hint: 'Add sim-search to mcpServers in ~/.gemini/config/mcp_config.json, then authenticate it in Antigravity',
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
    hint: 'In Databricks, create a Unity Catalog HTTP connection that uses Dynamic Client Registration with this URL, then sign in to Sim',
  },
  {
    value: 'other',
    label: 'Other',
    callbacks: [],
    hint: 'Add this URL in an app that supports remote MCP with OAuth. Choose Streamable HTTP if asked, then sign in to Sim',
  },
]

/**
 * Databricks workspaces, each of which calls back to its own address. Mirrors
 * `DATABRICKS_ALLOWED_HOST_SUFFIXES` in `@/lib/core/security/input-validation`.
 */
const DATABRICKS_HOST =
  /\.(?:databricks\.com|azuredatabricks\.net|cloud\.databricks\.(?:us|mil)|databricks\.azure\.(?:us|cn))$/

/**
 * The apps the organization's `allowedOAuthApps` policy lets a member connect, so the page offers
 * each app on the same terms sign-in does. Other stands for a listed address no offered app uses.
 */
export function allowedSearchMcpClients(
  allowedApps: readonly string[] | null
): readonly SearchMcpClient[] {
  if (allowedApps === null) return SEARCH_MCP_CLIENTS
  const isNamed = ({ callbacks }: SearchMcpClient) =>
    callbacks.length > 0 && callbacks.every((uri) => isOAuthRedirectAllowed(allowedApps, uri))
  const namedOrigins = SEARCH_MCP_CLIENTS.filter(isNamed).flatMap(({ callbacks }) =>
    callbacks.map((uri) => new URL(uri).origin)
  )
  const custom = allowedApps.filter(
    (entry) => isOAuthAppOrigin(entry) && !namedOrigins.includes(entry)
  )
  const isDatabricks = (origin: string) => DATABRICKS_HOST.test(new URL(origin).hostname)
  return SEARCH_MCP_CLIENTS.filter((client) => {
    if (client.value === 'databricks') return custom.some(isDatabricks)
    if (client.value === 'other') return custom.some((origin) => !isDatabricks(origin))
    return isNamed(client)
  })
}
