/** What one read of a Home widget may return, whatever the provider holds. */
export const HOME_EMAIL_THREAD_LIMIT = 15
export const HOME_CALENDAR_EVENT_LIMIT = 50
export const HOME_CALENDAR_ATTENDEE_LIMIT = 8
/** Calendars Change calendar lists per account: a busy account's list, in one provider page. */
export const HOME_CALENDAR_LIST_LIMIT = 50
/** Longer than either provider's calendar ids, which Google and Graph keep under a few hundred. */
export const HOME_CALENDAR_ID_LIMIT = 1024
export const HOME_TEXT_LIMITS = { name: 256, title: 512, excerpt: 512 } as const

/** Accounts one read will reach, so a viewer's account count cannot multiply provider requests. */
export const HOME_WIDGET_ACCOUNT_LIMIT = 4
/** Calendar picks one read accepts: one per calendar account, more than any viewer connects. */
export const HOME_CALENDAR_PICK_LIMIT = 20

/** Workspaces one activity read covers, so a viewer's workspace count cannot grow the query. */
export const HOME_WORKSPACE_ACTIVITY_LIMIT = 200
