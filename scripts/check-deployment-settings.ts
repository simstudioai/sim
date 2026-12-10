/**
 * Fails when a deployment surface disagrees with the deployment settings registry
 * (`packages/deployment-config/src/deployment-settings.ts`).
 *
 * Setup and realtime read the registry directly; these surfaces are written by hand, so this
 * holds them to it:
 *   apps/sim, apps/realtime and packages/db `.env.example` — every setting a service reads
 *     appears, and a required one is not commented out
 *   docker-compose.prod.yml — each service refuses to start (`${KEY:?…}`) without exactly the
 *     required secrets it reads
 *   helm/sim/values.schema.json — every setting `values.yaml` lists under `app.env` has a
 *     schema entry, constrained to its kind
 *   the self-hosting environment-variables page — its Required table lists the required settings
 *
 * Dependency-free (no YAML parser) for the same reason as `check-cron-parity.ts`: it runs where
 * nothing else is installed, and each file's relevant shape is fixed.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEPLOYMENT_SETTINGS,
  type DeploymentSetting,
  type DeploymentSettingService,
  isGeneratedSetting,
} from '../packages/deployment-config/src/deployment-settings'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

const ENV_EXAMPLES: Record<DeploymentSettingService, string> = {
  app: 'apps/sim/.env.example',
  realtime: 'apps/realtime/.env.example',
  db: 'packages/db/.env.example',
}

/** Compose service name for each service that has one. */
const COMPOSE_SERVICES: Partial<Record<DeploymentSettingService, string>> = {
  app: 'simstudio',
  realtime: 'realtime',
}

/** Composed into `DATABASE_URL` by Compose rather than set as a setting of its own. */
const COMPOSE_INPUTS = new Set(['POSTGRES_PASSWORD'])

const HEX_KEY_PATTERN = '^[0-9a-fA-F]{64}$'

