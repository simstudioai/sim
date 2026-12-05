import { AuditAction, AuditResourceType, recordAuditOnce } from '@sim/audit'
import type { AdminCredentialAccess, AdminPrincipal, Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { adminServiceCredential } from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { generateSecureToken } from '@sim/security/tokens'
import { generateId } from '@sim/utils/id'
import { and, asc, eq, gt } from 'drizzle-orm'
import type { z } from 'zod'
import { adminCredentialAudience } from '@/lib/admin/credentials/authentication'
import { requireAdminAccess } from '@/lib/admin/credentials/authorization'
import {
  adminCredentialAccessSchema,
  adminCredentialTarget,
  issueAdminCredentialInput,
  listAdminCredentialsInput,
} from '@/lib/admin/credentials/inputs'
import { adminCredentialOperations } from '@/lib/admin/credentials/operations'
import type { OperationUseCase } from '@/lib/core/application/operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'

const publicColumns = {
  id: adminServiceCredential.id,
  name: adminServiceCredential.name,
  audience: adminServiceCredential.audience,
  access: adminServiceCredential.access,
  createdAt: adminServiceCredential.createdAt,
  expiresAt: adminServiceCredential.expiresAt,
  revokedAt: adminServiceCredential.revokedAt,
}
type CredentialRecord = Pick<typeof adminServiceCredential.$inferSelect, keyof typeof publicColumns>
function presentCredential(record: CredentialRecord) {
  return {
    ...record,
    access: adminCredentialAccessSchema.parse(record.access),
    createdAt: record.createdAt.toISOString(),
    expiresAt: record.expiresAt.toISOString(),
    revokedAt: record.revokedAt?.toISOString() ?? null,
  }
}

type AdminOperation = (typeof adminCredentialOperations)[keyof typeof adminCredentialOperations]
function adminUseCase<const O extends AdminOperation, I, R>(
  operation: O,
  access: AdminCredentialAccess,
  execute: (input: I, principal: AdminPrincipal) => Promise<R>
): OperationUseCase<O, I, R> {
  return {
    operation,
    async execute({ principal, input }) {
      await requireAdminAccess(principal, access)
      if (principal.kind !== 'admin')
        throw new OrchestrationError('forbidden', 'Admin credential required')
      if (principal.credential.kind !== 'environment' || !principal.credential.humanEmail)
        throw new OrchestrationError('forbidden', 'Human Admin dashboard access required')
      return execute(input, principal)
    },
  }
}

export const issueAdminCredential = adminUseCase(
  adminCredentialOperations.issue,
  'write',
  async (raw: z.input<typeof issueAdminCredentialInput>, principal) => {
    const input = issueAdminCredentialInput.parse(raw)
    const createdAt = new Date()
    const secret = `sim_admin_${generateSecureToken(32)}`
    const credential = await db.transaction(async (tx) => {
      const [record] = await tx
        .insert(adminServiceCredential)
        .values({
          id: generateId(),
          name: input.name,
          audience: adminCredentialAudience(),
          tokenHash: sha256Hex(secret),
          access: input.access,
          createdAt,
          expiresAt: new Date(createdAt.getTime() + input.expiresInDays * 86_400_000),
        })
        .returning(publicColumns)
      if (!record) throw new Error('Admin credential insert returned no record')
      await recordAuditOnce(
        `admin-credential-issued:${record.id}`,
        {
          actorId: null,
          actorName: 'Admin dashboard',
          actorEmail:
            principal.credential.kind === 'environment'
              ? principal.credential.humanEmail
              : undefined,
          action: AuditAction.API_KEY_CREATED,
          resourceType: AuditResourceType.API_KEY,
          resourceId: record.id,
          resourceName: record.name,
          metadata: {
            adminCredential: principal.credential,
            credentialType: 'admin',
            access: record.access,
          },
        },
        tx
      )
      return presentCredential(record)
    })
    return { secret, credential }
  }
)

export const listAdminCredentials = adminUseCase(
  adminCredentialOperations.list,
  'read',
  async (raw: z.input<typeof listAdminCredentialsInput>) => {
    const input = listAdminCredentialsInput.parse(raw)
    const records = await db
      .select(publicColumns)
      .from(adminServiceCredential)
      .where(
        and(
          eq(adminServiceCredential.audience, adminCredentialAudience()),
          input.after ? gt(adminServiceCredential.id, input.after) : undefined
        )
      )
      .orderBy(asc(adminServiceCredential.id))
      .limit(input.limit + 1)
    const hasMore = records.length > input.limit
    const page = records.slice(0, input.limit)
    return {
      credentials: page.map(presentCredential),
      nextCursor: hasMore ? (page.at(-1)?.id ?? null) : null,
    }
  }
)

export const revokeAdminCredential = adminUseCase(
  adminCredentialOperations.revoke,
  'write',
  async (raw: z.input<typeof adminCredentialTarget>, principal) => {
    const input = adminCredentialTarget.parse(raw)
    return db.transaction(async (tx) => {
      const [record] = await tx
        .select(publicColumns)
        .from(adminServiceCredential)
        .where(
          and(
            eq(adminServiceCredential.id, input.credentialId),
            eq(adminServiceCredential.audience, adminCredentialAudience())
          )
        )
        .for('update')
        .limit(1)
      if (!record) throw new OrchestrationError('not_found', 'Admin credential not found')
      if (record.revokedAt === null) {
        const revokedAt = new Date()
        await tx
          .update(adminServiceCredential)
          .set({ revokedAt })
          .where(eq(adminServiceCredential.id, record.id))
        await recordAuditOnce(
          `admin-credential-revoked:${record.id}`,
          {
            actorId: null,
            actorName: 'Admin dashboard',
            actorEmail:
              principal.credential.kind === 'environment'
                ? principal.credential.humanEmail
                : undefined,
            action: AuditAction.API_KEY_REVOKED,
            resourceType: AuditResourceType.API_KEY,
            resourceId: record.id,
            resourceName: record.name,
            metadata: { adminCredential: principal.credential, credentialType: 'admin' },
          },
          tx
        )
      }
      return { success: true as const }
    })
  }
)

/** Introspection exposes only the caller's current identity, never credential material. */
export const readCurrentAdminCredential: OperationUseCase<
  typeof adminCredentialOperations.current,
  Record<string, never>,
  { principal: AdminPrincipal }
> = {
  operation: adminCredentialOperations.current,
  async execute({ principal }: { principal: Principal }) {
    if (principal.kind !== 'admin')
      throw new OrchestrationError('forbidden', 'Admin credential required')
    await requireAdminAccess(principal, 'read')
    return { principal }
  },
}
