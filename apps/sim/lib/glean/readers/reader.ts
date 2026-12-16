import type { GleanReadTool } from '@/lib/glean/mcp'
import type {
  GleanDiscoverPage,
  GleanDiscoverResult,
  GleanItemKind,
  GleanItemOf,
  GleanMeetingRef,
  GleanOtherRef,
} from '@/lib/glean/types'

type GleanRefOf<K extends GleanItemKind> = K extends 'meeting'
  ? GleanMeetingRef
  : GleanOtherRef & { kind: K }

/**
 * Lists and reads one kind of item. Both throw: `GleanGoneError` and `GleanUnreadableError` for a
 * lasting answer, anything else for a failure worth retrying.
 */
export interface GleanReader<K extends GleanItemKind> {
  /** Without one of these the kind cannot be read at all. */
  requiredTools: readonly GleanReadTool[]
  /** For a kind read past those tools: why Glean refuses it, or null if it does not say it does. */
  refusal?(): Promise<string | null>
  discover(page: GleanDiscoverPage): Promise<GleanDiscoverResult>
  read(ref: GleanRefOf<K>): Promise<GleanItemOf<K>>
}
