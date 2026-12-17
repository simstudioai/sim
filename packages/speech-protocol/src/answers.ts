import { isSilent } from './pcm'

/** Nothing to send for this long means that the meeting was paused. */
const SENDING_GAP_MS = 2_000

/**
 * Times how long sound owed an answer has gone without one. `owed` is what a provider answers:
 * all sound, silence included (ElevenLabs with a keepalive), speech only, or nothing it promises.
 * `backlog` is what is still waiting to leave. The clock starts with the first owed chunk since
 * the last answer, and stops while nothing is sent, since a paused meeting owes no answers.
 */
export function createAnswerClock(backlog: () => number, owed: 'all' | 'speech' | 'none') {
  let since: number | null = null
  let lastSentAt = 0
  /** All was sent, a while ago. It is answered a second at a time, so the end of it waits. */
  const paused = () => backlog() === 0 && performance.now() - lastSentAt > SENDING_GAP_MS
  return {
    sent(samples: Int16Array): void {
      const now = performance.now()
      if (paused()) since = null
      if (owed === 'all' || (owed === 'speech' && !isSilent(samples))) since ??= now
      lastSentAt = now
    },
    answered(): void {
      since = null
    },
    get unansweredMs(): number {
      return since === null || paused() ? 0 : performance.now() - since
    },
  }
}

/** Whoever said most of a segment, by the provider's label for each spoken word; null for nobody. */
export function mainSpeaker(labels: Iterable<string>): string | null {
  const counts = new Map<string, number>()
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1)
  const [main] = [...counts].sort(([, a], [, b]) => b - a)
  return main?.[0] ?? null
}
