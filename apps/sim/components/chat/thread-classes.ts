/**
 * Every chat's sent-message bubble: a 16px radius on the surface tint, at a full thread's
 * width. A narrow chat (the workflow panel, the run chat) narrows it with `cn`.
 */
export const THREAD_USER_BUBBLE_CLASS =
  'max-w-message overflow-hidden rounded-2xl bg-[var(--surface-tint)] px-4 py-3'

/** The text inside a sent-message bubble: body type at the thread's line height, wrapping anywhere. */
export const USER_MESSAGE_TEXT_CLASS =
  'whitespace-pre-wrap [overflow-wrap:anywhere] text-sm leading-body text-[var(--text-primary)]'
