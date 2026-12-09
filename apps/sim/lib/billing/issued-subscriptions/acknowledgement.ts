import { deferOutboxHandler, type OutboxEventContext } from '@/lib/core/outbox/service'

const WEBHOOK_ACKNOWLEDGEMENT_GRACE_MS = 30 * 60 * 1000
const WEBHOOK_ACKNOWLEDGEMENT_POLL_MS = 30 * 1000

/**
 * Defers an outbox handler that has written to Stripe until the verified webhook confirms the
 * write. The handler checks for the confirmation itself on each run; this only schedules the next
 * run. The first call checkpoints a durable deadline under `acknowledgement`; until it passes the
 * handler re-runs every 30 seconds without spending attempts, and after it each run spends one,
 * so a webhook that never arrives dead-letters the event.
 */
export async function deferUntilWebhookAcknowledged(
  acknowledgement: { startedAt: string; deadlineAt: string } | undefined,
  context: OutboxEventContext
) {
  let durableAcknowledgement = acknowledgement
  if (!durableAcknowledgement) {
    const startedAt = new Date()
    durableAcknowledgement = {
      startedAt: startedAt.toISOString(),
      deadlineAt: new Date(startedAt.getTime() + WEBHOOK_ACKNOWLEDGEMENT_GRACE_MS).toISOString(),
    }
    await context.checkpointPayload({ acknowledgement: durableAcknowledgement })
  }

  const remainingGraceMs = new Date(durableAcknowledgement.deadlineAt).getTime() - Date.now()
  if (remainingGraceMs > 0) {
    return deferOutboxHandler(
      'Waiting for the verified Stripe webhook acknowledgement',
      Math.min(WEBHOOK_ACKNOWLEDGEMENT_POLL_MS, remainingGraceMs),
      false
    )
  }

  return deferOutboxHandler(
    'Verified Stripe webhook acknowledgement was not received before the acknowledgement deadline'
  )
}
