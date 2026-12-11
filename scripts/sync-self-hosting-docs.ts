/**
 * Generates the reference tables in the self-hosting guide from the code that defines them, and
 * lints the guide for configuration names and release pins that have drifted from the code:
 *
 * - `integrations-oauth.mdx`: the "Other providers" table, from `OAUTH_CLIENT_CAPABILITIES` and the
 *   OAuth service registry, so every client a deployment can configure is listed with its env
 *   fields and redirect URIs.
 * - `background-jobs.mdx`: the shipped job table, from `cronjobs.jobs` in `helm/sim/values.yaml`
 *   (which `docker/crontab` mirrors; `check:cron-parity` enforces that).
 *
 * In `--check` mode it also fails when a backticked UPPER_SNAKE name in a self-hosting page is not
 * declared by the app, realtime, chart, or Compose configuration, and when a page pins a Sim
 * release (`vX.Y.Z`) that is not an intentional historical reference.
 *
 * Usage:
 *   bun run scripts/sync-self-hosting-docs.ts           # write
 *   bun run scripts/sync-self-hosting-docs.ts --check   # fail on drift, unknown names, or pins
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareStrings } from '@sim/utils/string'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SELF_HOSTING_DIR = path.join(ROOT, 'apps/docs/content/docs/platform/self-hosting')
const INTEGRATIONS_DOCS_DIR = path.join(ROOT, 'apps/docs/content/docs/integrations')

const OAUTH_DOC = path.join(SELF_HOSTING_DIR, 'integrations-oauth.mdx')
const JOBS_DOC = path.join(SELF_HOSTING_DIR, 'background-jobs.mdx')

const OAUTH_MARKER = 'self-hosting-oauth-clients'
const JOBS_MARKER = 'self-hosting-cron-jobs'

const DEFAULT_CALLBACK_PREFIX = '/api/auth/oauth2/callback/'

/** Clients documented in their own section of integrations-oauth.mdx, not the generated table. */
const DEDICATED_SECTIONS = new Set([
  'google',
  'microsoft',
  'confluence',
  'jira',
  'github-repositories',
])

/**
 * Clients that redirect somewhere other than the default callback. Each path must be served by a
 * route in the app, which the generator checks, so a moved route fails the build.
 */
const CALLBACK_OVERRIDES: Record<string, { path: string; route: string }> = {
  trello: { path: '/api/auth/trello/callback', route: 'apps/sim/app/api/auth/trello/callback' },
  'hubspot-mcp': { path: '/api/mcp/oauth/callback', route: 'apps/sim/app/api/mcp/oauth/callback' },
  'zoom-mcp': { path: '/api/mcp/oauth/callback', route: 'apps/sim/app/api/mcp/oauth/callback' },
}

/** Deployment-owned clients for managed MCP connectors, which the OAuth service registry omits. */
const MCP_CLIENT_LABELS: Record<string, { name: string; href: string }> = {
  'hubspot-mcp': { name: 'HubSpot Search', href: '/search/hubspot' },
  'zoom-mcp': { name: 'Zoom Search', href: '/search/zoom' },
}

/**
 * Backticked names the declaration sources cannot see but the guide names on purpose: other
 * software's settings (Compose, Node, the AWS SDK, electron-builder, the EKS CNI, the Mothership), an
 * error code, a Linux capability, provider scope names, and names Sim reads through a constant.
 */
const ENV_TOKEN_ALLOWLIST = new Set([
  'COMPOSE_FILE',
  'COMPOSE_PROFILES',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'NODE_EXTRA_CA_CERTS',
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'NODE_USE_ENV_PROXY',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'AWS_USE_FIPS_ENDPOINT',
  'CSC_LINK',
  'CSC_KEY_PASSWORD',
  'APPLE_API_KEY',
  'APPLE_API_KEY_ID',
  'APPLE_API_ISSUER',
  'APPLE_TEAM_ID',
  'NETWORK_POLICY_ENFORCING_MODE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'READ_BOOKING',
  'READ_PROFILE',
  // A Linux capability the sandbox docs name, and a setting of the separately shipped Mothership.
  'DAC_OVERRIDE',
  'COPILOT_SHUTDOWN_HANDOFF_MS',
  // Read through a named constant rather than `process.env.NAME`.
  'OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT',
  'SIM_DESKTOP_ORIGIN',
  'SANDBOX_K8S_E2E_DENIED_TARGETS',
])

