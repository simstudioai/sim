/**
 * Why a selector request's context or capabilities cannot be served. Each names only what the
 * public selector manifest or the caller's own request already says, never a value.
 */
export type SelectorContextUnavailableReason =
  | 'local_selector'
  | 'scope_not_supported'
  | 'detail_not_supported'
  | 'search_not_supported'
  | 'cursor_not_supported'
  | 'context_field_not_allowed'
  | 'context_field_required'
  | 'context_field_one_of_required'
  | 'unresolvable_reference'

const REASON_MESSAGES: Record<SelectorContextUnavailableReason, string> = {
  local_selector: 'this selector only runs in the editor',
  scope_not_supported: 'this selector does not support the requested scope',
  detail_not_supported: 'this selector does not support detail requests',
  search_not_supported: 'this selector does not support search',
  cursor_not_supported: 'this selector does not support pagination cursors',
  context_field_not_allowed: 'this selector does not accept these context fields',
  context_field_required: 'this selector requires these context fields',
  context_field_one_of_required: 'this selector requires one of these context fields',
  unresolvable_reference: 'these fields hold a reference that cannot be resolved here',
}

/**
 * The request's context or capabilities cannot be served. Without a reason the message stays
 * generic, which authorization-shaped and secret-adjacent refusals rely on.
 */
export class SelectorContextUnavailableError extends Error {
  constructor(
    readonly reason?: SelectorContextUnavailableReason,
    readonly fields: readonly string[] = []
  ) {
    super(
      reason
        ? `Context unavailable: ${REASON_MESSAGES[reason]}${fields.length > 0 ? `: ${fields.join(', ')}` : ''}`
        : 'Context unavailable'
    )
    this.name = 'SelectorContextUnavailableError'
  }
}

export class SelectorConnectionUnavailableError extends Error {
  readonly status: 401 | 403

  constructor(status: 401 | 403 = 403) {
    super('Connection unavailable')
    this.name = 'SelectorConnectionUnavailableError'
    this.status = status
  }
}

export class SelectorOptionsUnavailableError extends Error {
  readonly status: 429 | 502

  constructor(status: 429 | 502 = 502) {
    super('Options unavailable')
    this.name = 'SelectorOptionsUnavailableError'
    this.status = status
  }
}