/** Keys assigned in an env file, split by whether the line is commented out. */
export function envExampleKeys(contents: string): { set: Set<string>; commented: Set<string> } {
  const set = new Set<string>()
  const commented = new Set<string>()
  for (const line of contents.split('\n')) {
    const match = line.match(/^(#\s*)?([A-Z][A-Z0-9_]*)=/)
    if (match) (match[1] ? commented : set).add(match[2])
  }
  return { set, commented }
}

export function envExampleProblems(
  file: string,
  contents: string,
  settings: readonly DeploymentSetting[]
): string[] {
  const { set, commented } = envExampleKeys(contents)
  return settings.flatMap((setting) => {
    if (set.has(setting.key)) return []
    if (commented.has(setting.key)) {
      return setting.required ? [`${file}: required ${setting.key} is commented out`] : []
    }
    return [`${file}: ${setting.key} is missing`]
  })
}

/** The lines of a top-level Compose service, without its header. */
function composeServiceBlock(contents: string, service: string): string[] {
  const lines = contents.split('\n')
  const start = lines.indexOf(`  ${service}:`)
  if (start === -1) throw new Error(`docker-compose.prod.yml has no ${service} service`)
  const end = lines.findIndex((line, index) => index > start && /^ {2}\S/.test(line))
  return lines.slice(start + 1, end === -1 ? undefined : end)
}

/** Variables a Compose service refuses to start without: `${KEY:?message}`. */
export function composeRequiredKeys(contents: string, service: string): Set<string> {
  const keys = new Set<string>()
  for (const line of composeServiceBlock(contents, service)) {
    if (line.trimStart().startsWith('#')) continue
    for (const match of line.matchAll(/\$\{([A-Z][A-Z0-9_]*):\?/g)) {
      if (!COMPOSE_INPUTS.has(match[1])) keys.add(match[1])
    }
  }
  return keys
}

export function composeProblems(
  contents: string,
  settings: readonly DeploymentSetting[]
): string[] {
  return Object.entries(COMPOSE_SERVICES).flatMap(([service, name]) => {
    if (!name) return []
    const expected = settings
      .filter(
        (setting) =>
          setting.required &&
          isGeneratedSetting(setting) &&
          setting.services.includes(service as DeploymentSettingService)
      )
      .map((setting) => setting.key)
    const actual = composeRequiredKeys(contents, name)
    return [
      ...expected
        .filter((key) => !actual.has(key))
        .map(
          (key) => `docker-compose.prod.yml: ${name} does not require ${key} (use \${${key}:?…})`
        ),
      ...[...actual]
        .filter((key) => !expected.includes(key))
        .map(
          (key) =>
            `docker-compose.prod.yml: ${name} requires ${key}, which is not a required secret`
        ),
    ]
  })
}

/** Keys `values.yaml` lists directly under `app.env`. */
export function helmAppEnvKeys(valuesYaml: string): Set<string> {
  const lines = valuesYaml.split('\n')
  const app = lines.indexOf('app:')
  if (app === -1) throw new Error('helm/sim/values.yaml has no top-level app:')
  const env = lines.findIndex((line, index) => index > app && line === '  env:')
  if (env === -1) throw new Error('helm/sim/values.yaml has no app.env')
  const keys = new Set<string>()
  for (const line of lines.slice(env + 1)) {
    if (/^ {0,3}\S/.test(line)) break
    const match = line.match(/^ {4}([A-Z][A-Z0-9_]*):/)
    if (match) keys.add(match[1])
  }
  return keys
}

interface SchemaProperty {
  type?: string
  format?: string
  pattern?: string
  const?: unknown
  anyOf?: SchemaProperty[]
}

/**
 * Whether a schema property enforces `field: value`: on itself, or on every `anyOf` branch except
 * the empty string the chart accepts when an existing Secret or ESO supplies the value.
 */
function schemaEnforces(
  property: SchemaProperty,
  field: 'format' | 'pattern',
  value: string
): boolean {
  if (property[field] === value) return true
  const branches = property.anyOf ?? []
  return (
    branches.some((branch) => branch[field] === value) &&
    branches.every((branch) => branch[field] === value || branch.const === '')
  )
}

export function helmSchemaProblems(
  appEnvKeys: Set<string>,
  schemaProperties: Record<string, SchemaProperty>,
  settings: readonly DeploymentSetting[]
): string[] {
  return settings.flatMap((setting) => {
    if (!appEnvKeys.has(setting.key)) return []
    const property = schemaProperties[setting.key]
    const where = `helm/sim/values.schema.json app.env.${setting.key}`
    if (!property) return [`${where} is missing`]
    if (property.type !== 'string') return [`${where} must be of type string`]
    if (setting.kind === 'hexKey' && !schemaEnforces(property, 'pattern', HEX_KEY_PATTERN)) {
      return [`${where} must use the pattern ${HEX_KEY_PATTERN}`]
    }
    if (setting.kind === 'url' && !schemaEnforces(property, 'format', 'uri')) {
      return [`${where} must use format uri`]
    }
    return []
  })
}

/** Variable names in the first column of the page's `## Required` table. */
export function docsRequiredKeys(page: string): Set<string> {
  const section = page.split(/^## /m).find((part) => part.startsWith('Required'))
  if (!section) throw new Error('the environment-variables page has no ## Required section')
  return new Set([...section.matchAll(/^\| `([A-Z][A-Z0-9_]*)`/gm)].map((match) => match[1]))
}

export function docsProblems(page: string, settings: readonly DeploymentSetting[]): string[] {
  const expected = settings.filter((setting) => setting.required).map((setting) => setting.key)
  const actual = docsRequiredKeys(page)
  const file = 'environment-variables.mdx Required table'
  return [
    ...expected.filter((key) => !actual.has(key)).map((key) => `${file}: ${key} is missing`),
    ...[...actual]
      .filter((key) => !expected.includes(key))
      .map((key) => `${file}: ${key} is not a required setting`),
  ]
}

function read(path: string): string {
  return readFileSync(join(repoRoot, path), 'utf8')
}

function main(): void {
  const problems = [
    ...Object.entries(ENV_EXAMPLES).flatMap(([service, file]) =>
      envExampleProblems(
        file,
        read(file),
        DEPLOYMENT_SETTINGS.filter((setting) =>
          (setting.services as readonly string[]).includes(service)
        )
      )
    ),
    ...composeProblems(read('docker-compose.prod.yml'), DEPLOYMENT_SETTINGS),
    ...helmSchemaProblems(
      helmAppEnvKeys(read('helm/sim/values.yaml')),
      JSON.parse(read('helm/sim/values.schema.json')).properties.app.properties.env.properties,
      DEPLOYMENT_SETTINGS
    ),
    ...docsProblems(
      read('apps/docs/content/docs/platform/self-hosting/environment-variables.mdx'),
      DEPLOYMENT_SETTINGS
    ),
  ]
  if (problems.length > 0) {
    console.error(
      `Deployment surfaces disagree with packages/deployment-config/src/deployment-settings.ts:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`
    )
    process.exit(1)
  }
  console.log(`Deployment settings agree across ${DEPLOYMENT_SETTINGS.length} settings.`)
}

if (import.meta.main) main()
