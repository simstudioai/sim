import { AsyncLocalStorage } from 'node:async_hooks'

/** Records a provider charge; answers its receipt's id when the charge is metered as one. */
export type ServiceCostRecorder = (service: string, costUsd: number) => Promise<string | undefined>
interface ServiceCostScope {
  record: ServiceCostRecorder
  failed?: (error: string) => Promise<void>
}
const serviceRecorder = new AsyncLocalStorage<ServiceCostScope>()

/** Only trusted provider adapters report costs; model-visible output is never inspected. */
export function observeServiceCosts<T>(
  record: ServiceCostRecorder,
  execute: () => T,
  failed?: ServiceCostScope['failed']
): T {
  return serviceRecorder.run({ record, failed }, execute)
}

/** Records a charge of the tool call under way; answers its receipt's id when one is metered. */
export async function recordServiceCost(
  service: string,
  costUsd: number
): Promise<string | undefined> {
  if (!Number.isFinite(costUsd) || costUsd < 0) throw new Error('Invalid provider service cost')
  if (costUsd <= 0) return undefined
  return serviceRecorder.getStore()?.record(service, costUsd)
}

/** Provider pricing failures leave an explicit reconciliation item instead of a zero charge. */
export async function recordServiceMeteringFailure(error: string): Promise<void> {
  await serviceRecorder.getStore()?.failed?.(error)
}
