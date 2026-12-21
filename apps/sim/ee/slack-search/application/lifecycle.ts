import { AuditAction, AuditResourceType } from '@sim/audit'
import { db } from '@sim/db'
import { credential, slackSearchInstallation, slackSearchTurn } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { recordUseCaseAuditTx } from '@/lib/core/application/authorized-workspace-use-case'
import type { OperationUseCase } from '@/lib/core/application/operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { enqueueConnectionReconnectNotices } from '@/lib/credentials/reconnect-notice-queue'
import type { DbTransaction } from '@/lib/db/types'
import { loadSlackAppConfiguration } from '@/ee/slack-search/lib/app-configuration'

const id = z.string().min(1).max(200)
export const slackSearchLifecycleSchema = z.object({
  type: z.literal('event_callback'),
  api_app_id: id,
  team_id: id,
  event_id: id,
  event_time: z.number().int().positive(),
  event: z.discriminatedUnion('type', [
    z.object({ type: z.literal('app_uninstalled') }),
    z.object({
      type: z.literal('tokens_revoked'),
      tokens: z.object({
        oauth: z.array(id).max(10000).optional(),
        bot: z.array(id).max(10000).optional(),
      }),
    }),
  ]),
})
/** Revoked credentials an audit entry names; its count covers the rest. */
const MAX_AUDITED_CREDENTIALS = 100

const operation = Object.freeze({
  id: 'knowledge.slack.revoke',
  capability: 'none',
  principalKinds: ['slack_app'] as const,
})

/** Revocations bypass the rollout gate and enabled check so disabling access never blocks cleanup. */
export const revokeSlackSearchAccess: OperationUseCase<
  typeof operation,
  z.infer<typeof slackSearchLifecycleSchema>,
  void