/** Variables the upgrade notes name because a release stopped reading them. */
const RETIRED_ENV_NAMES = new Set([
  'NEXT_PUBLIC_BILLING_ENABLED',
  'NEXT_PUBLIC_E2B_ENABLED',
  'NEXT_PUBLIC_SANDBOXES_ENABLED',
  'NEXT_PUBLIC_SLACK_EXTENDED_SCOPES',
  'NEXT_PUBLIC_DISABLE_INVITATIONS',
  'NEXT_PUBLIC_DISABLE_PUBLIC_API',
])

/**
 * Release tags a page names on purpose, as history ("the first release that…"). Anything else
 * reads as "the current release" and goes stale on the next one; use `<release-tag>` or the
 * chart's `appVersion` instead.
 */
const RELEASE_PIN_ALLOWLIST: Record<string, readonly string[]> = {
  'sandboxes.mdx': ['v0.9.73'],
  'security.mdx': ['v0.9.33'],
  'upgrades.mdx': ['v0.9.33', 'v0.9.65', 'v0.9.74', 'v0.9.80'],
}

export interface OAuthServiceInfo {
  serviceId: string
  providerId: string
  additionalProviderIds?: readonly string[]
  name: string
  authType: string
  clientConfiguration?: unknown
}

export interface OAuthClientRow {
  capabilityId: string
  services: { name: string; href: string | null }[]
  envFields: readonly string[]
  callbackPaths: string[]
}

export interface CronJob {
  key: string
  name: string
  schedule: string
  path: string
  description: string
}

/** Rewrites the content between a marker pair, failing when the pair is missing or reversed. */
export function replaceBetweenMarkers(doc: string, marker: string, content: string): string {
  const begin = `{/* ${marker}:begin — generated by \`bun run generate:self-hosting-docs\`; do not edit between markers */}`
  const end = `{/* ${marker}:end */}`
  const beginIndex = doc.indexOf(begin)
  const endIndex = doc.indexOf(end)
  if (beginIndex === -1 || endIndex === -1 || endIndex < beginIndex) {
    throw new Error(`markers for ${marker} not found`)
  }
  return `${doc.slice(0, beginIndex + begin.length)}\n${content}\n${doc.slice(endIndex)}`
}

/**
 * Groups OAuth services by the deployment client that configures them. Every client in
 * `capabilities` produces a row unless it has a dedicated section; a client with no registered
 * service must be a known MCP client, so a new capability never silently drops out of the docs.
 */
export function buildOAuthClientRows(input: {
  capabilities: Readonly<Record<string, readonly string[]>>
  services: readonly OAuthServiceInfo[]
  resolveCapability: (serviceId: string) => string | null
  docsHrefForProvider: (providerId: string) => string | null
  callbackPath: (providerId: string) => string
}): OAuthClientRow[] {
  const servicesByCapability = new Map<string, OAuthServiceInfo[]>()
  for (const service of input.services) {
    if (service.authType !== 'oauth') continue
    const capabilityId =
      input.resolveCapability(service.serviceId) ?? input.resolveCapability(service.providerId)
    if (!capabilityId) continue
    servicesByCapability.set(capabilityId, [
      ...(servicesByCapability.get(capabilityId) ?? []),
      service,
    ])
  }

  const rows: OAuthClientRow[] = []
  for (const [capabilityId, envFields] of Object.entries(input.capabilities)) {
    if (DEDICATED_SECTIONS.has(capabilityId)) continue
    const services = servicesByCapability.get(capabilityId) ?? []
    if (services.length === 0) {
      const mcp = MCP_CLIENT_LABELS[capabilityId]
      if (!mcp) {
        throw new Error(
          `OAuth client "${capabilityId}" configures no registered service; add it to MCP_CLIENT_LABELS or DEDICATED_SECTIONS`
        )
      }
      rows.push({
        capabilityId,
        services: [{ name: mcp.name, href: mcp.href }],
        envFields,
        callbackPaths: [input.callbackPath(capabilityId)],
      })
      continue
    }
    const providerIds = [
      ...new Set(services.flatMap((s) => [s.providerId, ...(s.additionalProviderIds ?? [])])),
    ]
    rows.push({
      capabilityId,
      services: services
        .map((s) => ({ name: s.name, href: input.docsHrefForProvider(s.providerId) }))
        .sort((a, b) => compareStrings(a.name.toLowerCase(), b.name.toLowerCase())),
      envFields,
      callbackPaths: [...new Set(providerIds.map(input.callbackPath))],
    })
  }
  return rows.sort((a, b) =>
    compareStrings(a.services[0].name.toLowerCase(), b.services[0].name.toLowerCase())
  )
}

