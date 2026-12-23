import { readFileSync, unlinkSync } from 'node:fs'
import { writeJsonFileAtomicallySync } from '@/main/atomic-json-file'
import { canonicalOrigin, validateOriginInput } from '@/main/config'

const RECOVERY_MARKER_VERSION = 2
export type AccountDataTeardownKind = 'account' | 'deployment'

interface AccountDataRecoveryMarker {
  kind: AccountDataTeardownKind
  origin: string | null
  /**
   * Whether the session ended by itself, so recovery may leave the built-in
   * browser's profile for its owner. Absent means wipe: a sign-out, a server
   * switch, or a marker from before this was recorded.
   */
  keepsBrowserProfile: boolean
}

let generation = 0
let teardownRequired = false
let teardownKind: AccountDataTeardownKind | null = null
let teardownOrigin: string | null = null
let recoveryMarkerPath: string | null = null
let durableTeardownKind: AccountDataTeardownKind | null = null
let durableTeardownOrigin: string | null = null
let teardownKeepsBrowserProfile = false
let durableKeepsBrowserProfile = false
const activeMutations = new Set<Promise<unknown>>()

class ExpiredAccountDataOperationError extends Error {
  constructor() {
    super('The account-data operation expired during teardown.')
    this.name = 'ExpiredAccountDataOperationError'
  }
}

export function captureAccountDataGeneration(): number {
  return generation
}

/** Expires work already in progress without changing whether new work is admitted. */
export function advanceAccountDataGeneration(): void {
  generation += 1
}

/** Restores the fail-closed teardown state before account-bearing stores open. */
export function initializeAccountDataRecovery(filePath: string | null): boolean {
  recoveryMarkerPath = filePath
  const marker = filePath ? readRecoveryMarker(filePath) : null
  const recoveryRequired = marker !== null
  if (recoveryRequired && !teardownRequired) {
    advanceAccountDataGeneration()
  }
  teardownRequired = recoveryRequired
  teardownKind = marker?.kind ?? null
  teardownOrigin = marker?.origin ?? null
  durableTeardownKind = marker?.kind ?? null
  durableTeardownOrigin = marker?.origin ?? null
  teardownKeepsBrowserProfile = marker?.keepsBrowserProfile ?? false
  durableKeepsBrowserProfile = teardownKeepsBrowserProfile
  return recoveryRequired
}

export function invalidateAccountDataOperations(): void {
  advanceAccountDataGeneration()
  teardownRequired = true
}

/**
 * Persists recovery intent before invalidating account-data work.
 * `keepsBrowserProfile` marks a session that ended by itself; once a teardown
 * wipes the browser profile, joining it cannot make it keep the profile again.
 */
export function beginAccountDataTeardown(
  kind: AccountDataTeardownKind,
  origin: string,
  { keepsBrowserProfile = false }: { keepsBrowserProfile?: boolean } = {}
): boolean {
  const validated = validateOriginInput(origin)
  if (!validated.ok) return false
  const targetOrigin = canonicalOrigin(validated.origin)
  if (teardownRequired && teardownOrigin !== targetOrigin) return false
  const effectiveKind = kind === 'account' || teardownKind === 'account' ? 'account' : 'deployment'
  const keeps =
    effectiveKind === 'account' &&
    keepsBrowserProfile &&
    (!teardownRequired || teardownKeepsBrowserProfile)
  if (!persistAccountDataRecoveryMarker(effectiveKind, targetOrigin, keeps)) return false
  const wasRequired = teardownRequired
  teardownKind = effectiveKind
  teardownOrigin = targetOrigin
  teardownKeepsBrowserProfile = keeps
  teardownRequired = true
  if (!wasRequired) advanceAccountDataGeneration()
  return true
}

export function isAccountDataTeardownRequired(): boolean {
  return teardownRequired
}

export function getAccountDataTeardownKind(): AccountDataTeardownKind | null {
  return teardownKind
}

export function getAccountDataTeardownOrigin(): string | null {
  return teardownOrigin
}

/** Whether the interrupted teardown was a session ending by itself, which keeps the browser. */
export function accountDataTeardownKeepsBrowserProfile(): boolean {
  return teardownRequired && teardownKeepsBrowserProfile
}

/**
 * Records on disk that the teardown under way is a sign-out, so recovery
 * wipes the browser profile. False when that could not be written.
 */
export function markAccountDataTeardownSignedOut(): boolean {
  if (!teardownRequired) return true
  // Before the write, so a retry at quit writes the wipe even if this one fails.
  teardownKeepsBrowserProfile = false
  // Nothing to write once the marker on disk says wipe; a retry after a failed write writes again.
  if (!durableKeepsBrowserProfile) return true
  if (teardownKind === null || teardownOrigin === null) return false
  return persistAccountDataRecoveryMarker(teardownKind, teardownOrigin, false)
}

