import {
  RETIRED_ITEMS_NOT_MOVABLE_CODE,
  type RetiredItemBlocker,
  type RetiredItemsNotMovableDetails,
} from '@/lib/api/contracts/v2/retired-workspaces'
import { OrchestrationError } from '@/lib/core/orchestration/types'

/** Refuses a move, naming every requested item that cannot move and why. Nothing was moved. */
export class RetiredItemsNotMovableError extends OrchestrationError {
  /** What both the v2 and the internal response carry. */
  readonly details: RetiredItemsNotMovableDetails

  constructor(items: RetiredItemBlocker[]) {
    super(
      'conflict',
      items.length === 1 ? '1 item can’t be moved' : `${items.length} items can’t be moved`
    )
    this.name = 'RetiredItemsNotMovableError'
    this.details = { code: RETIRED_ITEMS_NOT_MOVABLE_CODE, items }
  }
}
