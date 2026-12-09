import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SETUP_CONTEXT, type SetupContext } from './context'
import { archiveFile } from './env-files'

const COMPOSE_FILE = 'docker-compose.prod.yml'
const SIM_COMPOSE_MARKER = 'ghcr.io/simstudioai/simstudio'
const MANAGED_STATE_FILE = '.sim-setup.json'

/** Where the docs show keeping Compose customizations in an overlay file. */
export const OVERLAY_DOCS =
  'https://docs.sim.ai/platform/self-hosting/docker#external-postgresql-and-redis'

interface ManagedState {
  schemaVersion: 1
  composeSha256: string
}

function sha256(contents: string): string {
  return createHash('sha256').update(contents).digest('hex')
}

function readManagedState(root: string): ManagedState | null {
  const file = path.join(root, MANAGED_STATE_FILE)
  if (!existsSync(file)) return null
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('schemaVersion' in parsed) ||
    parsed.schemaVersion !== 1 ||
    !('composeSha256' in parsed) ||
    typeof parsed.composeSha256 !== 'string'
  ) {
    throw new Error(`${file} is not a valid sim-setup managed-state file`)
  }
  return { schemaVersion: 1, composeSha256: parsed.composeSha256 }
}

function writeManagedState(root: string, contents: string): void {
  const state: ManagedState = { schemaVersion: 1, composeSha256: sha256(contents) }
  writeFileSync(path.join(root, MANAGED_STATE_FILE), `${JSON.stringify(state, null, 2)}\n`)
}

function packagedComposeFile(): string {
  const moduleDirectory = path.dirname(fileURLToPath(import.meta.url))
  return path.basename(moduleDirectory) === 'src'
    ? path.resolve(moduleDirectory, '../../..', COMPOSE_FILE)
    : path.join(moduleDirectory, COMPOSE_FILE)
}

type ComposeFileState = 'current' | 'managed' | 'unmanaged' | 'edited'

/**
 * Classifies an existing Compose file against the packaged copy: `current` matches it,
 * `managed` is an unedited copy sim-setup wrote earlier, `unmanaged` is a Sim file sim-setup
 * never recorded (fetched by hand per the manual-install docs), and `edited` is a managed
 * file changed since sim-setup wrote it.
 */
function classifyComposeFile(
  root: string,
  destination: string,
  packaged: string
): ComposeFileState {
  const current = readFileSync(destination, 'utf8')
  if (current === packaged) return 'current'
  if (!current.includes(SIM_COMPOSE_MARKER)) {
    throw new Error(`${destination} exists but is not a recognized Sim Compose file`)
  }
  const managed = readManagedState(root)
  if (!managed) return 'unmanaged'
  return managed.composeSha256 === sha256(current) ? 'managed' : 'edited'
}

function readPackagedComposeFile(): { bundled: string; packaged: string } {
  const bundled = packagedComposeFile()
  if (!existsSync(bundled)) {
    throw new Error(`The sim-setup package is missing its bundled ${COMPOSE_FILE}`)
  }
  return { bundled, packaged: readFileSync(bundled, 'utf8') }
}

/**
 * Whether a published install holds a Sim Compose file that sim-setup never recorded and that
 * differs from the packaged copy, as after a manual install. Updating it needs adoption.
 */
export function hasUnmanagedComposeFile(context: SetupContext = SETUP_CONTEXT): boolean {
  if (context.kind === 'source') return false
  const destination = path.join(context.root, COMPOSE_FILE)
  if (!existsSync(destination)) return false
  const { packaged } = readPackagedComposeFile()
  return classifyComposeFile(context.root, destination, packaged) === 'unmanaged'
}

/**
 * Takes over a manually installed Compose file: moves it to a timestamped backup beside itself,
 * writes the packaged copy, and records it as managed. Returns the backup path.
 */
export function adoptUnmanagedComposeFile(context: SetupContext = SETUP_CONTEXT): string {
  if (!hasUnmanagedComposeFile(context)) {
    throw new Error(`${COMPOSE_FILE} in ${context.root} is not an unmanaged Sim Compose file`)
  }
  const destination = path.join(context.root, COMPOSE_FILE)
  const backup = archiveFile(destination)
  if (!backup) throw new Error(`${destination} disappeared before it could be backed up`)
  const { bundled, packaged } = readPackagedComposeFile()
  copyFileSync(bundled, destination)
  writeManagedState(context.root, packaged)
  return backup
}

/** Materializes the published Compose asset without overwriting user-customized files. */
export function ensureProductionComposeFile(context: SetupContext = SETUP_CONTEXT): string {
  const destination = path.join(context.root, COMPOSE_FILE)
  if (context.kind === 'source') {
    if (!existsSync(destination)) {
      throw new Error(`Sim source checkout is missing ${COMPOSE_FILE}`)
    }
    return destination
  }

  const { bundled, packaged } = readPackagedComposeFile()
  mkdirSync(context.root, { recursive: true })
  if (existsSync(destination)) {
    const existing = classifyComposeFile(context.root, destination, packaged)
    if (existing === 'current') {
      writeManagedState(context.root, packaged)
      return destination
    }
    if (existing === 'unmanaged') {
      throw new Error(
        `${destination} was not installed by sim-setup and differs from this version; run \`npx sim-setup update\` to back it up and replace it.`
      )
    }
    if (existing === 'edited') {
      throw new Error(
        `${destination} was edited after sim-setup installed it; move your changes to a Compose overlay (${OVERLAY_DOCS}) and restore the file, or delete it and ${MANAGED_STATE_FILE}, before updating.`
      )
    }
  }
  copyFileSync(bundled, destination)
  writeManagedState(context.root, packaged)
  return destination
}
