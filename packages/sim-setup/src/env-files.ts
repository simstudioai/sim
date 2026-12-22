import { existsSync, readFileSync, renameSync } from 'node:fs'
import path from 'node:path'
import {
  deploymentSettingKeys,
  isGeneratedSetting,
  isLengthCheckedSecret,
} from '@sim/deployment-config/deployment-settings'
import {
  type EnvCapabilityValues,
  getRedisConfigurationError,
} from '@sim/deployment-config/env-capabilities'
import { isHexEncryptionKey } from '@sim/security/encryption'
import { generateRandomHex } from '@sim/utils/random'
import { writeTextFileAtomic } from './atomic-file'
import { SETUP_CONTEXT } from './context'
import { SetupError } from './errors'

export const ROOT = SETUP_CONTEXT.root

export type EnvTarget = 'sim' | 'realtime' | 'db' | 'root'

const ENV_PATHS: Record<EnvTarget, string> = {
  sim: path.join(ROOT, 'apps/sim/.env'),
  realtime: path.join(ROOT, 'apps/realtime/.env'),
  db: path.join(ROOT, 'packages/db/.env'),
  root: path.join(ROOT, '.env'),
}

const EXAMPLE_PATHS: Partial<Record<EnvTarget, string>> = {
  sim: path.join(ROOT, 'apps/sim/.env.example'),
  realtime: path.join(ROOT, 'apps/realtime/.env.example'),
  db: path.join(ROOT, 'packages/db/.env.example'),
}

/** Keys that must be byte-identical between apps/sim/.env and apps/realtime/.env. */
export const SHARED_KEYS = deploymentSettingKeys((setting) => setting.services.includes('realtime'))

/** Keys setup generates as random values and keeps once usable. */
export const SECRET_KEYS = deploymentSettingKeys(isGeneratedSetting)

const SECRET_KEY_SET: ReadonlySet<string> = new Set(SECRET_KEYS)

/** Whether setup generates `key` as a random value. */
export function isSecretKey(key: string): boolean {
  return SECRET_KEY_SET.has(key)
}

/**
 * Required secrets an existing install may lack, because the production Compose file began
 * requiring them after it was created. Each is safe to create for an install with data:
 * `CRON_SECRET` only authenticates the scheduler, and API keys stored before
 * `API_ENCRYPTION_KEY` was set stay readable. `docker-compose.local.yml` leaves both optional;
 * keep this list in step with which of them it requires.
 */
export const LATE_REQUIRED_SECRET_KEYS: readonly string[] = ['API_ENCRYPTION_KEY', 'CRON_SECRET']

/**
 * Refuses a key exported empty in this shell: Compose reads it over `.env`, and an empty value
 * counts as unset there, so whatever setup writes to `.env` for it would not apply.
 */
export function rejectEmptyExports(keys: readonly string[]): void {
  const empty = keys.find((key) => process.env[key] === '')
  if (!empty) return
  throw new SetupError(
    `${empty} is exported but empty in this shell, and Compose reads it over .env.`,
    [`run unset ${empty}, then try again`]
  )
}

/** Keys whose value must parse as a URL. */
const URL_KEYS: ReadonlySet<string> = new Set(
  deploymentSettingKeys((setting) => setting.kind === 'url')
)

/** The dev defaults in docker-compose.local.yml; `.env.example` stubs start with `your_`. */
const PLACEHOLDER_VALUES = new Set([
  'dev-secret-at-least-32-characters-long',
  'dev-internal-api-secret-min-32-chars',
  'dev-cron-secret-at-least-32-characters',
])

export interface EnvFile {
  target: EnvTarget
  path: string
  exists: boolean
  content: string
  vars: Map<string, string>
  /** Each value as written in the file, quotes and escapes included. */
  verbatim: Map<string, string>
}

const LINE_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/

/** The value as written: a quoted value up to its closing quote, else up to an inline comment. */
function verbatimValue(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const end = trimmed.indexOf(trimmed[0], 1)
    return end === -1 ? trimmed : trimmed.slice(0, end + 1)
  }
  return trimmed.replace(/\s+#.*$/, '').trim()
}

function parseValue(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const quote = trimmed[0]
    const end = trimmed.indexOf(quote, 1)
    const inner = end === -1 ? trimmed.slice(1) : trimmed.slice(1, end)
    return quote === '"' ? inner.replaceAll('\\$', '$') : inner
  }
  return trimmed.replace(/\s+#.*$/, '').trim()
}

function parseVerbatim(content: string): Map<string, string> {
  const verbatim = new Map<string, string>()
  for (const line of content.split('\n')) {
    const match = LINE_RE.exec(line)
    if (match) verbatim.set(match[1], verbatimValue(match[2]))
  }
  return verbatim
}

export function parseEnv(content: string): Map<string, string> {
  return new Map([...parseVerbatim(content)].map(([key, written]) => [key, parseValue(written)]))
}