/** Retries marker persistence so shutdown cannot lose an incomplete teardown. */
export function prepareAccountDataTeardownForQuit(): boolean {
  return (
    !teardownRequired ||
    (teardownKind !== null &&
      teardownOrigin !== null &&
      persistAccountDataRecoveryMarker(teardownKind, teardownOrigin, teardownKeepsBrowserProfile))
  )
}

export interface AccountDataRecoveryStore {
  label: string
  clear: () => void | Promise<void>
}

/** Retries every erasure from an interrupted teardown without restoring stores first. */
export async function retryAccountDataTeardown(
  stores: readonly AccountDataRecoveryStore[]
): Promise<readonly string[]> {
  if (!teardownRequired) return []
  await waitForAccountDataMutations()
  const outcomes = await Promise.allSettled(
    stores.map(({ clear }) => Promise.resolve().then(clear))
  )
  const failures = outcomes.flatMap((outcome, index) =>
    outcome.status === 'rejected' ? [stores[index].label] : []
  )
  if (failures.length === 0) {
    completeAccountDataTeardown()
  }
  return failures
}

export function isAccountDataGenerationCurrent(capturedGeneration: number): boolean {
  return !teardownRequired && capturedGeneration === generation
}

/** Allows account-data mutations again only after every sensitive store was erased. */
export function completeAccountDataTeardown(): void {
  if (recoveryMarkerPath) {
    try {
      unlinkSync(recoveryMarkerPath)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
    }
  }
  durableTeardownKind = null
  durableTeardownOrigin = null
  durableKeepsBrowserProfile = false
  teardownRequired = false
  teardownKind = null
  teardownOrigin = null
  teardownKeepsBrowserProfile = false
}

/** Commits a server switch and clears its marker without weakening an account wipe. */
export function completeDeploymentScopedTeardown(commit: () => boolean): boolean {
  if (teardownKind !== 'deployment') return false
  if (!commit()) return false
  completeAccountDataTeardown()
  return true
}

/** Tracks a persistent mutation so teardown waits for it to settle. */
export async function runAccountDataMutation<T>(
  capturedGeneration: number,
  operation: () => Promise<T>
): Promise<T> {
  if (!isAccountDataGenerationCurrent(capturedGeneration)) {
    throw new ExpiredAccountDataOperationError()
  }
  const pending = operation()
  activeMutations.add(pending)
  try {
    return await pending
  } finally {
    activeMutations.delete(pending)
  }
}

/** Waits until commits already admitted for the outgoing account have settled. */
export async function waitForAccountDataMutations(): Promise<void> {
  while (activeMutations.size > 0) {
    await Promise.allSettled([...activeMutations])
  }
}

function persistAccountDataRecoveryMarker(
  kind: AccountDataTeardownKind,
  origin: string,
  keepsBrowserProfile: boolean
): boolean {
  if (
    durableTeardownOrigin === origin &&
    durableKeepsBrowserProfile === keepsBrowserProfile &&
    (durableTeardownKind === 'account' ||
      (durableTeardownKind === 'deployment' && kind === 'deployment'))
  ) {
    return true
  }
  if (!recoveryMarkerPath) return false
  try {
    writeJsonFileAtomicallySync(recoveryMarkerPath, {
      version: RECOVERY_MARKER_VERSION,
      kind,
      origin,
      ...(keepsBrowserProfile ? { keepsBrowserProfile: true } : {}),
    })
    durableTeardownKind = kind
    durableTeardownOrigin = origin
    durableKeepsBrowserProfile = keepsBrowserProfile
    return true
  } catch {
    return false
  }
}

function readRecoveryMarker(filePath: string): AccountDataRecoveryMarker | null {
  let raw: string
  try {
    raw = readFileSync(filePath, 'utf8')
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? null
      : { kind: 'account', origin: null, keepsBrowserProfile: false }
  }

  try {
    const parsed = JSON.parse(raw) as {
      kind?: unknown
      origin?: unknown
      version?: unknown
      keepsBrowserProfile?: unknown
    }
    if (
      parsed.version !== RECOVERY_MARKER_VERSION ||
      (parsed.kind !== 'account' && parsed.kind !== 'deployment') ||
      typeof parsed.origin !== 'string'
    ) {
      return { kind: 'account', origin: null, keepsBrowserProfile: false }
    }
    const validated = validateOriginInput(parsed.origin)
    if (!validated.ok || canonicalOrigin(validated.origin) !== parsed.origin) {
      return { kind: 'account', origin: null, keepsBrowserProfile: false }
    }
    return {
      kind: parsed.kind,
      origin: parsed.origin,
      keepsBrowserProfile: parsed.kind === 'account' && parsed.keepsBrowserProfile === true,
    }
  } catch {
    return { kind: 'account', origin: null, keepsBrowserProfile: false }
  }
}
