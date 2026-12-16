import { startContentUseRecorder } from '@/lib/content-use/record'
import { refreshAwsCredentialsForRun } from '@/lib/core/config/aws'
import { warmRedisConnection } from '@/lib/core/config/redis'
import { startMemberActivityRecorder } from '@/lib/organizations/member-activity/record'

/**
 * The per-attempt setup the Trigger.dev `init` hook awaits before `run()`. Warms the shared Redis
 * connection, and refreshes workload-identity AWS credentials while the attempt is executing and a
 * token can still be minted, so work a run leaves behind (the hosted-key metrics flush) has
 * credentials after the attempt ends. Also starts the member activity recorder, because workflow
 * runs record uses here and this process never runs `instrumentation-node.ts`, and the content use
 * recorder, because workflow runs read knowledge and files here. Never throws, like each step: a
 * throw in `init` fails the attempt.
 */
export async function prepareTriggerAttempt(): Promise<void> {
  startMemberActivityRecorder()
  startContentUseRecorder()
  await Promise.all([warmRedisConnection(), refreshAwsCredentialsForRun()])
}
