import { db } from '@sim/db'
import { credential, environment, workspaceEnvironment } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { decryptSecret, encryptSecret } from '@/lib/core/security/encryption'
import { lockCredentialForAdminWrite } from '@/lib/credentials/access'
import { lockPersonalEnvMap, lockWorkspaceEnvMap } from '@/lib/credentials/env-locks'
import {
  createWorkspaceEnvCredentials,
  deletePersonalEnvCredentialForUser,
  deleteWorkspaceEnvCredentials,
  getUnwritableWorkspaceEnvKeys,
  upsertPersonalEnvCredentialForUser,
} from '@/lib/credentials/environment'
import { invalidateEffectiveDecryptedEnvCache } from '@/lib/environment/utils'

export interface SecretMutationResult {
  created: boolean
  updatedAt: Date
}

/** Stores one workspace secret without decrypting any existing value. */
export async function setWorkspaceSecret(params: {
  workspaceId: string
  name: string
  value: string
  userId: string
  /**
   * Teammate-facing note on the credential row. `undefined` leaves any existing
   * description untouched so rotating a value can't silently erase it; `null`
   * clears it.
   */
  description?: string | null
  /** Redaction opt-out on the credential row. `undefined` leaves the current setting. */
  unredacted?: boolean
}): Promise<SecretMutationResult> {
  const { workspaceId, name, value, userId, description, unredacted } = params
  const { encrypted } = await encryptSecret(value)
  const updatedAt = new Date()

  const created = await db.transaction(async (tx) => {
    await lockWorkspaceEnvMap(tx, workspaceId)
    if (
      (await getUnwritableWorkspaceEnvKeys(tx, { workspaceId, envKeys: [name], userId })).length
    ) {
      throw new OrchestrationError(
        'forbidden',
        'Credential admin permission required for this secret'
      )
    }
    const [row] = await tx
      .select({
        id: workspaceEnvironment.id,
        variables: workspaceEnvironment.variables,
        createdAt: workspaceEnvironment.createdAt,
      })
      .from(workspaceEnvironment)
      .where(eq(workspaceEnvironment.workspaceId, workspaceId))
      .limit(1)

    const variables = { ...((row?.variables as Record<string, string> | null) ?? {}) }
    const existed = Object.hasOwn(variables, name)
    variables[name] = encrypted

    await tx
      .insert(workspaceEnvironment)
      .values({
        id: row?.id ?? generateId(),
        workspaceId,
        variables,
        createdAt: row?.createdAt ?? updatedAt,
        updatedAt,
      })
      .onConflictDoUpdate({
        target: [workspaceEnvironment.workspaceId],
        set: { variables, updatedAt },
      })

    await createWorkspaceEnvCredentials({
      workspaceId,
      newKeys: existed ? [] : [name],
      rotatedKeys: existed ? [name] : [],
      actingUserId: userId,
      updatedAt,
      executor: tx,
    })
    await tx
      .update(credential)
      .set({
        updatedAt,
        ...(description !== undefined ? { description } : {}),
        ...(unredacted !== undefined ? { unredacted } : {}),
      })
      .where(
        and(
          eq(credential.workspaceId, workspaceId),
          eq(credential.type, 'env_workspace'),
          eq(credential.envKey, name)
        )
      )

    return !existed
  })

  invalidateEffectiveDecryptedEnvCache({ workspaceId })

  return { created, updatedAt }
}

/**
 * Updates one workspace secret's metadata, leaving its stored value untouched.
 *
 * Deliberately UPDATE-only: it never encrypts, never rewrites the environment
 * variables map, and never inserts a credential row, so restoring redaction on a
 * secret costs nothing and a metadata write can never conjure a secret that does
 * not exist. A write that matches no row returns `null` and the caller answers
 * not-found rather than creating one.
 *
 * The decrypted-env cache is still invalidated on a match: `unredacted` rides the
 * environment snapshot into every run's redaction catalog, so a stale entry would
 * keep printing a value the workspace just re-redacted.
 */
export async function updateWorkspaceSecretMetadata(params: {
  workspaceId: string
  name: string
  /** Must still be an admin of the secret when the write lands. */
  userId: string
  /** `undefined` leaves any existing description untouched; `null` clears it. */
  description?: string | null
  /** `undefined` leaves the current setting. */
  unredacted?: boolean
}): Promise<SecretMutationResult | null> {
  const { workspaceId, name, userId, description, unredacted } = params
  const updatedAt = new Date()

  const actorAccess = await db.transaction(async (tx) => {
    const [record] = await tx
      .select({ id: credential.id })
      .from(credential)
      .where(
        and(
          eq(credential.workspaceId, workspaceId),
          eq(credential.type, 'env_workspace'),
          eq(credential.envKey, name)
        )
      )
      .limit(1)
    if (!record) return 'not_found'
    const access = await lockCredentialForAdminWrite(tx, { credentialId: record.id, userId })
    if (access !== 'admin') return access
    await tx
      .update(credential)
      .set({
        updatedAt,
        ...(description !== undefined ? { description } : {}),
        ...(unredacted !== undefined ? { unredacted } : {}),
      })
      .where(eq(credential.id, record.id))
    return access
  })

  if (actorAccess === 'not_found') return null
  if (actorAccess === 'not_admin') {
    throw new OrchestrationError(
      'forbidden',
      'Credential admin permission required for this secret'
    )
  }

  invalidateEffectiveDecryptedEnvCache({ workspaceId })

  return { created: false, updatedAt }
}

