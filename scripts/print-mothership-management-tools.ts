/**
 * Prints the management tool definitions as JSON. The Mothership worker's
 * `generate:cli-inventory` runs it from a sibling Sim checkout; nothing in this repository does.
 */
import { managementToolDefinitions } from '../apps/sim/lib/api/contracts/mothership-management-tools'

process.stdout.write(JSON.stringify(managementToolDefinitions))
