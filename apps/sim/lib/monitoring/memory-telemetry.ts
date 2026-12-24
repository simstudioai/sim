/**
 * Periodic memory telemetry for monitoring heap growth in production.
 * Logs process.memoryUsage() every 60s. Never `v8.getHeapStatistics()`: Bun answers it by walking
 * the whole heap, which freezes every request in the process while it runs.
 */

import { createLogger } from '@sim/logger'
import { getLargeValueCacheStats } from '@/lib/execution/payloads/cache'

const logger = createLogger('MemoryTelemetry', { logLevel: 'INFO' })

const MB = 1024 * 1024

let started = false

export function startMemoryTelemetry(intervalMs = 60_000) {
  if (started) return
  started = true

  const timer = setInterval(() => {
    const mem = process.memoryUsage()
    const largeValueCache = getLargeValueCacheStats()

    logger.info('Memory snapshot', {
      heapUsedMB: Math.round(mem.heapUsed / MB),
      heapTotalMB: Math.round(mem.heapTotal / MB),
      rssMB: Math.round(mem.rss / MB),
      externalMB: Math.round(mem.external / MB),
      arrayBuffersMB: Math.round(mem.arrayBuffers / MB),
      activeResources:
        typeof process.getActiveResourcesInfo === 'function'
          ? process.getActiveResourcesInfo().length
          : -1,
      largeValueCacheEntries: largeValueCache.entries,
      largeValueCacheTrackedMB: Math.round(largeValueCache.trackedBytes / MB),
      uptimeMin: Math.round(process.uptime() / 60),
    })
  }, intervalMs)
  timer.unref()
}
