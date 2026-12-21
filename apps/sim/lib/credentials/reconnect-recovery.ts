import { resumeConnectorsAfterCredentialReconnect } from '@/lib/knowledge/connectors/credential-recovery'
import { resumeTriggersAfterCredentialReconnect } from '@/lib/webhooks/polling/credential-recovery'

/**
 * Restarts what stopped waiting on this account once someone authorized it again: knowledge
 * connectors a revoked credential unscheduled, and polling triggers Sim turned off for it. Called
 * by every path that reconnects an account.
 */
export async function resumeAfterCredentialReconnect(
  accountId: string,
  userId: string,
  now: Date
): Promise<void> {
  await Promise.all([
    resumeConnectorsAfterCredentialReconnect(accountId, now),
    resumeTriggersAfterCredentialReconnect(accountId, userId, now),
  ])
}
