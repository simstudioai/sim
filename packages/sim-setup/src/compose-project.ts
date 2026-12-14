import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { toRecordOrNull } from '@sim/utils/object'
import { parseEnv } from './env-files'

/** The file Compose merges over the base file when it runs without `-f`. */
const COMPOSE_OVERRIDE_FILE = 'docker-compose.override.yml'

/** Returns the stable Docker Compose project name for a new standalone installation. */
export function standaloneComposeProjectName(root: string): string {
  const digest = createHash('sha256').update(path.resolve(root)).digest('hex').slice(0, 12)
  return `sim-${digest}`
}

/** Reproduces Compose's directory-derived identity for installs created before names were stored. */
export function legacyComposeProjectName(root: string): string {
  const name = path
    .basename(path.resolve(root))
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
  if (!/^[a-z0-9]/.test(name)) {
    throw new Error(
      `Cannot derive the existing Compose project name from ${root}; set COMPOSE_PROJECT_NAME in its .env file.`
    )
  }
  return name
}

/** A Compose project as `docker compose ls` reports it, with its files in `-f` order. */
export interface ComposeProjectRecord {
  name: string
  files: string[]
}

/**
 * Parses `docker compose ls --format json`, or returns `null` when the output is
 * not that shape. `ConfigFiles` is comma-separated when a project was started
 * with several `-f` files.
 */
export function parseComposeProjects(output: string): ComposeProjectRecord[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(output)
  } catch {
    return null
  }
  if (!Array.isArray(parsed)) return null
  const projects: ComposeProjectRecord[] = []
  for (const item of parsed) {
    const record = toRecordOrNull(item)
    const name = record?.Name
    const configFiles = record?.ConfigFiles
    if (typeof name !== 'string' || typeof configFiles !== 'string') return null
    const files = configFiles
      .split(',')
      .map((file) => file.trim())
      .filter(Boolean)
    if (files.length === 0) return null
    projects.push({ name, files })
  }
  return projects
}

/** Every Compose project Docker knows about, or none when Docker cannot be queried. */
export function listComposeProjects(): ComposeProjectRecord[] {
  const result = spawnSync('docker', ['compose', 'ls', '-a', '--format', 'json'], {
    encoding: 'utf8',
  })
  if (result.status !== 0) return []
  return parseComposeProjects(result.stdout) ?? []
}

/** A resolved Compose file set and what was left out of it, for the caller to report. */
export interface ComposeFileSet {
  files: string[]
  warnings: string[]
}

/** Keeps the files still on disk, recording a warning for each one that is gone. */
function existingFiles(files: readonly string[], origin: string, warnings: string[]): string[] {
  const present = files.filter((file) => existsSync(file))
  for (const file of files) {
    if (!present.includes(file))
      warnings.push(`${file} ${origin} but no longer exists; leaving it out`)
  }
  return present
}

/**
 * The Compose files every operation on an install must pass, in order. Passing
 * `-f` turns off Compose's own `COMPOSE_FILE` and override-file lookup, so a
 * bare `-f <base>` silently drops overlays (Ollama, custom cron, external
 * database) and `up` recreates services without them. The set is, in order of
 * preference:
 *
 * 1. the files `docker compose ls` recorded for the project, minus any that no
 *    longer exist, as long as the base file survives,
 * 2. `COMPOSE_FILE` from the install's `.env`, split on `COMPOSE_PATH_SEPARATOR`
 *    (default: the OS path-list separator, as Compose does) and resolved against
 *    the install directory, when it includes the base file,
 * 3. the base file plus `docker-compose.override.yml` when that file exists.
 */
export function composeFileSet({
  baseFile,
  dir,
  recordedFiles = [],
}: {
  baseFile: string
  dir: string
  recordedFiles?: readonly string[]
}): ComposeFileSet {
  const base = path.resolve(baseFile)
  const warnings: string[] = []

  const recorded = existingFiles(recordedFiles, 'was recorded for this stack', warnings)
  if (recorded.some((file) => path.resolve(file) === base)) return { files: recorded, warnings }

  const envPath = path.join(dir, '.env')
  const env = existsSync(envPath)
    ? parseEnv(readFileSync(envPath, 'utf8'))
    : new Map<string, string>()
  const configured = env.get('COMPOSE_FILE')
  if (configured) {
    const separator = env.get('COMPOSE_PATH_SEPARATOR') || path.delimiter
    const listed = configured
      .split(separator)
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => path.resolve(dir, entry))
    const files = existingFiles(listed, `is listed in COMPOSE_FILE in ${envPath}`, warnings)
    if (files.includes(base)) return { files, warnings }
    warnings.push(
      `COMPOSE_FILE in ${envPath} does not include an existing ${path.basename(baseFile)}; ignoring it`
    )
  }

  const override = path.join(dir, COMPOSE_OVERRIDE_FILE)
  return { files: existsSync(override) ? [baseFile, override] : [baseFile], warnings }
}

/**
 * The `COMPOSE_FILE` value that reproduces `files` for the install in `dir`:
 * paths relative to it, joined with `separator` (the install's
 * `COMPOSE_PATH_SEPARATOR`, else the OS path-list separator Compose defaults to).
 * Saving it keeps overlays once `docker compose down` erases the record of them.
 */
export function composeFileEnvValue(
  files: readonly string[],
  dir: string,
  separator: string = path.delimiter
): string {
  return files.map((file) => path.relative(dir, file) || '.').join(separator)
}

/** Expands a Compose file set into its `-f` arguments. */
export function composeFileArgs(files: readonly string[]): string[] {
  return files.flatMap((file) => ['-f', file])
}