> = {
  operation,
  async execute({ principal, input, request }) {
    if (
      principal.kind !== 'slack_app' ||
      principal.appId !== input.api_app_id ||
      !Number.isFinite(principal.receivedAt.getTime()) ||
      Date.now() - principal.receivedAt.getTime() > 60_000 ||
      principal.receivedAt.getTime() > Date.now()
    )
      throw new OrchestrationError('forbidden', 'Verified Slack lifecycle authority is required')
    const app = await loadSlackAppConfiguration(principal.appId)
    if (!app || app.app.revision !== principal.appRevision)
      throw new OrchestrationError('forbidden', 'Slack app configuration changed')
    const occurredAt = new Date(input.event_time * 1000)
    if (occurredAt.getTime() > Date.now() + 60_000) throw new Error('Invalid Slack revocation time')
    /** A shared-app grant may belong to several organizations; its app and team name it exactly. */
    const sharedApp = app.app.kind === 'shared'
    const uninstall = input.event.type === 'app_uninstalled'
    const revokedUsers =
      input.event.type === 'tokens_revoked' ? (input.event.tokens.oauth ?? []) : []
    const memberGrants = (organizationId?: string) =>
      and(
        ...(organizationId ? [eq(credential.organizationId, organizationId)] : []),
        eq(credential.type, 'managed_oauth'),
        eq(credential.authorizationAppId, `slack:${principal.appId}:${input.team_id}`),
        or(isNull(credential.grantedAt), lte(credential.grantedAt, occurredAt)),
        ...(uninstall ? [] : [inArray(credential.providerSubjectId, revokedUsers)])
      )
    /** Keyed by the event, so Slack delivering it again records nothing new. */
    const recordRevocation = (
      tx: DbTransaction,
      kind: 'member_connections' | 'search_bot',
      owner: { workspaceId: string | null; organizationId: string | null },
      credentialIds: string[]
    ) =>
      recordUseCaseAuditTx(
        tx,
        {
          operation,
          workspaceId: owner.workspaceId,
          ...(owner.organizationId ? { organizationId: owner.organizationId } : {}),
          principal,
          request,
        },
        {
          idempotencyKey: [
            'slack-revocation',
            principal.appId,
            input.event_id,
            kind,
            owner.workspaceId ?? owner.organizationId,
          ].join(':'),
          action: AuditAction.CREDENTIAL_UPDATED,
          resourceType: AuditResourceType.CREDENTIAL,
          ...(credentialIds.length === 1 ? { resourceId: credentialIds[0] } : {}),
          description:
            kind === 'search_bot'
              ? 'Slack revoked the Search bot'
              : 'Slack revoked connected member accounts',
          metadata: {
            reason: uninstall ? 'app_uninstalled' : 'tokens_revoked',
            kind,
            teamId: input.team_id,
            credentialCount: credentialIds.length,
            credentialIds: credentialIds.slice(0, MAX_AUDITED_CREDENTIALS),
          },
        }
      )
    const revokeMemberGrants = async (tx: DbTransaction, organizationId?: string) => {
      const revoked = await tx
        .update(credential)
        .set({ managedOauthStatus: 'needs_reauth', updatedAt: new Date() })
        .where(memberGrants(organizationId))
        .returning({
          id: credential.id,
          workspaceId: credential.workspaceId,
          organizationId: credential.organizationId,
          providerSubjectId: credential.providerSubjectId,
        })
      // An uninstall leaves nothing to reconnect to, so only lost grants are announced.
      if (!uninstall) {
        await enqueueConnectionReconnectNotices(tx, {
          kind: 'managed',
          ids: revoked.map((row) => row.id),
        })
      }
      const byOwner = new Map<string | null, typeof revoked>()
      for (const row of revoked) {
        const owner = row.workspaceId ?? row.organizationId
        byOwner.set(owner, [...(byOwner.get(owner) ?? []), row])
      }
      for (const rows of byOwner.values()) {
        await recordRevocation(
          tx,
          'member_connections',
          rows[0],
          rows.map((row) => row.id)
        )
      }
      return revoked
    }
    await db.transaction(async (tx) => {
      const [installation] = await tx
        .select()
        .from(slackSearchInstallation)
        .where(
          and(
            eq(slackSearchInstallation.slackAppId, principal.appId),
            eq(slackSearchInstallation.teamId, input.team_id)
          )
        )
        .for('update')
        .limit(1)
      /** Member sign-in through the shared app needs no Search bot, so it has no installation. */
      if (!installation) {
        if (sharedApp && (uninstall || revokedUsers.length)) await revokeMemberGrants(tx)
        return
      }
      if (app.app.kind === 'custom' && app.app.organizationId !== installation.organizationId)
        throw new Error('Slack installation ownership is inconsistent')
      const staleInstallation = installation.updatedAt > occurredAt
      /** A reinstall keeps its bot, but shared-app grants issued before the uninstall are gone. */
      if (uninstall && staleInstallation && !sharedApp) return
      const revokeBot =
        !staleInstallation &&
        (uninstall ||
          (input.event.type === 'tokens_revoked' &&
            (input.event.tokens.bot ?? []).includes(installation.botUserId)))
      let revokedMemberIds: string[] = []
      if (uninstall || revokedUsers.length) {
        const revokedCredentials = await revokeMemberGrants(
          tx,
          sharedApp ? undefined : installation.organizationId
        )
        if (!revokeBot) {
          /** Only this installation's members have turns on its bot. */
          revokedMemberIds = revokedCredentials.flatMap(({ organizationId, providerSubjectId }) =>
            providerSubjectId && organizationId === installation.organizationId
              ? [providerSubjectId]
              : []
          )
        }
      }
      if (revokeBot) {
        await tx
          .update(slackSearchInstallation)
          .set({
            revision: generateId(),
            enabled: false,
            lastOutcome: uninstall ? 'app_uninstalled' : 'tokens_revoked',
            updatedAt: new Date(),
          })
          .where(eq(slackSearchInstallation.id, installation.id))
        await recordRevocation(
          tx,
          'search_bot',
          { workspaceId: null, organizationId: installation.organizationId },
          [installation.credentialId]
        )
      } else if (!revokedMemberIds.length) return
      await tx
        .update(slackSearchTurn)
        .set({ status: 'cancelled', outcome: 'access_revoked', updatedAt: new Date() })
        .where(
          and(
            eq(slackSearchTurn.installationId, installation.id),
            inArray(slackSearchTurn.status, ['pending', 'running']),
            ...(revokeBot
              ? []
              : [
                  inArray(
                    sql<string>`${slackSearchTurn.payload} #>> '{message,userId}'`,
                    revokedMemberIds
                  ),
                ])
          )
        )
    })
  },
}