export function renderOAuthClientTable(rows: readonly OAuthClientRow[]): string {
  const lines = ['', '| Service | Environment variables | Redirect URI |', '| --- | --- | --- |']
  for (const row of rows) {
    const services = row.services
      .map((s) => (s.href ? `[${escapeTableCell(s.name)}](${s.href})` : escapeTableCell(s.name)))
      .join(', ')
    const env = row.envFields.map((field) => `\`${field}\``).join(', ')
    const callbacks = row.callbackPaths.map((p) => `\`${p}\``).join('<br />')
    lines.push(`| ${services} | ${env} | ${callbacks} |`)
  }
  lines.push('')
  return lines.join('\n')
}

/**
 * Reads `cronjobs.jobs` from the chart's values.yaml. Dependency-free like check-cron-parity: the
 * block has a fixed shape, and a job missing any field, or an empty result, is an error rather
 * than a silently shorter table.
 */
export function parseCronJobs(valuesYaml: string): CronJob[] {
  const lines = valuesYaml.split('\n')
  const start = lines.findIndex((line) => line.startsWith('cronjobs:'))
  if (start === -1) throw new Error('values.yaml has no top-level `cronjobs:` block')

  const jobs: CronJob[] = []
  let inJobs = false
  let current: Partial<CronJob> | null = null
  const finish = () => {
    if (!current) return
    for (const field of ['name', 'schedule', 'path', 'description'] as const) {
      if (!current[field]) throw new Error(`cronjobs.jobs.${current.key} has no ${field}`)
    }
    jobs.push(current as CronJob)
    current = null
  }

  for (const line of lines.slice(start + 1)) {
    if (/^[a-zA-Z]/.test(line)) break
    if (/^ {2}jobs:\s*$/.test(line)) {
      inJobs = true
      continue
    }
    if (/^ {2}[a-zA-Z]/.test(line)) {
      finish()
      inJobs = false
      continue
    }
    if (!inJobs) continue
    const key = line.match(/^ {4}([a-zA-Z0-9]+):\s*$/)
    if (key) {
      finish()
      current = { key: key[1] }
      continue
    }
    const field = line.match(/^ {6}(name|schedule|path|description):\s*(.*?)\s*$/)
    if (field && current) current[field[1] as 'name'] = unquoteYamlScalar(field[2])
  }
  finish()
  if (jobs.length === 0) throw new Error('parsed no jobs from cronjobs.jobs')
  return jobs
}

/** A plain, double-quoted, or single-quoted YAML scalar as its string value. */
export function unquoteYamlScalar(raw: string): string {
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    return raw.slice(1, -1).replace(/\\"/g, '"')
  }
  if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) {
    return raw.slice(1, -1).replace(/''/g, "'")
  }
  return raw
}

/** Text safe inside a Markdown table cell. */
export function escapeTableCell(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|')
}

/**
 * Jobs of features not released yet. They run, but the guide does not name them.
 * meetings-launch: drop the meeting jobs at launch.
 */
const UNRELEASED_JOBS = new Set(['meetings-watchdog', 'cleanup-meetings'])

export function renderCronTable(jobs: readonly CronJob[]): string {
  const lines = ['', '| Job | Endpoint | Schedule | Does |', '| --- | --- | --- | --- |']
  for (const job of jobs) {
    if (UNRELEASED_JOBS.has(job.name)) continue
    lines.push(
      `| \`${job.name}\` | \`${job.path}\` | \`${job.schedule}\` | ${escapeTableCell(job.description)} |`
    )
  }
  lines.push('')
  return lines.join('\n')
}

/** Names declared by a zod env schema written one key per line (`  KEY: z.…`). */
export function zodEnvNames(source: string): Set<string> {
  return new Set([...source.matchAll(/^\s+([A-Z][A-Z0-9_]+)\s*:\s*z\./gm)].map((m) => m[1]))
}

