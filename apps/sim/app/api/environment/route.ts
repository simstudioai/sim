import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import { environment } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { type NextRequest, NextResponse } from 'next/server'
import { savePersonalEnvironmentContract } from '@/lib/api/contracts/environment'
import { parseRequest } from '@/lib/api/server'
import { getSession } from '@/lib/auth'
import { memberOrganizationMetadata } from '@/lib/auth/member-organization-metadata'
import { decryptSecret, encryptSecret } from '@/lib/core/security/encryption'
import { countLabel } from '@/lib/core/utils/count-label'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { lockPersonalEnvMap } from '@/lib/credentials/env-locks'
import { syncPersonalEnvCredentialsForUser } from '@/lib/credentials/environment'
import type { DbTransaction } from '@/lib/db/types'
import type { EnvironmentVariable } from '@/lib/environment/api'
import { capabilityRefusalResponse } from '@/lib/permission-groups/capability-response'
import { isCapabilityWithheldForUserInTx } from '@/lib/permission-groups/user-scope.server'
import { captureServerEvent } from '@/lib/posthog/server'

const logger = createLogger('EnvironmentAPI')

/**
 * Whether the signed-in person's group withholds secrets management, decided in
 * `tx` and held until it commits, so the read or write made in the same
 * transaction cannot outlive a group change. Personal secrets name no
 * workspace, so the organization's default group decides. Session-only, so the
 * person is acting.
 *
 * permission-group-enforced: secrets.manage — the personal secrets route never enters the workspace funnel.
 */
function secretsManagementWithheld(
  tx: DbTransaction,
  userId: string,
  attempt?: string
): Promise<boolean> {
  return isCapabilityWithheldForUserInTx(tx, userId, 'secrets.manage', { grants: true, attempt })
}

export const POST = withRouteHandler(async (req: NextRequest) => {
  try {
    const session = await getSession()
    if (!session?.user?.id) {
      logger.warn('Unauthorized environment variables update attempt')
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const parsed = await parseRequest(
      savePersonalEnvironmentContract,
      req,
      {},
      {
        validationErrorResponse: (error) => {
          logger.warn('Invalid environment variables data', { errors: error.issues })
          return NextResponse.json(
            { error: 'Invalid request data', details: error.issues },
            { status: 400 }
          )
        },
      }
    )
    if (!parsed.success) return parsed.response

    const { variables } = parsed.data.body

    const encryptedVariables = await Promise.all(
      Object.entries(variables).map(async ([key, value]) => {
        const { encrypted } = await encryptSecret(value)
        return [key, encrypted] as const
      })
    ).then((entries) => Object.fromEntries(entries))

    /**
     * A wholesale replace still takes the map lock: without it this can land
     * between another writer's read and its write-back, and that writer then
     * persists a map derived from the pre-replace state, discarding this one
     * entirely.
     *
     * The reconcile below opens its own transaction and re-reads the map
     * under this same lock so a later save cannot be undone by stale keys.
     */
    const withheld = await db.transaction(async (tx) => {
      if (await secretsManagementWithheld(tx, session.user.id, 'personal_secrets.save')) return true
      await lockPersonalEnvMap(tx, session.user.id)

      await tx
        .insert(environment)
        .values({
          id: generateId(),
          userId: session.user.id,
          variables: encryptedVariables,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [environment.userId],
          set: {
            variables: encryptedVariables,
            updatedAt: new Date(),
          },
        })
      return false
    })
    if (withheld) return capabilityRefusalResponse('secrets.manage')

    await syncPersonalEnvCredentialsForUser({
      userId: session.user.id,
    })

    const organization = await memberOrganizationMetadata(session.user.id)
    recordAudit({
      actorId: session.user.id,
      actorName: session.user.name,
      actorEmail: session.user.email,
      action: AuditAction.ENVIRONMENT_UPDATED,
      resourceType: AuditResourceType.ENVIRONMENT,
      resourceId: session.user.id,
      description: `Updated ${countLabel(Object.keys(variables).length, 'personal environment variable')}`,
      metadata: {
        variableCount: Object.keys(variables).length,
        scope: 'personal',
        ...organization,
      },
      request: req,
    })

    captureServerEvent(session.user.id, 'environment_updated', {
      key_count: Object.keys(variables).length,
      scope: 'personal',
    })

    return NextResponse.json({ success: true })
  } catch (error) {
    logger.error('Error updating environment variables', error)
    return NextResponse.json({ error: 'Failed to update environment variables' }, { status: 500 })
  }
})

export const GET = withRouteHandler(async () => {
  try {
    const session = await getSession()
    if (!session?.user?.id) {
      logger.warn('Unauthorized environment variables access attempt')
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const userId = session.user.id

    const result = await db.transaction(async (tx) =>
      (await secretsManagementWithheld(tx, userId))
        ? null
        : tx.select().from(environment).where(eq(environment.userId, userId)).limit(1)
    )
    if (!result) return capabilityRefusalResponse('secrets.manage')

    if (!result.length || !result[0].variables) {
      return NextResponse.json({ data: {} }, { status: 200 })
    }

    const encryptedVariables = result[0].variables as Record<string, string>

    const decryptedEntries = await Promise.all(
      Object.entries(encryptedVariables).map(async ([key, encryptedValue]) => {
        try {
          const { decrypted } = await decryptSecret(encryptedValue)
          return [key, { key, value: decrypted }] as const
        } catch {
          logger.error('Could not decrypt a personal environment variable', { key })
          return [key, { key, value: '' }] as const
        }
      })
    )
    const decryptedVariables = Object.fromEntries(decryptedEntries) as Record<
      string,
      EnvironmentVariable
    >

    return NextResponse.json({ data: decryptedVariables }, { status: 200 })
  } catch (error) {
    logger.error('Environment fetch error', error)
    return NextResponse.json({ error: toError(error).message }, { status: 500 })
  }
})