/** Stores one caller-owned personal secret without decrypting any existing value. */
export async function setPersonalSecret(params: {
  userId: string
  name: string
  value: string
}): Promise<SecretMutationResult> {
  const { userId, name, value } = params
  const { encrypted } = await encryptSecret(value)
  const updatedAt = new Date()

  const created = await db.transaction(async (tx) => {
    await lockPersonalEnvMap(tx, userId)
    const [row] = await tx
      .select({ id: environment.id, variables: environment.variables })
      .from(environment)
      .where(eq(environment.userId, userId))
      .limit(1)

    const variables = { ...((row?.variables as Record<string, string> | null) ?? {}) }
    const existed = Object.hasOwn(variables, name)
    variables[name] = encrypted

    await tx
      .insert(environment)
      .values({
        id: row?.id ?? generateId(),
        userId,
        variables,
        updatedAt,
      })
      .onConflictDoUpdate({
        target: [environment.userId],
        set: { variables, updatedAt },
      })

    await upsertPersonalEnvCredentialForUser({
      userId,
      envKey: name,
      updatedAt,
      executor: tx,
    })

    return !existed
  })

  invalidateEffectiveDecryptedEnvCache({ userId })

  return { created, updatedAt }
}

/** Removes one workspace secret without reading or decrypting its value. */
export async function deleteWorkspaceSecret(params: {
  workspaceId: string
  name: string
}): Promise<boolean> {
  const { workspaceId, name } = params

  const deleted = await db.transaction(async (tx) => {
    await lockWorkspaceEnvMap(tx, workspaceId)
    const [row] = await tx
      .select({ variables: workspaceEnvironment.variables })
      .from(workspaceEnvironment)
      .where(eq(workspaceEnvironment.workspaceId, workspaceId))
      .limit(1)

    const variables = { ...((row?.variables as Record<string, string> | null) ?? {}) }
    if (!Object.hasOwn(variables, name)) return false
    delete variables[name]

    await tx
      .update(workspaceEnvironment)
      .set({ variables, updatedAt: new Date() })
      .where(eq(workspaceEnvironment.workspaceId, workspaceId))
    await deleteWorkspaceEnvCredentials({
      workspaceId,
      removedKeys: [name],
      executor: tx,
    })
    return true
  })

  if (!deleted) return false
  invalidateEffectiveDecryptedEnvCache({ workspaceId })
  return true
}

/**
 * The `expectUnset` names that already store a different value than the one being saved. The same
 * value means a retry of a save that landed without the caller hearing back, which replaces nothing.
 */
async function getAlreadySetKeys(
  existing: Record<string, string>,
  variables: Record<string, string>,
  expectUnset: readonly string[] = []
): Promise<string[]> {
  const expected = new Set(expectUnset)
  const alreadySet: string[] = []
  for (const [key, value] of Object.entries(variables)) {
    if (!expected.has(key) || !Object.hasOwn(existing, key)) continue
    const stored = await decryptSecret(existing[key]).catch(() => null)
    if (stored?.decrypted !== value) alreadySet.push(key)
  }
  return alreadySet
}

/**
 * Stores several workspace secrets at once: the values merge into the workspace's map, each new
 * key gets its credential row and each overwritten one its rotation (a legacy key with no record
 * gets one, an existing record its new `updatedAt`), all in one transaction under the map lock,
 * as {@link setWorkspaceSecret} does for one key.
 *
 * The caller has already checked the keys against what it read; the lock-held recheck returns the
 * keys `userId` may not write when a concurrent change made any unwritable, and writes nothing.
 * It also writes nothing, and returns the names, when any in `expectUnset` already has a different
 * value.
 */