const ENV_NAME = '[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+'

/** A YAML or shell line with its comment removed: a full-line `#` comment, or ` # …` after code. */
function withoutComment(line: string): string {
  if (/^\s*#/.test(line)) return ''
  return line.replace(/\s+#.*$/, '')
}

/**
 * Env names a chart file declares: mapping keys (`  NAME: value`, `- NAME: value`) and
 * `name: NAME` / `"key" "NAME"` references, ignoring comments.
 */
export function yamlEnvNames(source: string): Set<string> {
  const names = new Set<string>()
  const key = new RegExp(`^\\s*(?:-\\s+)?(${ENV_NAME})\\s*:`)
  const reference = new RegExp(`(?:\\bname:\\s*|"key"\\s+)["']?(${ENV_NAME})\\b`, 'g')
  for (const raw of source.split('\n')) {
    const line = withoutComment(raw)
    const match = key.exec(line)
    if (match) names.add(match[1])
    for (const ref of line.matchAll(reference)) names.add(ref[1])
  }
  return names
}

/** Env names a Compose file or crontab sets or reads (`NAME=`, `${NAME`, `$NAME`), ignoring comments. */
export function shellEnvNames(source: string): Set<string> {
  const names = new Set<string>()
  const patterns = [
    new RegExp(`(?:^|[\\s'"-])(${ENV_NAME})=`, 'g'),
    new RegExp(`\\$\\{?(${ENV_NAME})`, 'g'),
  ]
  for (const raw of source.split('\n')) {
    const line = withoutComment(raw)
    for (const pattern of patterns) for (const m of line.matchAll(pattern)) names.add(m[1])
  }
  return names
}

/** Env names a TypeScript module spells as string literals (`'NAME'`). */
export function quotedEnvNames(source: string): Set<string> {
  return new Set(
    [...source.matchAll(new RegExp(`['"\`](${ENV_NAME})['"\`]`, 'g'))].map((m) => m[1])
  )
}

/**
 * Backticked env names in MDX prose: `NAME` or `NAME=value`. Fenced code is skipped, since it holds
 * shell variables and other software's settings that need no declaration.
 */
export function backtickedEnvNames(mdx: string): { name: string; line: number }[] {
  const found: { name: string; line: number }[] = []
  let inFence = false
  mdx.split('\n').forEach((text, index) => {
    if (/^\s*```/.test(text)) {
      inFence = !inFence
      return
    }
    if (inFence) return
    for (const match of text.matchAll(/`([^`\n]+)`/g)) {
      const name = match[1].match(/^([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)(?:=.*)?$/)
      if (name) found.push({ name: name[1], line: index + 1 })
    }
  })
  return found
}

export function releasePins(mdx: string): { version: string; line: number }[] {
  const found: { version: string; line: number }[] = []
  mdx.split('\n').forEach((text, index) => {
    for (const match of text.matchAll(/\bv\d+\.\d+\.\d+\b/g)) {
      found.push({ version: match[0], line: index + 1 })
    }
  })
  return found
}

function read(relativePath: string): string {
  return readFileSync(path.join(ROOT, relativePath), 'utf8')
}

function declaredEnvNames(): Set<string> {
  const names = new Set<string>([
    ...zodEnvNames(read('apps/sim/lib/core/config/env.ts')),
    ...zodEnvNames(read('apps/realtime/src/env.ts')),
    ...yamlEnvNames(read('helm/sim/values.yaml')),
    ...shellEnvNames(read('docker/crontab')),
  ])
  for (const file of readdirSync(ROOT).filter((f) => /^docker-compose.*\.ya?ml$/.test(f))) {
    for (const name of shellEnvNames(read(file))) names.add(name)
  }
  const templatesDir = path.join(ROOT, 'helm/sim/templates')
  for (const file of readdirSync(templatesDir, { recursive: true, encoding: 'utf8' })) {
    if (!/\.(ya?ml|tpl|txt)$/.test(file)) continue
    for (const name of yamlEnvNames(read(`helm/sim/templates/${file}`))) names.add(name)
  }
  for (const file of sourceFilesReadingEnv()) {
    for (const name of envReads(read(file))) names.add(name)
  }
  for (const name of quotedEnvNames(read('packages/deployment-config/src/registration.ts'))) {
    names.add(name)
  }
  const poolProfiles = read('packages/db/pool-profiles.ts')
  for (const match of poolProfiles.matchAll(/^\s+([a-z]+):\s*\{/gm)) {
    names.add(`DATABASE_URL_${match[1].toUpperCase()}`)
  }
  return names
}

/** Names a source file reads straight from the environment: `process.env.NAME` or `process.env['NAME']`. */
export function envReads(source: string): Set<string> {
  return new Set(
    [...source.matchAll(/process\.env(?:\.([A-Z][A-Z0-9_]+)|\[['"]([A-Z][A-Z0-9_]+)['"]\])/g)].map(
      (m) => m[1] ?? m[2]
    )
  )
}

/** Tracked, non-test sources of the apps and packages, where env reads outside the schemas live. */
function sourceFilesReadingEnv(): string[] {
  const output = execFileSync('git', ['ls-files', '-z', '--', 'apps', 'packages'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  return output
    .split('\0')
    .filter(
      (file) =>
        /\.(ts|tsx|mts|js|mjs)$/.test(file) &&
        !/\.test\.|\/__tests__\/|\/node_modules\//.test(file) &&
        !file.startsWith('apps/docs/')
    )
}

function callbackPath(providerId: string): string {
  const override = CALLBACK_OVERRIDES[providerId]
  if (!override) return `${DEFAULT_CALLBACK_PREFIX}${providerId}`
  if (!existsSync(path.join(ROOT, override.route, 'route.ts'))) {
    throw new Error(`${providerId}: no route serves ${override.path} (${override.route})`)
  }
  return override.path
}

/**
 * Maps each provider to the integration page whose generated OAuth section registers its
 * redirect, so the table links to that page's scope list rather than repeating it.
 */
function integrationDocsIndex(): Map<string, string> {
  const pages = readdirSync(INTEGRATIONS_DOCS_DIR)
    .filter((f) => f.endsWith('.mdx'))
    .sort(compareStrings)
    .map((file) => ({
      slug: file.replace(/\.mdx$/, ''),
      doc: readFileSync(path.join(INTEGRATIONS_DOCS_DIR, file), 'utf8'),
    }))
  return pickIntegrationPages(pages)
}

/**
 * For each provider, the page whose OAuth section registers its redirect. When several pages
 * do, the one named after the provider wins, then the first by name, so the result never
 * depends on directory order.
 */
export function pickIntegrationPages(
  pages: readonly { slug: string; doc: string }[]
): Map<string, string> {
  const candidates = new Map<string, string[]>()
  for (const { slug, doc } of [...pages].sort((a, b) => compareStrings(a.slug, b.slug))) {
    if (!doc.includes('[#oauth-scopes]')) continue
    for (const match of doc.matchAll(
      /<NEXT_PUBLIC_APP_URL>\/api\/auth\/oauth2\/callback\/([a-z0-9-]+)/g
    )) {
      const slugs = candidates.get(match[1]) ?? []
      if (!slugs.includes(slug)) slugs.push(slug)
      candidates.set(match[1], slugs)
    }
  }
  const index = new Map<string, string>()
  for (const [providerId, slugs] of candidates) {
    const named = slugs.find((slug) => slug.replace(/_/g, '-') === providerId)
    index.set(providerId, `/integrations/${named ?? slugs[0]}#oauth-scopes`)
  }
  return index
}

/**
 * Provider IDs a hand-written section lists in the row for a client's env fields, compared with
 * the registry, so a new Google or Microsoft service cannot be missing from its section.
 */
export function findProviderListDrift(
  doc: string,
  firstEnvField: string,
  expected: readonly string[]
): string | null {
  const row = doc.split('\n').find((line) => line.startsWith(`| \`${firstEnvField}\``))
  if (!row) return `no provider row for ${firstEnvField}`
  const cells = row.split('|')
  const listed = [...(cells[2] ?? '').matchAll(/`([a-z0-9-]+)`/g)].map((m) => m[1])
  const missing = expected.filter((id) => !listed.includes(id))
  const extra = listed.filter((id) => !expected.includes(id))
  if (missing.length === 0 && extra.length === 0) return null
  return `${firstEnvField} row: missing ${missing.join(', ') || 'none'}; not registered ${extra.join(', ') || 'none'}`
}

async function generate(): Promise<{ files: Map<string, string>; errors: string[] }> {
  const [utils, capabilities] = await Promise.all([
    import(path.join(ROOT, 'apps/sim/lib/oauth/utils.ts')),
    import(path.join(ROOT, 'packages/deployment-config/src/env-capabilities.ts')),
  ])
  const docsIndex = integrationDocsIndex()
  const rows = buildOAuthClientRows({
    capabilities: capabilities.OAUTH_CLIENT_CAPABILITIES,
    services: utils.getAllOAuthServices(),
    resolveCapability: capabilities.resolveOAuthClientCapabilityId,
    docsHrefForProvider: (providerId) => docsIndex.get(providerId) ?? null,
    callbackPath,
  })
  const jobs = parseCronJobs(read('helm/sim/values.yaml'))

  const errors: string[] = []
  const services: OAuthServiceInfo[] = utils.getAllOAuthServices()
  for (const [capabilityId, firstEnvField] of [
    ['google', 'GOOGLE_CLIENT_ID'],
    ['microsoft', 'MICROSOFT_CLIENT_ID'],
  ] as const) {
    const expected = services
      .filter(
        (service) =>
          service.authType === 'oauth' &&
          capabilities.resolveOAuthClientCapabilityId(service.serviceId) === capabilityId
      )
      .map((service) => service.providerId)
    const drift = findProviderListDrift(readFileSync(OAUTH_DOC, 'utf8'), firstEnvField, expected)
    if (drift) errors.push(`integrations-oauth.mdx: ${drift}`)
  }

  const out = new Map<string, string>()
  out.set(
    OAUTH_DOC,
    replaceBetweenMarkers(
      readFileSync(OAUTH_DOC, 'utf8'),
      OAUTH_MARKER,
      renderOAuthClientTable(rows)
    )
  )
  out.set(
    JOBS_DOC,
    replaceBetweenMarkers(readFileSync(JOBS_DOC, 'utf8'), JOBS_MARKER, renderCronTable(jobs))
  )
  return { files: out, errors }
}

function lint(): string[] {
  const declared = declaredEnvNames()
  const errors: string[] = []
  for (const file of readdirSync(SELF_HOSTING_DIR).filter((f) => f.endsWith('.mdx'))) {
    const mdx = readFileSync(path.join(SELF_HOSTING_DIR, file), 'utf8')
    for (const { name, line } of backtickedEnvNames(mdx)) {
      if (declared.has(name) || ENV_TOKEN_ALLOWLIST.has(name) || RETIRED_ENV_NAMES.has(name))
        continue
      errors.push(
        `${file}:${line}: \`${name}\` is not declared by the app, realtime, chart, or Compose files`
      )
    }
    const allowedPins = RELEASE_PIN_ALLOWLIST[file] ?? []
    for (const { version, line } of releasePins(mdx)) {
      if (allowedPins.includes(version)) continue
      errors.push(
        `${file}:${line}: release pin ${version}; use <release-tag> or the chart's appVersion`
      )
    }
  }
  return errors
}

async function main(): Promise<void> {
  const checkMode = process.argv.includes('--check')
  const { files: generated, errors: driftErrors } = await generate()

  if (checkMode) {
    const errors = [...driftErrors, ...lint()]
    for (const [file, next] of generated) {
      if (readFileSync(file, 'utf8') !== next) {
        errors.push(
          `${path.relative(ROOT, file)} is out of date; run \`bun run generate:self-hosting-docs\``
        )
      }
    }
    if (errors.length > 0) {
      console.error(`self-hosting-docs:\n- ${errors.join('\n- ')}`)
      process.exit(1)
    }
    console.log('self-hosting-docs: up to date.')
    return
  }

  if (driftErrors.length > 0) {
    console.error(`self-hosting-docs:\n- ${driftErrors.join('\n- ')}`)
    process.exit(1)
  }
  for (const [file, next] of generated) {
    if (readFileSync(file, 'utf8') === next) continue
    writeFileSync(file, next)
    console.log(`self-hosting-docs: updated ${path.relative(ROOT, file)}`)
  }
}

if (import.meta.main) await main()
