import { task } from '@trigger.dev/sdk'
import { DISCOVERY_TASK, runGroupDiscovery } from '@/lib/knowledge/connectors/group-discovery'

export const gitLabGroupDiscoveryTask = task({
  id: DISCOVERY_TASK,
  queue: { name: DISCOVERY_TASK, concurrencyLimit: 1 },
  retry: { maxAttempts: 3, minTimeoutInMs: 5000, maxTimeoutInMs: 30000, factor: 2 },
  run: async (payload: { id: string }, { signal }) => runGroupDiscovery(payload, signal),
})
