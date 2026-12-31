/**
 * Timing contract between Sim and the desktop background executor. The device reads the client
 * side of it from the registration response, so these values can change without a desktop release.
 */

/** Wire version of the executor protocol a device must advertise to be bound to a turn. */
export const DESKTOP_EXECUTOR_PROTOCOL_VERSION = 1

/**
 * The device's inbox pull while its doorbell is down. Short enough that a device whose doorbell
 * was lost still claims a call well inside a pickup window, and that each pull refreshes its
 * presence long before it lapses. Builds that predate {@link DESKTOP_INBOX_CONNECTED_RECONCILE_MS}
 * pull at this rate all the time.
 */
export const DESKTOP_INBOX_RECONCILE_MS = 10_000

/**
 * The device's inbox pull while its doorbell is open, which delivers new work as it happens. The
 * pull still proves the device is awake. The device counts each pull from when the last one
 * started and retries a failed one at {@link DESKTOP_INBOX_RECONCILE_MS} from that start, so after
 * a good pull its next attempt begins within this interval plus its 15 s request timeout: 40 s,
 * under {@link DESKTOP_PRESENCE_TTL_SECONDS}. Accepted trade-off: it is longer than the pickup
 * window (`DESKTOP_TOOL_PICKUP_GRACE_MS`), so a ring lost while the doorbell still looks open is no
 * longer rescued in time, and its call fails as not started.
 */
export const DESKTOP_INBOX_CONNECTED_RECONCILE_MS = 25_000

/**
 * A device counts as online for this long after its last pull, lease renewal or stream open. It
 * outlives several missed pulls at {@link DESKTOP_INBOX_RECONCILE_MS} and one hung pull at
 * {@link DESKTOP_INBOX_CONNECTED_RECONCILE_MS}, so a reconnect during a rolling deploy does not
 * read as offline.
 */
export const DESKTOP_PRESENCE_TTL_SECONDS = 45

/** How often an inbox pull writes the device's `last_seen_at`; at most once per interval. */
export const DESKTOP_LAST_SEEN_WRITE_SECONDS = 60

/**
 * Only runs started this recently are scanned for inbox items. A turn, including a terminal
 * handoff, ends well inside it, and the bound keeps the inbox query on a narrow index range.
 */
export const DESKTOP_INBOX_HORIZON_HOURS = 24