/**
 * Whether `key` is written with an unescaped `$`, a reference Next, Bun, and
 * Compose expand against the file it sits in. Its parsed value is the reference
 * text, not what the app receives.
 */
export function holdsReference(file: EnvFile, key: string): boolean {
  return /(^|[^\\])\$/.test(file.verbatim.get(key) ?? '')
}

export function readEnvFile(target: EnvTarget): EnvFile {
  const filePath = ENV_PATHS[target]
  const exists = existsSync(filePath)
  const content = exists ? readFileSync(filePath, 'utf8') : ''
  return {
    target,
    path: filePath,
    exists,
    content,
    vars: parseEnv(content),
    verbatim: parseVerbatim(content),
  }
}

/**
 * Quotes a value only when `#`, `$`, edge whitespace, or a leading quote would
 * change it for `parseValue`, Next's dotenv, Bun, or Docker Compose. Single quotes
 * are preferred because all four read them literally, except `$`: Next and Bun
 * expand `$NAME` even inside single quotes, and the one spelling all four read as a
 * literal `$` is `\$` inside double quotes.
 */
function spellEnvValue(value: string): { text: string } | { refusal: string } {
  if (/[\r\n]/.test(value)) return { refusal: 'it contains a line break' }
  if (value.includes('$')) {
    if (/["\\`]/.test(value)) {
      return { refusal: 'it mixes $ with a double quote, backslash, or backtick' }
    }
    return { text: `"${value.replaceAll('$', '\\$')}"` }
  }
  if (value === value.trim() && !value.includes('#') && !/^["'`]/.test(value)) {
    return { text: value }
  }
  if (!value.includes("'")) return { text: `'${value}'` }
  if (!/["\\`]/.test(value)) return { text: `"${value}"` }
  return { refusal: 'it mixes quotes with a # or edge whitespace' }
}

/** Why `upsertEnv` cannot write `value` so every loader reads it back unchanged, if it cannot. */
export function envValueRefusal(value: string): string | undefined {
  const spelling = spellEnvValue(value)
  return 'refusal' in spelling ? spelling.refusal : undefined
}

function formatEnvValue(key: string, value: string): string {
  const spelling = spellEnvValue(value)
  if ('refusal' in spelling) {
    throw new Error(`${key} cannot be written to an environment file: ${spelling.refusal}`)
  }
  return spelling.text
}

/**
 * Sets a key in env-file content: replaces the active line, uncomments a
 * commented-out line, or appends. Returns the new content.
 */
export function upsertEnv(content: string, key: string, value: string): string {
  return upsertEnvText(content, key, formatEnvValue(key, value))
}

function upsertEnvText(content: string, key: string, text: string): string {
  const lines = content.split('\n')
  const activeRe = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`)
  const commentedRe = new RegExp(`^#\\s*${key}\\s*=`)
  const activeIndexes = lines.flatMap((line, index) => (activeRe.test(line) ? [index] : []))
  if (activeIndexes.length > 1) {
    throw new Error(`Duplicate active ${key} entries found in environment file`)
  }
  const activeIdx = activeIndexes[0] ?? -1
  const idx = activeIdx !== -1 ? activeIdx : lines.findIndex((l) => commentedRe.test(l))
  const newLine = `${key}=${text}`
  if (idx === -1) {
    const trailing = lines.length > 0 && lines[lines.length - 1] === ''
    if (trailing) lines.splice(lines.length - 1, 0, newLine)
    else lines.push(newLine)
  } else {
    lines[idx] = newLine
  }
  return lines.join('\n')
}

/** The variables a value as written refers to. */
function referencedNames(written: string | undefined): string[] {
  return [...(written ?? '').matchAll(/(?<!\\)\$\{?(\w+)/g)].map(([, name]) => name)
}

/**
 * Applies removals and replacements to one in-memory snapshot before it is written. A value read
 * from a reference goes back as that reference, and the variables it uses are not removed.
 */
export function reconcileEnvContent(
  content: string,
  remove: readonly string[],
  values: Record<string, string>
): string {
  const verbatim = parseVerbatim(content)
  // A bare `$name` the file does not define is more likely a literal `$` someone is correcting.
  const isReference = (written: string) =>
    referencedNames(written).some((name) => written.includes('${') || verbatim.has(name))
  let reconciled = content
  for (const [key, value] of Object.entries(values)) {
    const current = verbatim.get(key)
    const sources = current === undefined ? [...verbatim.values()] : [current]
    const reference = sources.find((text) => isReference(text) && parseValue(text) === value)
    if (reference && reference === current) continue
    reconciled = upsertEnvText(reconciled, key, reference ?? formatEnvValue(key, value))
  }
  const removalKeys = new Set(remove)
  const updated = parseVerbatim(reconciled)
  const kept = new Set(Object.keys(values))
  for (const key of kept) {
    removalKeys.delete(key)
    for (const name of referencedNames(updated.get(key))) kept.add(name)
  }
  return reconciled
    .split('\n')
    .filter((line) => {
      const match = LINE_RE.exec(line)
      return !match || !removalKeys.has(match[1])
    })
    .join('\n')
}

/** Computes removals and replacements before writing the env file once. */
export function reconcileEnvValues(
  target: EnvTarget,
  remove: readonly string[],
  values: Record<string, string>
): void {
  const filePath = ENV_PATHS[target]
  let content: string
  if (existsSync(filePath)) {
    content = readFileSync(filePath, 'utf8')
  } else {
    const example = EXAMPLE_PATHS[target]
    content = example && existsSync(example) ? readFileSync(example, 'utf8') : ''
  }
  writeEnvFile(filePath, reconcileEnvContent(content, remove, values))
}

/** Atomically replaces a secret-bearing env file with owner-only permissions. */
export function writeEnvFile(filePath: string, contents: string): void {
  writeTextFileAtomic(filePath, contents, { mode: 0o600 })
}

/** Writes values into an env file, seeding a missing file from its .env.example. */
export function writeEnvValues(target: EnvTarget, values: Record<string, string>): void {
  reconcileEnvValues(target, [], values)
}

export function archiveEnvFile(target: EnvTarget): string | null {
  return archiveFile(ENV_PATHS[target])
}

/** Archives an existing file next to itself and returns the backup path. */
export function archiveFile(filePath: string): string | null {
  if (!existsSync(filePath)) return null
  const backup = `${filePath}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`
  renameSync(filePath, backup)
  return backup
}

export function generateSecret(): string {
  return generateRandomHex(64)
}

/**
 * `ENCRYPTION_KEY` and `API_ENCRYPTION_KEY` are read as raw AES-256 material,
 * so the app requires exactly 64 hex characters and throws on anything else
 * (`lib/core/security/encryption.ts`, `lib/api-key/crypto.ts`). A merely-long
 * passphrase passes a length check and then fails every encryption path at
 * runtime, so those two are validated on format rather than length.
 *
 * Lives here so setup (which replaces an unusable secret) and doctor (which
 * reports one) apply the same rule — they disagreed while it was duplicated.
 */
export const HEX_SECRET_KEYS: ReadonlySet<string> = new Set<string>(
  deploymentSettingKeys((setting) => setting.kind === 'hexKey')
)

/** Secrets the app and realtime hold to 32 characters; `CRON_SECRET` works at any length. */
const LENGTH_CHECKED_SECRET_KEYS: ReadonlySet<string> = new Set<string>(
  deploymentSettingKeys(isLengthCheckedSecret)
)

/** Whether the app accepts `value` for the generated secret `key`. */
export function isUsableSecret(key: string, value: string): boolean {
  if (isPlaceholder(value)) return false
  if (HEX_SECRET_KEYS.has(key)) return isHexEncryptionKey(value)
  return !LENGTH_CHECKED_SECRET_KEYS.has(key) || value.length >= 32
}

/** Whether a secret the app accepts is still shorter than the 32 characters setup generates. */
export function isShortSecret(key: string, value: string): boolean {
  return isSecretKey(key) && !HEX_SECRET_KEYS.has(key) && value.length < 32
}

/** Human-readable reason a secret is unusable, for doctor's finding message. */
export function secretRequirement(key: string): string {
  return HEX_SECRET_KEYS.has(key)
    ? 'must be exactly 64 hex characters (32-byte AES key)'
    : 'must be at least 32 characters'
}

export type SettingValueProblem =
  | { reason: 'placeholder' }
  | { reason: 'invalid secret' }
  | { reason: 'invalid URL' }
  | { reason: 'invalid Redis configuration'; detail: string }

/**
 * What the app would reject in the set `value` of the deployment setting `key`, or `undefined`
 * when it accepts it. `values` holds the rest of the configuration, which Redis is judged with.
 * Doctor and `config` both judge values here so they cannot disagree.
 */
export function settingValueProblem(
  key: string,
  value: string,
  values: EnvCapabilityValues
): SettingValueProblem | undefined {
  if (isPlaceholder(value)) return { reason: 'placeholder' }
  if (isSecretKey(key)) {
    return isUsableSecret(key, value) ? undefined : { reason: 'invalid secret' }
  }
  if (URL_KEYS.has(key)) {
    try {
      new URL(value)
      return undefined
    } catch {
      return { reason: 'invalid URL' }
    }
  }
  if (key === 'REDIS_URL') {
    const detail = getRedisConfigurationError(values)
    return detail ? { reason: 'invalid Redis configuration', detail } : undefined
  }
  return undefined
}

export function isPlaceholder(value: string): boolean {
  return PLACEHOLDER_VALUES.has(value) || value.startsWith('your_') || value.startsWith('your-')
}
