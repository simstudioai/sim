import type { MemberSeatClass } from '@sim/db/schema'

/** What each seat class is called wherever a person reads or picks one. */
export const SEAT_CLASS_LABELS = {
  platform: 'Platform',
  search: 'Search-only',
} as const satisfies Record<MemberSeatClass, string>

export const SEAT_CLASS_OPTIONS = [
  { value: 'platform', label: SEAT_CLASS_LABELS.platform },
  { value: 'search', label: SEAT_CLASS_LABELS.search },
] as const