export async function setWorkspaceSecrets(params: {
  workspaceId: string
  variables: Record<string, string>
  expectUnset?: readonly string[]
  userId: string
}): Promise<{ unwritable: string[] } | { alreadySet: string[] } | { totalKeys: number }> {
  const { workspaceId, variables, expectUnset, userId } = params
  const encryptedIncoming = Object.fromEntries(
    await Promise.all(
      Object.entries(variables).map(async ([key, value]) => {
        const { encrypted } = await encryptSecret(value)
        return [key, encrypted] as const
      })
    )
  )

  const saved = await db.transaction(async (tx) => {
    await lockWorkspaceEnvMap(tx, workspaceId)
    const unwritable = await getUnwritableWorkspaceEnvKeys(tx, {
      workspaceId,
      envKeys: Object.keys(variables),
      userId,
    })
    if (unwritable.length > 0) return { unwritable }

    const [existingRow] = await tx
      .select({ variables: workspaceEnvironment.variables })
      .from(workspaceEnvironment)
      .where(eq(workspaceEnvironment.workspaceId, workspaceId))
      .limit(1)
    const existing = (existingRow?.variables as Record<string, string> | null) ?? {}
    const alreadySet = await getAlreadySetKeys(existing, variables, expectUnset)
    if (alreadySet.length > 0) return { alreadySet }

    const merged = { ...existing, ...encryptedIncoming }
    const names = Object.keys(variables)
    const rotatedKeys = names.filter((key) => Object.hasOwn(existing, key))
    const updatedAt = new Date()

    await tx
      .insert(workspaceEnvironment)
      .values({
        id: generateId(),
        workspaceId,
        variables: merged,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [workspaceEnvironment.workspaceId],
        set: { variables: merged, updatedAt: new Date() },
      })

    /**
     * Inside the transaction because a value committed without its credential row cannot be
     * repaired by retrying: the key is in the map by then, so the next attempt reads it as
     * pre-existing, computes an empty `newKeys`, and never creates the row.
     */
    await createWorkspaceEnvCredentials({
      workspaceId,
      newKeys: names.filter((key) => !Object.hasOwn(existing, key)),
      rotatedKeys,
      actingUserId: userId,
      updatedAt,
      executor: tx,
    })
    if (rotatedKeys.length > 0) {
      await tx
        .update(credential)
        .set({ updatedAt })
        .where(
          and(
            eq(credential.workspaceId, workspaceId),
            eq(credential.type, 'env_workspace'),
            inArray(credential.envKey, rotatedKeys)
          )
        )
    }

    return { totalKeys: Object.keys(merged).length }
  })

  if ('totalKeys' in saved) invalidateEffectiveDecryptedEnvCache({ workspaceId })
  return saved
}

/**
 * Removes several workspace secrets at once, with their credential rows, under the map lock.
 * Returns the names it removed and how many keys remain, or `null` when none of `names` was
 * stored and nothing changed.
 *
 * Like {@link setWorkspaceSecrets}, it rechecks the keys under the lock and returns the ones
 * `userId` may not remove, writing nothing, when a concurrent change (a revoked credential admin)
 * made any of them off-limits since the caller checked.
 */
export async function deleteWorkspaceSecrets(params: {
  workspaceId: string
  names: string[]
  userId: string
}): Promise<{ unwritable: string[] } | { removed: string[]; remainingKeysCount: number } | null> {
  const { workspaceId, names, userId } = params

  const result = await db.transaction(async (tx) => {
    await lockWorkspaceEnvMap(tx, workspaceId)
    const unwritable = await getUnwritableWorkspaceEnvKeys(tx, {
      workspaceId,
      envKeys: names,
      userId,
    })
    if (unwritable.length > 0) return { unwritable }
    const [row] = await tx
      .select({ variables: workspaceEnvironment.variables })
      .from(workspaceEnvironment)
      .where(eq(workspaceEnvironment.workspaceId, workspaceId))
      .limit(1)
    if (!row) return null

    const variables = { ...((row.variables as Record<string, string> | null) ?? {}) }
    const removed = names.filter((name) => Object.hasOwn(variables, name))
    if (removed.length === 0) return null
    for (const name of removed) delete variables[name]

    await tx
      .update(workspaceEnvironment)
      .set({ variables, updatedAt: new Date() })
      .where(eq(workspaceEnvironment.workspaceId, workspaceId))
    await deleteWorkspaceEnvCredentials({ workspaceId, removedKeys: removed, executor: tx })

    return { removed, remainingKeysCount: Object.keys(variables).length }
  })

  if (result && 'removed' in result) invalidateEffectiveDecryptedEnvCache({ workspaceId })
  return result
}

/** Removes one caller-owned personal secret without reading or decrypting its value. */
export async function deletePersonalSecret(params: {
  userId: string
  name: string
}): Promise<boolean> {
  const { userId, name } = params

  const deleted = await db.transaction(async (tx) => {
    await lockPersonalEnvMap(tx, userId)
    const [row] = await tx
      .select({ variables: environment.variables })
      .from(environment)
      .where(eq(environment.userId, userId))
      .limit(1)

    const variables = { ...((row?.variables as Record<string, string> | null) ?? {}) }
    if (!Object.hasOwn(variables, name)) return false
    delete variables[name]

    await tx
      .update(environment)
      .set({ variables, updatedAt: new Date() })
      .where(eq(environment.userId, userId))
    await deletePersonalEnvCredentialForUser({ userId, envKey: name, executor: tx })
    return true
  })

  if (!deleted) return false
  invalidateEffectiveDecryptedEnvCache({ userId })
  return true
}
