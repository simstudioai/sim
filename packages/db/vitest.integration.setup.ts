import { isolateIntegrationWorker } from '@sim/db/testing/test-infrastructure'

/**
 * Refuses to run any integration suite without a disposable local database and Redis, then points
 * this worker at its own database clone and Redis database.
 */
isolateIntegrationWorker()
